// Tests for GET /api/printers/:id/ams and PUT /api/printers/:id/ams/slots/:slot
// (fork, docs/ams.md). The driver and the event log are faked through the factory.

const request  = require('supertest');
const express  = require('express');
const Database = require('better-sqlite3');

let db, app, driver, events;

const amsState = (activeSlot = null) => ({
  units: [{ id: 0, humidity: '4', trays: [0, 1, 2, 3].map(i => ({ slot: i, tray: i, loaded: true, type: 'PLA', active: i === activeSlot })) }],
  external: { slot: -1, loaded: false },
});

beforeEach(() => {
  db = new Database(':memory:');
  db.exec(`CREATE TABLE printers (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, ip TEXT, type TEXT,
    status TEXT DEFAULT 'IDLE', serial_number TEXT DEFAULT 'SN1', has_ams INTEGER);`);
  db.prepare("INSERT INTO printers (name, ip, type) VALUES ('P1S_01', '1.2.3.4', 'bambu')").run();
  db.prepare("INSERT INTO printers (name, ip, type) VALUES ('MK4S_01', '1.2.3.5', 'prusa')").run();
  db.prepare("INSERT INTO printers (name, ip, type, has_ams) VALUES ('P1S_02', '1.2.3.6', 'bambu', 0)").run();
  driver = { getAmsDetails: jest.fn(() => amsState()), setAmsFilament: jest.fn() };
  events = { insert: jest.fn() };
  app = express();
  app.use(express.json());
  app.use('/api/printers/:id/ams', require('../routes/ams')(db, driver, events));
});

describe('GET /api/printers/:id/ams', () => {
  test('returns contents, has_ams and the filament options', async () => {
    const res = await request(app).get('/api/printers/1/ams');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ has_ams: null, connected: true, ams: amsState() });
    expect(res.body.filament_options).toContainEqual(expect.objectContaining({ id: 'GFL99', type: 'PLA', tempMin: 190, tempMax: 240 }));
  });

  test('connected false while the printer has not reported', async () => {
    driver.getAmsDetails.mockReturnValue(null);
    const res = await request(app).get('/api/printers/1/ams');
    expect(res.body).toMatchObject({ connected: false, ams: null });
  });

  test('a printer marked without AMS shows only its external spool', async () => {
    driver.getAmsDetails.mockReturnValue({ ...amsState(), external: { slot: -1, loaded: true, type: 'PETG', color: '#ffffff' } });
    const res = await request(app).get('/api/printers/3/ams');
    expect(res.body).toMatchObject({ has_ams: 0, connected: true, ams: { units: [], external: { loaded: true, type: 'PETG' } } });
  });

  test('400 for a non-Bambu printer, 404 for an unknown one', async () => {
    expect((await request(app).get('/api/printers/2/ams')).status).toBe(400);
    expect((await request(app).get('/api/printers/9/ams')).status).toBe(404);
  });
});

