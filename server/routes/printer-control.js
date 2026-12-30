const express = require('express');
const multer  = require('multer');
const path    = require('path');
const fs      = require('fs');

// Live telemetry, operator controls and free prints from the printer page
// (fork feature, see docs/printer-control.md). Mounted at /api/printers/:id with
// mergeParams, inside the server start-up so it gets the scheduler.
//
// Free prints are deliberately outside part counting: no job row is created, so
// nothing here can change parts.completed_qty. While printers.manual_print = 1 the
// scheduler sends no job to the printer (scheduler._reserveJob), until an operator
// confirms the plate is clear.

const MANUAL_DIR = path.join(__dirname, '..', 'gcode', 'manual');
const CONTROL_ACTIONS = new Set(['pause', 'resume', 'stop', 'light_on', 'light_off']);
// States in which a printer can take a new print. Anything else (PRINTING, PAUSED,
// OFFLINE, ERROR, UNKNOWN) is refused.
const FREE_STATES = new Set(['IDLE', 'FINISHED', 'STOPPED', 'READY']);

module.exports = (db, scheduler, { getDriver = require('../drivers').getDriver, events = null } = {}) => {
  const router = express.Router({ mergeParams: true });
  const log = (id, type, note) => (events || require('../events')).insert(id, type, note);
  const loadPrinter = id => db.prepare('SELECT * FROM printers WHERE id = ?').get(id);
  const driverFor = printer => { try { return getDriver(printer.type); } catch (_) { return null; } };

  if (!fs.existsSync(MANUAL_DIR)) fs.mkdirSync(MANUAL_DIR, { recursive: true });
  const upload = multer({
    storage: multer.diskStorage({
      destination: MANUAL_DIR,
      filename: (_req, file, cb) => cb(null, Date.now() + '_' + path.basename(file.originalname).replace(/[^\w.\- ]/g, '_')),
    }),
  });

  // GET /api/printers/:id/telemetry
  router.get('/telemetry', (req, res) => {
    const printer = loadPrinter(req.params.id);
    if (!printer) return res.status(404).json({ error: 'Printer not found' });
    const driver = driverFor(printer);
    const supported = !!driver && typeof driver.getTelemetry === 'function';
    // What the printer is printing: the farm job (part, project) when there is one,
    // plus the file, progress and time left the printer reports.
    const job = db.prepare(`
      SELECT j.id, j.status, j.parts_per_plate, j.started_at, p.name AS part_name, pr.name AS project_name
      FROM jobs j JOIN parts p ON p.id = j.part_id JOIN projects pr ON pr.id = p.project_id
      WHERE j.printer_id = ? AND j.status IN ('uploading', 'printing')
      ORDER BY j.created_at DESC LIMIT 1
    `).get(printer.id) || null;
    res.json({
      supported,
      current: {
        file: printer.job_name || null,
        progress: printer.job_progress ?? null,
        remaining_secs: printer.job_time_remaining ?? null,
        job,
      },
      telemetry: supported ? driver.getTelemetry(printer) : null,
      status: printer.status,
      is_held: printer.is_held,
      manual_print: printer.manual_print || 0,
      can_free_print: supported && typeof driver.uploadAndPrint === 'function',
    });
  });

  // POST /api/printers/:id/control  { action: pause | resume | stop | light_on | light_off }
  router.post('/control', express.json(), (req, res) => {
    const printer = loadPrinter(req.params.id);
    if (!printer) return res.status(404).json({ error: 'Printer not found' });
    const action = req.body?.action;
    if (!CONTROL_ACTIONS.has(action)) {
      return res.status(400).json({ error: 'action must be pause, resume, stop, light_on or light_off' });
    }
    const driver = driverFor(printer);
    if (!driver || typeof driver.sendControl !== 'function') {
      return res.status(400).json({ error: 'Controls are not available for this printer type' });
    }
    try {
      driver.sendControl(printer, action);
    } catch (err) {
      if (err.code === 'NOT_CONNECTED') return res.status(503).json({ error: 'Printer is not connected' });
      throw err;
    }
    if (action === 'pause' || action === 'resume' || action === 'stop') {
      log(printer.id, 'operator_control', `${action} sent from the farm`);
    }
    res.status(202).json({ sent: true, action });
  });

  // POST /api/printers/:id/free-print  multipart: file (.3mf), ams_slot (-1 external, 0-15)
  router.post('/free-print', (req, res, next) => upload.single('file')(req, res, err => (err ? next(err) : next())), async (req, res) => {
    const file = req.file;
    const cleanup = () => { if (file) fs.unlink(file.path, () => {}); };
    const printer = loadPrinter(req.params.id);
    if (!printer) { cleanup(); return res.status(404).json({ error: 'Printer not found' }); }
    const driver = driverFor(printer);
    if (!driver || typeof driver.uploadAndPrint !== 'function' || typeof driver.getTelemetry !== 'function') {
      cleanup(); return res.status(400).json({ error: 'Free prints are not available for this printer type' });
    }
    if (!file) return res.status(400).json({ error: 'file required' });
    if (path.extname(file.originalname).toLowerCase() !== '.3mf') {
      cleanup(); return res.status(400).json({ error: 'Bambu printers need a .3mf file exported from Bambu Studio or Orca Slicer' });
    }
    let amsSlot = req.body?.ams_slot === undefined || req.body.ams_slot === '' ? -1 : Number(req.body.ams_slot);
    if (!Number.isInteger(amsSlot) || amsSlot < -1 || amsSlot > 15) {
      cleanup(); return res.status(400).json({ error: 'ams_slot must be -1 (external spool) or 0 to 15' });
    }
    if (printer.has_ams === 0) amsSlot = -1;

    // Refusals, in the order an operator can act on them.
    const activeJob = db.prepare("SELECT id FROM jobs WHERE printer_id = ? AND status IN ('uploading', 'printing') LIMIT 1").get(printer.id);
    let conflict = null;
    if (printer.is_active !== 1) conflict = 'Printer is decommissioned';
    else if (printer.manual_print === 1) conflict = 'A free print is already on this printer: confirm the plate is clear first';
    else if (activeJob || scheduler._activeUploads.has(printer.id)) conflict = 'The printer has a farm job in progress';
    else if (printer.is_held === 1) conflict = 'The printer is waiting for sign-off: confirm the previous print first';
    else if (!FREE_STATES.has(printer.status)) conflict = `The printer is ${printer.status}`;
    if (conflict) { cleanup(); return res.status(409).json({ error: conflict }); }

    // Block the scheduler before the upload starts, so no job can be sent to the printer
    // while the file transfers or afterwards with the part on the plate.
    db.prepare('UPDATE printers SET manual_print = 1 WHERE id = ?').run(printer.id);
    scheduler._activeUploads.add(printer.id);
    try {
      await driver.uploadAndPrint(printer, file.path, file.originalname, { amsSlot });
    } catch (err) {
      // Nothing was printed: give the printer back to the farm.
      db.prepare('UPDATE printers SET manual_print = 0 WHERE id = ?').run(printer.id);
      return res.status(502).json({ error: `Upload failed: ${err.message}` });
    } finally {
      scheduler._activeUploads.delete(printer.id);
      cleanup();
    }
    const where = amsSlot === -1 ? 'external spool' : `AMS slot ${amsSlot}`;
    log(printer.id, 'free_print', `Free print started: ${file.originalname} (${where}, not counted)`);
    console.log(`[control] ${printer.name}: free print ${file.originalname} started`);
    res.status(202).json({ started: true, filename: file.originalname, ams_slot: amsSlot });
  });

  // POST /api/printers/:id/plate-clear: the free print is off the plate; the farm may
  // send jobs to this printer again.
  router.post('/plate-clear', (req, res) => {
    const printer = loadPrinter(req.params.id);
    if (!printer) return res.status(404).json({ error: 'Printer not found' });
    if (printer.manual_print !== 1) return res.status(409).json({ error: 'No free print to clear on this printer' });
    if (printer.status === 'PRINTING' || printer.status === 'PAUSED') {
      return res.status(409).json({ error: 'The free print is still running' });
    }
    db.prepare('UPDATE printers SET manual_print = 0 WHERE id = ?').run(printer.id);
    // Fork (docs/quick-prints.md): a single print from the Dashboard ends here too.
    require('../quick-prints').closeOnPrinter(db, printer.id);
    log(printer.id, 'free_print', 'Plate cleared after free print');
    const updated = loadPrinter(printer.id);
    scheduler.scheduleForPrinter(updated);
    res.json(updated);
  });

  return router;
};
