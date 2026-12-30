// Single prints (fork, docs/quick-prints.md).
//
// A single print is a one-off file queued from the Dashboard, outside any project: it is
// never counted (no job row, so nothing here can touch parts.completed_qty). It goes to
// the first free printer of its model that has its material loaded, ahead of production
// work. On the printer it behaves exactly like a free print from the printer page: the
// printer is marked manual_print = 1, so the scheduler sends it no farm job until an
// operator removes the part and presses "Plate clear" (which closes the single print).
//
// Statuses: queued -> sending -> printing -> done, or cancelled (operator, while queued)
// or failed (upload refused MAX_SEND_ATTEMPTS times).

const fs = require('fs');
const path = require('path');
const { materialMatches } = require('./candidate-query');
const { chooseAmsSlot } = require('./ams-slot');

const QUICK_DIR = path.join(__dirname, 'gcode', 'quick');
// After this many refused uploads the print is marked failed instead of retried forever
// on every sweep (a broken file would otherwise block each free printer in turn).
const MAX_SEND_ATTEMPTS = 3;
const FREE_STATES = new Set(['IDLE', 'FINISHED', 'STOPPED', 'READY']);

function ensureSchema(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS quick_prints (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    filename          TEXT NOT NULL,
    filepath          TEXT NOT NULL,
    printer_model     TEXT NOT NULL,
    required_material TEXT,
    note              TEXT,
    status            TEXT NOT NULL DEFAULT 'queued',
    printer_id        INTEGER,
    ams_slot          INTEGER,
    attempts          INTEGER NOT NULL DEFAULT 0,
    error             TEXT,
    created_at        INTEGER NOT NULL,
    started_at        INTEGER,
    finished_at       INTEGER
  )`);
}

function fileFor(row) {
  return path.join(QUICK_DIR, String(row.filepath).split(/[\\/]/).pop());
}

function removeFile(row) {
  try { fs.unlinkSync(fileFor(row)); } catch (_) { /* already gone */ }
}

// A process restart loses the upload in flight. The printer keeps manual_print = 1, so
// it stays out of production until an operator looks at it; the single print is shown
// as printing there, and "Plate clear" closes it. Not re-sent: it may already be on the
// plate.
function recoverInterrupted(db) {
  try {
    const n = db.prepare(
      "UPDATE quick_prints SET status = 'printing', error = 'Server restarted during the upload: check the printer' WHERE status = 'sending'"
    ).run().changes;
    if (n) console.warn(`[quick-print] ${n} single print(s) were being sent when the server stopped: marked printing, check the printer`);
  } catch (_) { /* table not created yet */ }
}

// Synchronous reservation, like scheduler._reserveJob: picks the oldest queued single
// print this printer can take and locks both the print (status sending) and the printer
// (manual_print = 1) in one transaction. Returns { qp, amsSlot } or null.
function reserve(db, printer, { driver, busy }) {
  if (!driver || typeof driver.uploadAndPrint !== 'function' || typeof driver.getTelemetry !== 'function') return null;
  let fresh;
  try { fresh = db.prepare('SELECT * FROM printers WHERE id = ?').get(printer.id); } catch (_) { return null; }
  if (!fresh || fresh.is_active !== 1 || fresh.is_held === 1 || fresh.manual_print === 1) return null;
  if (!FREE_STATES.has(fresh.status) || busy) return null;
  if (db.prepare("SELECT 1 FROM jobs WHERE printer_id = ? AND status IN ('uploading', 'printing') LIMIT 1").get(fresh.id)) return null;

  let queued;
  try {
    queued = db.prepare(
      "SELECT * FROM quick_prints WHERE status = 'queued' AND printer_model = ? ORDER BY created_at, id"
    ).all(fresh.model);
  } catch (_) { return null; }

  let activeSlot = null;
  try {
    const details = typeof driver.getAmsDetails === 'function' ? driver.getAmsDetails(fresh) : null;
    for (const u of details?.units || []) for (const t of u.trays || []) if (t.active) activeSlot = t.slot;
  } catch (_) { activeSlot = null; }

  for (const qp of queued) {
    if (!materialMatches(qp.required_material, fresh)) continue;
    const amsSlot = chooseAmsSlot({
      hasAms: fresh.has_ams ?? null,
      liveFilaments: fresh.live_filaments ?? null,
      requiredMaterial: qp.required_material,
      activeSlot,
      gcodeSlot: null,
    });
    if (amsSlot === null) continue;
    const locked = db.transaction(() => {
      const took = db.prepare("UPDATE quick_prints SET status = 'sending', printer_id = ?, ams_slot = ?, error = NULL WHERE id = ? AND status = 'queued'")
        .run(fresh.id, amsSlot, qp.id).changes;
      if (!took) return false;
      db.prepare('UPDATE printers SET manual_print = 1 WHERE id = ?').run(fresh.id);
      return true;
    })();
    if (locked) return { qp: { ...qp, printer_id: fresh.id, ams_slot: amsSlot }, amsSlot, printer: fresh };
  }
  return null;
}

// Upload and start a reserved single print. Never throws.
async function send(db, reservation, { driver, events, activeUploads }) {
  const { qp, amsSlot, printer } = reservation;
  activeUploads.add(printer.id);
  try {
    await driver.uploadAndPrint(printer, fileFor(qp), qp.filename, { amsSlot });
    db.prepare("UPDATE quick_prints SET status = 'printing', started_at = ? WHERE id = ?").run(Date.now(), qp.id);
    const where = amsSlot === -1 ? 'external spool' : `AMS slot ${amsSlot}`;
    events.insert(printer.id, 'free_print', `Single print started: ${qp.filename} (${where}, not counted)`);
    console.log(`[quick-print] ${printer.name}: single print ${qp.filename} started (${where})`);
    return true;
  } catch (err) {
    // Nothing printed: give the printer back to the farm and put the print back in line.
    const attempts = (qp.attempts || 0) + 1;
    const failed = attempts >= MAX_SEND_ATTEMPTS;
    db.transaction(() => {
      db.prepare('UPDATE printers SET manual_print = 0 WHERE id = ?').run(printer.id);
      db.prepare(
        `UPDATE quick_prints SET status = ?, printer_id = NULL, ams_slot = NULL, attempts = ?, error = ?,
           finished_at = CASE WHEN ? THEN ? ELSE NULL END WHERE id = ?`
      ).run(failed ? 'failed' : 'queued', attempts, String(err.message || err), failed ? 1 : 0, Date.now(), qp.id);
    })();
    console.warn(`[quick-print] ${printer.name}: upload of ${qp.filename} failed (${attempts}/${MAX_SEND_ATTEMPTS}): ${err.message}`);
    if (failed) removeFile(qp);
    return false;
  } finally {
    activeUploads.delete(printer.id);
  }
}

// Called by "Plate clear": the single print on this printer is done.
function closeOnPrinter(db, printerId) {
  let rows = [];
  try {
    rows = db.prepare("SELECT * FROM quick_prints WHERE printer_id = ? AND status IN ('sending', 'printing')").all(printerId);
    db.prepare("UPDATE quick_prints SET status = 'done', finished_at = ? WHERE printer_id = ? AND status IN ('sending', 'printing')")
      .run(Date.now(), printerId);
  } catch (_) { return 0; }
  for (const r of rows) removeFile(r);
  return rows.length;
}

module.exports = { QUICK_DIR, MAX_SEND_ATTEMPTS, ensureSchema, recoverInterrupted, reserve, send, closeOnPrinter, removeFile, fileFor };