describe('PUT /api/printers/:id/ams/slots/:slot', () => {
  test('sends the preset and colour to the printer and logs an event', async () => {
    const res = await request(app).put('/api/printers/1/ams/slots/2').send({ filament_id: 'GFG99', color: 'ffd700' });
    expect(res.status).toBe(202);
    expect(driver.setAmsFilament).toHaveBeenCalledWith(expect.objectContaining({ id: 1 }), {
      slot: 2, trayInfoIdx: 'GFG99', trayType: 'PETG', color: '#FFD700', tempMin: 220, tempMax: 270,
    });
    expect(events.insert).toHaveBeenCalledWith(1, 'info_changed', 'AMS A3: Generic PETG #FFD700');
  });

  test('400 on missing fields, unknown filament, bad colour or slot', async () => {
    expect((await request(app).put('/api/printers/1/ams/slots/0').send({})).body.error).toBe('filament_id, color required');
    expect((await request(app).put('/api/printers/1/ams/slots/0').send({ filament_id: 'NOPE', color: '#000000' })).status).toBe(400);
    expect((await request(app).put('/api/printers/1/ams/slots/0').send({ filament_id: 'GFL99', color: 'red' })).status).toBe(400);
    expect((await request(app).put('/api/printers/1/ams/slots/16').send({ filament_id: 'GFL99', color: '#000000' })).status).toBe(400);
    expect(driver.setAmsFilament).not.toHaveBeenCalled();
  });

  test('409 for the tray in use during a print', async () => {
    db.prepare("UPDATE printers SET status = 'PRINTING' WHERE id = 1").run();
    driver.getAmsDetails.mockReturnValue(amsState(1));
    const res = await request(app).put('/api/printers/1/ams/slots/1').send({ filament_id: 'GFL99', color: '#000000' });
    expect(res.status).toBe(409);
    // another tray during the same print is fine
    expect((await request(app).put('/api/printers/1/ams/slots/0').send({ filament_id: 'GFL99', color: '#000000' })).status).toBe(202);
  });

  test('409 for an AMS slot when the printer is marked without AMS', async () => {
    expect((await request(app).put('/api/printers/3/ams/slots/0').send({ filament_id: 'GFL99', color: '#000000' })).status).toBe(409);
  });

  test('the external spool (slot -1) can be set, also without AMS', async () => {
    const res = await request(app).put('/api/printers/3/ams/slots/-1').send({ filament_id: 'GFG99', color: '#ffffff' });
    expect(res.status).toBe(202);
    expect(driver.setAmsFilament).toHaveBeenCalledWith(expect.objectContaining({ id: 3 }), expect.objectContaining({ slot: -1, trayType: 'PETG' }));
    expect(events.insert).toHaveBeenCalledWith(3, 'info_changed', 'External spool: Generic PETG #FFFFFF');
    expect((await request(app).put('/api/printers/3/ams/slots/-2').send({ filament_id: 'GFG99', color: '#ffffff' })).status).toBe(400);
  });

  test('409 for the external spool while it feeds the current print', async () => {
    db.prepare("UPDATE printers SET status = 'PRINTING' WHERE id = 3").run();
    expect((await request(app).put('/api/printers/3/ams/slots/-1').send({ filament_id: 'GFG99', color: '#ffffff' })).status).toBe(409);
    // AMS printer feeding from a tray: the external spool is free to change
    db.prepare("UPDATE printers SET status = 'PRINTING' WHERE id = 1").run();
    driver.getAmsDetails.mockReturnValue(amsState(1));
    expect((await request(app).put('/api/printers/1/ams/slots/-1').send({ filament_id: 'GFG99', color: '#ffffff' })).status).toBe(202);
  });

  test('503 when the printer is not connected', async () => {
    driver.setAmsFilament.mockImplementation(() => { throw Object.assign(new Error('x'), { code: 'NOT_CONNECTED' }); });
    const res = await request(app).put('/api/printers/1/ams/slots/0').send({ filament_id: 'GFL99', color: '#000000' });
    expect(res.status).toBe(503);
    expect(events.insert).not.toHaveBeenCalled();
  });

  test('404 for an unknown printer', async () => {
    expect((await request(app).put('/api/printers/9/ams/slots/0').send({ filament_id: 'GFL99', color: '#000000' })).status).toBe(404);
  });
});

// Fork: Anycubic shows its spools; only the external spool can be set, stored on the row.
describe('Anycubic printers', () => {
  let acApp, acDriver;
  beforeEach(() => {
    db.exec('ALTER TABLE printers ADD COLUMN loaded_material TEXT; ALTER TABLE printers ADD COLUMN loaded_color TEXT;');
    db.prepare("INSERT INTO printers (name, ip, type) VALUES ('Anycubic-S1Max', '192.168.1.36', 'anycubic')").run(); // id 4
    acDriver = { getAmsDetails: jest.fn(() => ({ units: [], external: { slot: -1, loaded: false } })) };
    acApp = express();
    acApp.use(express.json());
    acApp.use('/api/printers/:id/ams', require('../routes/ams')(db, driver, events, acDriver));
  });

  test('GET uses the Anycubic driver and says only the external spool is editable', async () => {
    const res = await request(acApp).get('/api/printers/4/ams');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ editable: 'external', connected: true });
    expect(acDriver.getAmsDetails).toHaveBeenCalled();
    expect(driver.getAmsDetails).not.toHaveBeenCalled();
  });

  test('PUT on the external spool stores the material on the printer row, nothing sent', async () => {
    const res = await request(acApp).put('/api/printers/4/ams/slots/-1').send({ filament_id: 'GFG99', color: '#00ff00' });
    expect(res.status).toBe(202);
    expect(res.body).toMatchObject({ sent: false, stored: true, type: 'PETG' });
    expect(db.prepare('SELECT loaded_material, loaded_color FROM printers WHERE id = 4').get())
      .toEqual({ loaded_material: 'PETG', loaded_color: '#00FF00' });
    expect(driver.setAmsFilament).not.toHaveBeenCalled();
  });

  test('PUT on an ACE slot is refused', async () => {
    const res = await request(acApp).put('/api/printers/4/ams/slots/1').send({ filament_id: 'GFL99', color: '#000000' });
    expect(res.status).toBe(400);
  });
});
