// Tests for single prints (fork, docs/quick-prints.md): the Dashboard queue route and the
// dispatch logic in server/quick-prints.js. Driver, scheduler and event log faked.

const fs       = require('fs');
const request  = require('supertest');
const express  = require('express');
const Database = require('better-sqlite3');
const quick    = require('../quick-prints');
const { buildZip } = require('./helpers/build-zip');

const sliced = (type) => buildZip({
  'Metadata/slice_info.config': `<config><plate><metadata key="index" value="1"/><filament id="1" type="${type}"/></plate></config>`,
  'Metadata/plate_1.gcode': 'G28\n',
});

let db, app, scheduler, created;

function makeDb() {
  const d = new Database(':memory:');
  d.exec(`
    CREATE TABLE printer_models (model_id TEXT PRIMARY KEY, label TEXT, connector TEXT);
    INSERT INTO printer_models VALUES ('p1s', 'P1S', 'bambu'), ('mk4s', 'MK4S', 'prusa');
    CREATE TABLE printers (id INTEGER PRIMARY KEY, name TEXT, type TEXT DEFAULT 'bambu', model TEXT DEFAULT 'p1s',
      status TEXT DEFAULT 'IDLE', is_held INTEGER DEFAULT 0, is_active INTEGER DEFAULT 1, manual_print INTEGER DEFAULT 0,
      has_ams INTEGER, live_filaments TEXT, loaded_material TEXT);
    CREATE TABLE jobs (id INTEGER PRIMARY KEY, printer_id INTEGER, status TEXT);
    CREATE TABLE parts (id INTEGER PRIMARY KEY, completed_qty INTEGER DEFAULT 0);
    INSERT INTO parts (id, completed_qty) VALUES (1, 5);
  `);
  quick.ensureSchema(d);
  return d;
}

beforeEach(() => {
  db = makeDb();
  created = [];
  scheduler = { sweepIdlePrinters: jest.fn() };
  app = express();
  app.use('/api/quick-prints', require('../routes/quick-prints')(db, scheduler));
});

afterEach(() => {
  for (const r of db.prepare('SELECT * FROM quick_prints').all()) quick.removeFile(r);
});

const post = (fields, buf = sliced('PLA'), name = 'portachiavi.gcode.3mf') => {
  let r = request(app).post('/api/quick-prints');
  if (buf) r = r.attach('file', buf, name);
  for (const [k, v] of Object.entries(fields)) r = r.field(k, v);
  return r;
};

describe('POST /api/quick-prints', () => {
  test('queues the file with the material read from it and sweeps free printers', async () => {
    const res = await post({ printer_model: 'p1s', note: 'per Marco' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ filename: 'portachiavi.gcode.3mf', printer_model: 'p1s', required_material: 'PLA', status: 'queued', note: 'per Marco' });
    expect(fs.existsSync(quick.fileFor(res.body))).toBe(true);
    expect(scheduler.sweepIdlePrinters).toHaveBeenCalled();
  });

  test('an explicit material wins over the file', async () => {
    const res = await post({ printer_model: 'p1s', required_material: 'petg' });
    expect(res.body.required_material).toBe('PETG');
  });

  test('400 when file or model is missing', async () => {
    expect((await post({}, sliced('PLA'))).status).toBe(400);
    const res = await post({ printer_model: 'p1s' }, null);
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/file/);
  });

  test('400 for an unknown model or a plain G-code for a Bambu', async () => {
    expect((await post({ printer_model: 'x9' })).status).toBe(400);
    expect((await post({ printer_model: 'p1s' }, Buffer.from('G28\n'), 'a.gcode')).status).toBe(400);
  });
});

describe('GET and cancel', () => {
  test('lists open prints and cancels a queued one', async () => {
    const { body: qp } = await post({ printer_model: 'p1s' });
    let res = await request(app).get('/api/quick-prints');
    expect(res.body.open).toHaveLength(1);
    res = await request(app).post(`/api/quick-prints/${qp.id}/cancel`);
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('cancelled');
    expect(fs.existsSync(quick.fileFor(qp))).toBe(false);
    res = await request(app).get('/api/quick-prints');
    expect(res.body).toMatchObject({ open: [], recent: [{ id: qp.id, status: 'cancelled' }] });
  });

  test('404 for an unknown id, 409 once it is on a printer', async () => {
    expect((await request(app).post('/api/quick-prints/99/cancel')).status).toBe(404);
    const { body: qp } = await post({ printer_model: 'p1s' });
    db.prepare("UPDATE quick_prints SET status = 'printing' WHERE id = ?").run(qp.id);
    expect((await request(app).post(`/api/quick-prints/${qp.id}/cancel`)).status).toBe(409);
  });
});

