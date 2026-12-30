const express = require('express');
const multer  = require('multer');
const path    = require('path');
const fs      = require('fs');
const quick   = require('../quick-prints');
const { readSlicerMetadata } = require('../slicer-metadata');

// Single prints queued from the Dashboard (fork, docs/quick-prints.md). Never counted:
// no job row is created here or by the dispatch in server/quick-prints.js.

const FILE_EXTS = new Set(['.3mf', '.gcode']);

module.exports = (db, scheduler) => {
  const router = express.Router();
  quick.ensureSchema(db);
  if (!fs.existsSync(quick.QUICK_DIR)) fs.mkdirSync(quick.QUICK_DIR, { recursive: true });

  const upload = multer({
    storage: multer.diskStorage({
      destination: quick.QUICK_DIR,
      filename: (_req, file, cb) => cb(null, Date.now() + '_' + path.basename(file.originalname).replace(/[^\w.\- ]/g, '_')),
    }),
  });

  const selectOne = id => db.prepare(`
    SELECT q.*, p.name AS printer_name FROM quick_prints q
    LEFT JOIN printers p ON p.id = q.printer_id WHERE q.id = ?
  `).get(id);

  // GET /api/quick-prints: open single prints (queued, sending, printing) in queue
  // order, then the 10 most recently closed ones.
  router.get('/', (_req, res) => {
    const open = db.prepare(`
      SELECT q.*, p.name AS printer_name FROM quick_prints q
      LEFT JOIN printers p ON p.id = q.printer_id
      WHERE q.status IN ('queued', 'sending', 'printing')
      ORDER BY CASE q.status WHEN 'queued' THEN 1 ELSE 0 END, q.created_at, q.id
    `).all();
    const recent = db.prepare(`
      SELECT q.*, p.name AS printer_name FROM quick_prints q
      LEFT JOIN printers p ON p.id = q.printer_id
      WHERE q.status IN ('done', 'cancelled', 'failed')
      ORDER BY COALESCE(q.finished_at, q.created_at) DESC LIMIT 10
    `).all();
    res.json({ open, recent });
  });

  // POST /api/quick-prints  multipart: file, printer_model, required_material?, note?
  router.post('/', (req, res, next) => upload.single('file')(req, res, err => (err ? next(err) : next())), (req, res) => {
    const file = req.file;
    const cleanup = () => { if (file) fs.unlink(file.path, () => {}); };
    const missing = [];
    if (!file) missing.push('file');
    if (!req.body?.printer_model) missing.push('printer_model');
    if (missing.length) { cleanup(); return res.status(400).json({ error: `${missing.join(', ')} required` }); }

    const ext = path.extname(file.originalname).toLowerCase();
    if (!FILE_EXTS.has(ext)) { cleanup(); return res.status(400).json({ error: 'Upload a .3mf or .gcode file' }); }
    const model = db.prepare('SELECT model_id, connector FROM printer_models WHERE model_id = ?').get(req.body.printer_model);
    if (!model) { cleanup(); return res.status(400).json({ error: 'Unknown printer model' }); }
    if (model.connector === 'bambu' && ext !== '.3mf') {
      cleanup(); return res.status(400).json({ error: 'Bambu printers need a .3mf file exported from Bambu Studio or Orca Slicer' });
    }

    // Same rule as G-code uploads: the material the file was sliced for, unless the
    // operator chose one.
    let detected = null;
    try { detected = readSlicerMetadata(file.path, file.originalname).filament_type || null; } catch (_) { detected = null; }
    const chosen = typeof req.body.required_material === 'string' && req.body.required_material.trim() !== ''
      ? req.body.required_material.trim().toUpperCase() : null;
    const note = typeof req.body.note === 'string' && req.body.note.trim() !== '' ? req.body.note.trim().slice(0, 200) : null;

    const info = db.prepare(`
      INSERT INTO quick_prints (filename, filepath, printer_model, required_material, note, status, created_at)
      VALUES (?, ?, ?, ?, ?, 'queued', ?)
    `).run(file.originalname, path.basename(file.path), model.model_id, chosen || detected, note, Date.now());
    console.log(`[quick-print] queued ${file.originalname} for ${model.model_id}${chosen || detected ? ` (${chosen || detected})` : ''}`);

    // Start it right away on a printer that is already free.
    scheduler.sweepIdlePrinters();
    res.status(201).json(selectOne(info.lastInsertRowid));
  });

  // POST /api/quick-prints/:id/cancel: only while still waiting for a printer.
  router.post('/:id/cancel', (req, res) => {
    const row = selectOne(req.params.id);
    if (!row) return res.status(404).json({ error: 'Single print not found' });
    if (row.status !== 'queued') {
      return res.status(409).json({ error: 'Only a single print still waiting for a printer can be cancelled' });
    }
    db.prepare("UPDATE quick_prints SET status = 'cancelled', finished_at = ? WHERE id = ? AND status = 'queued'")
      .run(Date.now(), row.id);
    quick.removeFile(row);
    res.json(selectOne(row.id));
  });

  return router;
};
