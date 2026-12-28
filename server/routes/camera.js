const express = require('express');
const camera  = require('../bambu-camera');

// Mounted at /api/printers/:id/camera. mergeParams so :id from the mount path is visible.
module.exports = (db, cam = camera) => {
  const router = express.Router({ mergeParams: true });

  // GET /api/printers/:id/camera/snapshot: newest JPEG from a Bambu A1/P1 camera.
  router.get('/snapshot', async (req, res) => {
    const printer = db.prepare('SELECT id, type, ip, api_key FROM printers WHERE id = ?').get(req.params.id);
    if (!printer) return res.status(404).json({ error: 'Printer not found' });
    if (printer.type !== 'bambu') {
      return res.status(400).json({ error: 'Camera is only available for Bambu printers' });
    }
    if (!printer.ip || !printer.api_key) {
      return res.status(400).json({ error: 'ip and api_key (LAN access code) are required for the camera' });
    }
    try {
      const jpeg = await cam.getFrame(printer);
      res.set('Content-Type', 'image/jpeg');
      res.set('Cache-Control', 'no-store');
      res.send(jpeg);
    } catch (err) {
      res.status(503).json({ error: `Camera not available: ${err.message}` });
    }
  });

  return router;
};
