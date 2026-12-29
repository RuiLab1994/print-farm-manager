const EventEmitter = require('events');
const { getDriver } = require('./drivers');
const printerErrors = require('./printer-errors');

const POLL_INTERVAL_MS = 15000;

class PrinterPoller extends EventEmitter {
  constructor(db) {
    super();
    this.db = db;
    this.timer = null;
  }

  start() {
    console.log(`[poller] Starting poll loop (interval: ${POLL_INTERVAL_MS}ms)`);
    this._tick();
    this.timer = setInterval(() => this._tick(), POLL_INTERVAL_MS);
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async _tick() {
    if (process.env.DEMO_MODE === 'true') {
      this.emit('pollComplete');
      return;
    }

    const printers = this.db
      .prepare('SELECT * FROM printers WHERE is_active = 1')
      .all();

    if (printers.length === 0) return;

    const results = await Promise.allSettled(
      printers.map((printer) => this._pollPrinter(printer))
    );

    results.forEach((result, i) => {
      if (result.status === 'rejected') {
        console.error(`[poller] Unexpected error polling ${printers[i].name}:`, result.reason);
      }
    });

    this.emit('pollComplete');
  }

  // Fork (docs/material-check.md): keep printers.live_filaments in step with what a
  // Bambu printer reports in each slot ({"-1": external spool, "0".."15": AMS trays}),
  // so the scheduler only sends a file to a printer feeding the material it was sliced
  // for. NULL while the printer is not reporting (not connected): the manual
  // loaded_material applies then. Display only otherwise; no job or count is touched.
  // Returns true when a reporting printer's spools changed (both before and after are
  // reports, so a connect or disconnect does not count).
  _syncLiveFilaments(printer, driver) {
    if (typeof driver.getAmsDetails !== 'function') return false;
    let next = null;
    try {
      const d = driver.getAmsDetails(printer);
      if (d) {
        const map = {};
        if (d.external?.loaded && d.external.type) map['-1'] = String(d.external.type).toUpperCase();
        for (const unit of d.units || []) {
          for (const tray of unit.trays || []) {
            if (tray.loaded && tray.type) map[String(tray.slot)] = String(tray.type).toUpperCase();
          }
        }
        next = JSON.stringify(map);
      }
    } catch (_) {
      next = null;
    }
    const prev = printer.live_filaments ?? null;
    if (prev === next) return false;
    try {
      this.db.prepare('UPDATE printers SET live_filaments = ? WHERE id = ?').run(next, printer.id);
      printer.live_filaments = next;
    } catch (_) {
      return false; // Older schema in tests: no live_filaments column.
    }
    return prev !== null && next !== null;
  }

  async _pollPrinter(printer) {
    const previousStatus = printer.status;
    let newStatus;
    let jobName = null;
    let jobProgress = null;
    let jobTimeRemaining = null;

    let driver;
    try {
      driver = getDriver(printer.type);
    } catch (err) {
      console.error(`[poller] ${printer.name} has unknown type "${printer.type}" — skipping poll: ${err.message}`);
      return;
    }
    const result = await driver.getStatus(printer);
    newStatus = result.status;

    const filamentsChanged = this._syncLiveFilaments(printer, driver);
    jobProgress = result.progress;
    jobTimeRemaining = result.timeRemaining;

    if (newStatus !== previousStatus) {
      // Only hold when there is a tracked active job to protect. This gates all three
      // hold triggers — FINISHED, missed-finish (PRINTING→IDLE), and non-safe states
      // (OFFLINE, ERROR, PAUSED, etc.).
      //
      // Without this gate a printer that had its job already confirmed (is_held cleared
      // by Set Ready) can be re-held by a subsequent status transition. The common case
      // is a Prusa printer that stays in FINISHED state until the display is cleared:
      // a network blip causes FINISHED→OFFLINE→FINISHED, the FINISHED re-entry sets
      // is_held=1, and Fleet shows stale confirmation buttons for the already-confirmed job.
      //
      // _handleFinished, _handlePrinterOffline, and _handlePrinterUnavailable in the
      // scheduler also set is_held=1 only when they find an active job — they do their
      // own job lookup before holding, so this gate is not needed there.
      const SAFE_STATES = new Set(['IDLE', 'PRINTING', 'FINISHED', 'READY']);
      const missedFinished = newStatus === 'IDLE' && previousStatus === 'PRINTING';
      const hasActiveJob = !!this.db.prepare(
        "SELECT id FROM jobs WHERE printer_id = ? AND status IN ('uploading', 'printing') LIMIT 1"
      ).get(printer.id);
      const shouldHold = hasActiveJob && (newStatus === 'FINISHED' || missedFinished || !SAFE_STATES.has(newStatus));
      const holdUpdate = shouldHold ? ', is_held = 1' : '';
      // Clear job fields when leaving PRINTING state
      const clearJob = previousStatus === 'PRINTING' && newStatus !== 'PRINTING'
        ? ', job_name = NULL, job_progress = NULL, job_time_remaining = NULL'
        : '';
      this.db
        .prepare(`UPDATE printers SET status = ?${holdUpdate}${clearJob} WHERE id = ?`)
        .run(newStatus, printer.id);

      console.log(`[poller] ${printer.name}: ${previousStatus} → ${newStatus}`);
      this.emit('statusChange', { printer, previousStatus, newStatus });

      if (newStatus === 'IDLE' && previousStatus !== 'IDLE') {
        this.emit('printerIdle', { printer: { ...printer, status: newStatus } });
      }
    }

    // Fork (docs/printer-errors.md): notify new printer errors (Bambu HMS / print_error).
    // Display and notification only: status, holds and jobs are untouched here.
    if (typeof driver.getRawErrors === 'function') {
      if (!this._errorWatcher) {
        const notifications = require('./notifications');
        this._errorWatcher = printerErrors.createWatcher({
          notify: notifications.add,
          logEvent: (id, type, note) => require('./events').insert(id, type, note),
        });
      }
      this._errorWatcher(printer, printerErrors.errorsFor(printer, driver));
    }

    // Always persist latest job progress while printing (status may not have changed)
    if (newStatus === 'PRINTING') {
      // Prefer the filename reported directly by the printer (Elegoo SDCP).
      // Fall back to a DB lookup via the jobs table (Prusa Link and others).
      if (result.currentFile) {
        jobName = result.currentFile;
      } else {
        const activeJob = this.db.prepare(`
          SELECT gcodes.filename FROM jobs
          JOIN gcodes ON gcodes.id = jobs.gcode_id
          WHERE jobs.printer_id = ? AND jobs.status = 'printing'
          ORDER BY jobs.started_at DESC LIMIT 1
        `).get(printer.id);
        jobName = activeJob?.filename ?? null;
      }
      this.db
        .prepare('UPDATE printers SET job_name = ?, job_progress = ?, job_time_remaining = ? WHERE id = ?')
        .run(jobName, jobProgress, jobTimeRemaining, printer.id);
    }

    // Fork: a spool change can make an already-free printer match waiting work. Emitted
    // after the status write so the scheduler's sweep sees this poll's status.
    if (filamentsChanged) this.emit('filamentsChanged', { printer });
  }
}

module.exports = PrinterPoller;
