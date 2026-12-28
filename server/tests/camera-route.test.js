// Tests for GET /api/printers/:id/camera/snapshot (camera transport faked).

const request  = require('supertest');
const express  = require('express');
const Database = require('better-sqlite3');

let db, app, fakeCam;

beforeEach(() => {
  db = new Database(':memory:');
  db.exec(`CREATE TABLE printers (
    id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, ip TEXT NOT NULL,
    api_key TEXT NOT NULL DEFAULT '', type TEXT DEFAULT 'prusa', model TEXT NOT NULL DEFAULT 'x', created_at INTEGER NOT NULL DEFAULT 0
  );`);
  db.prepare("INSERT INTO printers (name, ip, api_key, type) VALUES ('P1S_01', '192.168.1.10', 'code1234', 'bambu')").run();
  db.prepare("INSERT INTO printers (name, ip, api_key, type) VALUES ('MK4S_01', '192.168.1.11', 'k', 'prusa')").run();
  db.prepare("INSERT INTO printers (name, ip, api_key, type) VALUES ('P1S_02', '192.168.1.12', '', 'bambu')").run();
  fakeCam = { getFrame: jest.fn() };
  app = express();
  app.use('/api/printers/:id/camera', require('../routes/camera')(db, fakeCam));
});

test('returns the JPEG for a Bambu printer', async () => {
  fakeCam.getFrame.mockResolvedValue(Buffer.from([0xff, 0xd8, 1, 2, 0xff, 0xd9]));
  const res = await request(app).get('/api/printers/1/camera/snapshot');
  expect(res.status).toBe(200);
  expect(res.headers['content-type']).toBe('image/jpeg');
  expect(res.headers['cache-control']).toBe('no-store');
  expect(fakeCam.getFrame).toHaveBeenCalledWith(expect.objectContaining({ id: 1, ip: '192.168.1.10', api_key: 'code1234' }));
});

test('404 for an unknown printer', async () => {
  const res = await request(app).get('/api/printers/99/camera/snapshot');
  expect(res.status).toBe(404);
  expect(res.body.error).toBe('Printer not found');
});

test('400 for a non-Bambu printer', async () => {
  const res = await request(app).get('/api/printers/2/camera/snapshot');
  expect(res.status).toBe(400);
  expect(fakeCam.getFrame).not.toHaveBeenCalled();
});

test('400 when the access code is missing', async () => {
  const res = await request(app).get('/api/printers/3/camera/snapshot');
  expect(res.status).toBe(400);
});

test('503 with the reason when the camera does not answer', async () => {
  fakeCam.getFrame.mockRejectedValue(new Error('ECONNREFUSED'));
  const res = await request(app).get('/api/printers/1/camera/snapshot');
  expect(res.status).toBe(503);
  expect(res.body.error).toBe('Camera not available: ECONNREFUSED');
});
