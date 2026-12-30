// Tests for server/routes/printer-control.js (fork, docs/printer-control.md):
// telemetry, controls, free prints and plate-clear. Driver, scheduler and event log faked.

const request  = require('supertest');
const express  = require('express');
const Database = require('better-sqlite3');

let db, app, driver, scheduler, events;

beforeEach(() => {
  db = new Database(':memory:');
  db.exec(`
    CREATE TABLE printers (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, type TEXT, status TEXT DEFAULT 'IDLE',
      is_held INTEGER DEFAULT 0, is_active INTEGER DEFAULT 1, has_ams INTEGER, manual_print INTEGER DEFAULT 0, serial_number TEXT DEFAULT 'SN',
      job_name TEXT, job_progress REAL, job_time_remaining INTEGER);
    CREATE TABLE jobs (id INTEGER PRIMARY KEY, printer_id INTEGER, status TEXT, part_id INTEGER, parts_per_plate INTEGER DEFAULT 1,
      started_at INTEGER, created_at INTEGER DEFAULT 0);
    CREATE TABLE parts (id INTEGER PRIMARY KEY, name TEXT, project_id INTEGER, completed_qty INTEGER DEFAULT 0);
    CREATE TABLE projects (id INTEGER PRIMARY KEY, name TEXT);
  `);
  db.prepare("INSERT INTO printers (name, type) VALUES ('N3', 'bambu')").run();
  db.prepare("INSERT INTO printers (name, type) VALUES ('MK4', 'prusa')").run();
  driver = {
    getTelemetry: jest.fn(() => ({ connected: true, nozzle: { temp: 220, target: 220 } })),
    sendControl: jest.fn(),
    uploadAndPrint: jest.fn().mockResolvedValue(undefined),
  };
  scheduler = { _activeUploads: new Set(), scheduleForPrinter: jest.fn() };
  events = { insert: jest.fn() };
  app = express();
  app.use('/api/printers/:id', require('../routes/printer-control')(db, scheduler, {
    getDriver: t => (t === 'bambu' ? driver : {}), events,
  }));
});

const file = Buffer.from('PK fake 3mf');

describe('GET telemetry', () => {
  test('returns live values and manual_print', async () => {
    const res = await request(app).get('/api/printers/1/telemetry');
    expect(res.body).toMatchObject({ supported: true, manual_print: 0, can_free_print: true, telemetry: { nozzle: { temp: 220 } } });
  });
  test('current print: file, progress and the farm job with part and project', async () => {
    db.prepare("UPDATE printers SET job_name = 'corone.gcode', job_progress = 56, job_time_remaining = 6180 WHERE id = 1").run();
    db.prepare("INSERT INTO projects VALUES (1, 'Mercede 40cm')").run();
    db.prepare("INSERT INTO parts (id, name, project_id) VALUES (3, 'Corone da 40', 1)").run();
    db.prepare("INSERT INTO jobs (id, printer_id, status, part_id, parts_per_plate) VALUES (12, 1, 'printing', 3, 2)").run();
    const res = await request(app).get('/api/printers/1/telemetry');
    expect(res.body.current).toEqual({
      file: 'corone.gcode', progress: 56, remaining_secs: 6180,
      job: expect.objectContaining({ id: 12, part_name: 'Corone da 40', project_name: 'Mercede 40cm', parts_per_plate: 2 }),
    });
  });

  test('unsupported driver and unknown printer', async () => {
    expect((await request(app).get('/api/printers/2/telemetry')).body.supported).toBe(false);
    expect((await request(app).get('/api/printers/9/telemetry')).status).toBe(404);
  });
});

describe('POST control', () => {
  test('sends the action and logs pause/resume/stop', async () => {
    const res = await request(app).post('/api/printers/1/control').send({ action: 'stop' });
    expect(res.status).toBe(202);
    expect(driver.sendControl).toHaveBeenCalledWith(expect.objectContaining({ id: 1 }), 'stop');
    expect(events.insert).toHaveBeenCalledWith(1, 'operator_control', 'stop sent from the farm');
  });
  test('light is not logged', async () => {
    await request(app).post('/api/printers/1/control').send({ action: 'light_on' });
    expect(events.insert).not.toHaveBeenCalled();
  });
  test('400 unknown action or unsupported printer, 503 not connected', async () => {
    expect((await request(app).post('/api/printers/1/control').send({ action: 'explode' })).status).toBe(400);
    expect((await request(app).post('/api/printers/2/control').send({ action: 'pause' })).status).toBe(400);
    driver.sendControl.mockImplementation(() => { throw Object.assign(new Error('x'), { code: 'NOT_CONNECTED' }); });
    expect((await request(app).post('/api/printers/1/control').send({ action: 'pause' })).status).toBe(503);
  });
});