describe('dispatch (server/quick-prints.js)', () => {
  const driver = () => ({ uploadAndPrint: jest.fn().mockResolvedValue(), getTelemetry: jest.fn(), getAmsDetails: jest.fn(() => null) });
  const queue = (fields = {}) => db.prepare(
    "INSERT INTO quick_prints (filename, filepath, printer_model, required_material, status, created_at) VALUES (?, ?, ?, ?, 'queued', ?)"
  ).run(fields.filename || 'a.3mf', fields.filepath || 'a.3mf', fields.model || 'p1s', fields.material ?? 'PLA', fields.at || 1).lastInsertRowid;
  const addPrinter = (cols) => db.prepare(
    `INSERT INTO printers (${Object.keys(cols).join(', ')}) VALUES (${Object.keys(cols).map(() => '?').join(', ')})`
  ).run(...Object.values(cols)).lastInsertRowid;

  test('a free printer of the right model and material takes the oldest print and is locked', () => {
    const pid = addPrinter({ name: 'N1', has_ams: 0, live_filaments: '{"-1":"PLA"}' });
    const second = queue({ at: 2 });
    const first = queue({ at: 1 });
    const r = quick.reserve(db, { id: pid }, { driver: driver(), busy: false });
    expect(r.qp.id).toBe(first);
    expect(r.amsSlot).toBe(-1);
    expect(db.prepare('SELECT status, printer_id FROM quick_prints WHERE id = ?').get(first)).toEqual({ status: 'sending', printer_id: pid });
    expect(db.prepare('SELECT manual_print FROM printers WHERE id = ?').get(pid).manual_print).toBe(1);
    expect(db.prepare('SELECT status FROM quick_prints WHERE id = ?').get(second).status).toBe('queued');
  });

  test('wrong material, wrong model, held, busy or with a farm job: no reservation', () => {
    queue();
    const petg = addPrinter({ name: 'N8', has_ams: 0, live_filaments: '{"-1":"PETG"}' });
    const prusa = addPrinter({ name: 'MK4', model: 'mk4s', loaded_material: 'PLA' });
    const held = addPrinter({ name: 'N2', has_ams: 0, live_filaments: '{"-1":"PLA"}', is_held: 1 });
    const working = addPrinter({ name: 'N3', has_ams: 0, live_filaments: '{"-1":"PLA"}' });
    db.prepare("INSERT INTO jobs (printer_id, status) VALUES (?, 'printing')").run(working);
    const busy = addPrinter({ name: 'N7', has_ams: 0, live_filaments: '{"-1":"PLA"}' });
    for (const id of [petg, prusa, held, working]) expect(quick.reserve(db, { id }, { driver: driver(), busy: false })).toBeNull();
    expect(quick.reserve(db, { id: busy }, { driver: driver(), busy: true })).toBeNull();
  });

  test('with an AMS the slot holding the material is used', () => {
    const pid = addPrinter({ name: 'N2', live_filaments: '{"0":"PETG","2":"PLA"}' });
    queue();
    expect(quick.reserve(db, { id: pid }, { driver: driver(), busy: false }).amsSlot).toBe(2);
  });

  test('send starts the print; a failed upload puts it back, and fails it after the last attempt', async () => {
    const pid = addPrinter({ name: 'N1', has_ams: 0, live_filaments: '{"-1":"PLA"}' });
    const id = queue();
    const events = { insert: jest.fn() };
    const uploads = new Set();

    const bad = driver();
    bad.uploadAndPrint.mockRejectedValue(new Error('FTP refused'));
    for (let i = 1; i <= quick.MAX_SEND_ATTEMPTS; i++) {
      const r = quick.reserve(db, { id: pid }, { driver: bad, busy: false });
      expect(await quick.send(db, r, { driver: bad, events, activeUploads: uploads })).toBe(false);
      expect(db.prepare('SELECT manual_print FROM printers WHERE id = ?').get(pid).manual_print).toBe(0);
    }
    expect(db.prepare('SELECT status, attempts FROM quick_prints WHERE id = ?').get(id)).toEqual({ status: 'failed', attempts: 3 });

    const id2 = queue();
    const good = driver();
    const r = quick.reserve(db, { id: pid }, { driver: good, busy: false });
    expect(await quick.send(db, r, { driver: good, events, activeUploads: uploads })).toBe(true);
    expect(good.uploadAndPrint.mock.calls[0][3]).toEqual({ amsSlot: -1 });
    expect(db.prepare('SELECT status FROM quick_prints WHERE id = ?').get(id2).status).toBe('printing');
    expect(uploads.size).toBe(0);
    expect(db.prepare('SELECT completed_qty FROM parts WHERE id = 1').get().completed_qty).toBe(5);
  });

  test('plate clear closes it; a restart mid-upload marks it printing', () => {
    const pid = addPrinter({ name: 'N1' });
    const a = queue();
    db.prepare("UPDATE quick_prints SET status = 'sending', printer_id = ? WHERE id = ?").run(pid, a);
    quick.recoverInterrupted(db);
    expect(db.prepare('SELECT status FROM quick_prints WHERE id = ?').get(a).status).toBe('printing');
    expect(quick.closeOnPrinter(db, pid)).toBe(1);
    expect(db.prepare('SELECT status FROM quick_prints WHERE id = ?').get(a).status).toBe('done');
  });
});

describe('scheduler gives single prints priority', () => {
  test('a sweep sends the single print instead of reserving a production job', async () => {
    jest.resetModules();
    const drv = { uploadAndPrint: jest.fn().mockResolvedValue(), getTelemetry: jest.fn(), getAmsDetails: jest.fn(() => null) };
    jest.doMock('../drivers', () => ({ getDriver: () => drv }));
    jest.doMock('../events', () => ({ insert: jest.fn() }));
    const JobScheduler = require('../scheduler');
    db.exec(`CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);`);
    db.prepare("INSERT INTO printers (id, name, has_ams, live_filaments) VALUES (1, 'N1', 0, '{\"-1\":\"PLA\"}')").run();
    db.prepare("INSERT INTO quick_prints (filename, filepath, printer_model, required_material, status, created_at) VALUES ('a.3mf', 'a.3mf', 'p1s', 'PLA', 'queued', 1)").run();
    const s = new JobScheduler(db, { on: () => {} });
    s._reserveJob = jest.fn(() => null);
    await s._sweepInBatches([{ id: 1, name: 'N1', type: 'bambu' }]);
    expect(drv.uploadAndPrint).toHaveBeenCalledTimes(1);
    expect(s._reserveJob).not.toHaveBeenCalled();
    expect(db.prepare('SELECT status FROM quick_prints').get().status).toBe('printing');
  });
});
