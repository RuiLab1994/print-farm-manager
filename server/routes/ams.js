const express = require('express');

// GET /api/printers/:id/ams: live AMS contents of one Bambu printer (fork feature,
// see docs/ams.md). Mounted with mergeParams so :id from the mount path is visible.
module.exports = (db, getAmsDetails = require('../drivers/bambu').getAmsDetails) => {
  const router = express.Router({ mergeParams: true });

  router.get('/', (req, res) => {
    const printer = db.prepare('SELECT id, type FROM printers WHERE id = ?').get(req.params.id);
    if (!printer) return res.status(404).json({ error: 'Printer not found' });
    if (printer.type !== 'bambu') return res.status(400).json({ error: 'AMS is only available for Bambu printers' });
    const ams = getAmsDetails(printer);
    res.json({ connected: ams !== null, ams });
  });

  return router;
};
