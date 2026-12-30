const express = require('express');
const axios   = require('axios');
const camera  = require('../bambu-camera');

// Fork: after the last viewer of an Anycubic stream leaves, capture is stopped this much
// later (it also keeps the chamber light on). Must exceed the client's 10 s reconnect
// pause so a dropped stream that reconnects does not restart capture every time.
const ANYCUBIC_IDLE_STOP_MS = 20000;

// Mounted at /api/printers/:id/camera. mergeParams so :id from the mount path is visible.
// `anycubic` and `http` are injectable for tests.
module.exports = (db, cam = camera, anycubic = null, http = axios) => {
  const router = express.Router({ mergeParams: true });
  const viewers = new Map();   // printer id -> number of open Anycubic streams
  const stopTimers = new Map(); // printer id -> pending stopCapture timer
  const streamUrls = new Map(); // printer id -> URL from the last startCapture
  const anycubicDriver = () => anycubic || require('../drivers/anycubic');

  // GET /api/printers/:id/camera/stream: Anycubic HTTP-FLV relayed from the printer.
  router.get('/stream', async (req, res) => {
    const printer = db.prepare('SELECT * FROM printers WHERE id = ?').get(req.params.id);
    if (!printer) return res.status(404).json({ error: 'Printer not found' });
    if (printer.type !== 'anycubic') {
      return res.status(400).json({ error: 'The video stream is only available for Anycubic printers' });
    }
    const id = printer.id;
    clearTimeout(stopTimers.get(id));
    stopTimers.delete(id);
    let upstream;
    try {
      // Capture is started once and shared: restarting it would cut other viewers off.
      if (!(viewers.get(id) > 0) || !streamUrls.has(id)) {
        streamUrls.set(id, await anycubicDriver().startCamera(printer));
      }
      upstream = await http.get(streamUrls.get(id), { responseType: 'stream', timeout: 8000, maxRedirects: 0 });
    } catch (err) {
      if (err.code === 'NOT_CONNECTED') return res.status(503).json({ error: 'Printer is not connected' });
      return res.status(503).json({ error: `Camera not available: ${err.message}` });
    }
    viewers.set(id, (viewers.get(id) || 0) + 1);
    res.set('Content-Type', 'video/x-flv');
    res.set('Cache-Control', 'no-store');
    upstream.data.pipe(res);
    let closed = false;
    const done = () => {
      if (closed) return;
      closed = true;
      try { upstream.data.destroy(); } catch (_) {}
      const left = (viewers.get(id) || 1) - 1;
      viewers.set(id, left);
      if (left <= 0) {
        stopTimers.set(id, setTimeout(() => {
          stopTimers.delete(id);
          if (!(viewers.get(id) > 0)) { streamUrls.delete(id); anycubicDriver().stopCamera(printer); }
        }, ANYCUBIC_IDLE_STOP_MS));
      }
    };
    res.on('close', done);
    upstream.data.on('end', () => { done(); res.end(); });
    upstream.data.on('error', () => { done(); res.end(); });
  });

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