describe('POST free-print', () => {
  test('uploads, starts, blocks the scheduler and creates no job', async () => {
    const res = await request(app).post('/api/printers/1/free-print').field('ams_slot', '2').attach('file', file, 'stellario.3mf');
    expect(res.status).toBe(202);
    const [p, filePath, name, opts] = driver.uploadAndPrint.mock.calls[0];
    expect(p.id).toBe(1);
    expect(name).toBe('stellario.3mf');
    expect(opts).toEqual({ amsSlot: 2 });
    expect(db.prepare('SELECT manual_print FROM printers WHERE id = 1').get().manual_print).toBe(1);
    expect(db.prepare('SELECT COUNT(*) AS n FROM jobs').get().n).toBe(0);
    expect(scheduler._activeUploads.size).toBe(0);
    expect(events.insert).toHaveBeenCalledWith(1, 'free_print', 'Free print started: stellario.3mf (AMS slot 2, not counted)');
  });

  test('external spool when the printer has no AMS', async () => {
    db.prepare('UPDATE printers SET has_ams = 0').run();
    await request(app).post('/api/printers/1/free-print').field('ams_slot', '1').attach('file', file, 'a.3mf');
    expect(driver.uploadAndPrint.mock.calls[0][3]).toEqual({ amsSlot: -1 });
  });

  test('upload failure gives the printer back to the farm', async () => {
    driver.uploadAndPrint.mockRejectedValue(new Error('FTPS timeout'));
    const res = await request(app).post('/api/printers/1/free-print').attach('file', file, 'a.3mf');
    expect(res.status).toBe(502);
    expect(db.prepare('SELECT manual_print FROM printers WHERE id = 1').get().manual_print).toBe(0);
  });

  test('400 without a file or with a non-3mf file', async () => {
    expect((await request(app).post('/api/printers/1/free-print')).status).toBe(400);
    expect((await request(app).post('/api/printers/1/free-print').attach('file', file, 'a.gcode')).status).toBe(400);
  });

  test.each([
    ['printing', "UPDATE printers SET status = 'PRINTING'"],
    ['held', 'UPDATE printers SET is_held = 1'],
    ['already a free print', 'UPDATE printers SET manual_print = 1'],
    ['farm job', "INSERT INTO jobs (printer_id, status) VALUES (1, 'printing')"],
  ])('409 when %s', async (_label, sql) => {
    db.prepare(sql).run();
    const res = await request(app).post('/api/printers/1/free-print').attach('file', file, 'a.3mf');
    expect(res.status).toBe(409);
    expect(driver.uploadAndPrint).not.toHaveBeenCalled();
  });
});

describe('POST plate-clear', () => {
  test('clears the flag, logs and asks the scheduler for work', async () => {
    db.prepare("UPDATE printers SET manual_print = 1, status = 'FINISHED'").run();
    const res = await request(app).post('/api/printers/1/plate-clear');
    expect(res.status).toBe(200);
    expect(res.body.manual_print).toBe(0);
    expect(scheduler.scheduleForPrinter).toHaveBeenCalledWith(expect.objectContaining({ id: 1 }));
    expect(events.insert).toHaveBeenCalledWith(1, 'free_print', 'Plate cleared after free print');
  });
  test('closes a single print from the Dashboard that was on this printer (docs/quick-prints.md)', async () => {
    require('../quick-prints').ensureSchema(db);
    db.prepare("INSERT INTO quick_prints (filename, filepath, printer_model, status, printer_id, created_at) VALUES ('a.3mf', 'missing.3mf', 'p1s', 'printing', 1, 1)").run();
    db.prepare("UPDATE printers SET manual_print = 1, status = 'FINISHED'").run();
    expect((await request(app).post('/api/printers/1/plate-clear')).status).toBe(200);
    expect(db.prepare('SELECT status FROM quick_prints').get().status).toBe('done');
  });
  test('409 while still printing or without a free print, 404 unknown', async () => {
    expect((await request(app).post('/api/printers/1/plate-clear')).status).toBe(409);
    db.prepare("UPDATE printers SET manual_print = 1, status = 'PRINTING'").run();
    expect((await request(app).post('/api/printers/1/plate-clear')).status).toBe(409);
    expect((await request(app).post('/api/printers/9/plate-clear')).status).toBe(404);
  });
});
