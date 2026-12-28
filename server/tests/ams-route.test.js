// Tests for GET /api/printers/:id/ams (driver state faked through the factory argument).

const request  = require('supertest');
const express  = require('express');
const Database = require('better-sqlite3');

let db, app, fake;

beforeEach(() => {
  db = new Database(':memory:');
  db.exec(`CREATE TABLE printers (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, ip TEXT, type TEXT);`);
  db.prepare("INSERT INTO printers (name, ip, type) VALUES ('P1S_01', '1.2.3.4', 'bambu')").run();
  db.prepare("INSERT INTO printers (name, ip, type) VALUES ('MK4S_01', '1.2.3.5', 'prusa')").run();
  fake = jest.fn();
  app = express();
  app.use('/api/printers/:id/ams', require('../routes/ams')(db, fake));
});

test('returns the AMS contents of a Bambu printer', async () => {
  const ams = { units: [{ id: 0, humidity: '4', trays: [] }], external: { slot: -1, loaded: false } };
  fake.mockReturnValue(ams);
  const res = await request(app).get('/api/printers/1/ams');
  expect(res.status).toBe(200);
  expect(res.body).toEqual({ connected: true, ams });
});

test('connected false while the printer has not reported', async () => {
  fake.mockReturnValue(null);
  const res = await request(app).get('/api/printers/1/ams');
  expect(res.body).toEqual({ connected: false, ams: null });
});

test('400 for a non-Bambu printer', async () => {
  const res = await request(app).get('/api/printers/2/ams');
  expect(res.status).toBe(400);
});

test('404 for an unknown printer', async () => {
  const res = await request(app).get('/api/printers/9/ams');
  expect(res.status).toBe(404);
});
