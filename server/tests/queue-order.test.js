// Fork (docs/web-app.md, Print Queue): the print order is set only by dragging parts in
// the Print Queue (parts.queue_rank). Covers PUT /api/parts/queue/order, the queue list
// order, and the scheduler's candidate order.

const request  = require('supertest');
const express  = require('express');
const Database = require('better-sqlite3');
const { candidateSql, SCHEDULER_COLUMNS, materialBinds } = require('../candidate-query');

let db, app;

beforeEach(() => {
  db = new Database(':memory:');
  db.exec(`
    CREATE TABLE printers (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, model TEXT NOT NULL, group_name TEXT,
      loaded_material TEXT, loaded_color TEXT, status TEXT DEFAULT 'IDLE', is_held INTEGER DEFAULT 0, is_active INTEGER DEFAULT 1);
    CREATE TABLE projects (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, status TEXT DEFAULT 'active',
      priority INTEGER DEFAULT 0, created_at INTEGER DEFAULT 0, required_material TEXT, required_color TEXT, allowed_groups TEXT);
    CREATE TABLE parts (id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL, name TEXT NOT NULL,
      target_qty INTEGER NOT NULL, completed_qty INTEGER DEFAULT 0, status TEXT DEFAULT 'open', sort_order INTEGER DEFAULT 0,
      print_time_seconds INTEGER, queue_rank INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
    CREATE TABLE gcodes (id INTEGER PRIMARY KEY AUTOINCREMENT, part_id INTEGER NOT NULL, printer_model TEXT NOT NULL,
      filename TEXT NOT NULL, filepath TEXT NOT NULL, parts_per_plate INTEGER NOT NULL, est_print_secs INTEGER,
      allowed_groups TEXT, required_material TEXT, required_color TEXT, ams_slot INTEGER, created_at INTEGER NOT NULL);
    CREATE TABLE jobs (id INTEGER PRIMARY KEY AUTOINCREMENT, part_id INTEGER NOT NULL, printer_id INTEGER, status TEXT,
      parts_per_plate INTEGER NOT NULL, started_at INTEGER, created_at INTEGER DEFAULT 0);
    INSERT INTO projects (id, name, priority) VALUES (1, 'Mercede', 0), (2, 'San Rocco', 1);
    INSERT INTO parts (id, project_id, name, target_qty, sort_order, created_at, updated_at) VALUES
      (1, 1, 'Corone', 10, 0, 1, 1), (2, 1, 'Stellario', 3, 1, 1, 1), (3, 2, 'Corpo', 1, 0, 1, 1);
    INSERT INTO gcodes (part_id, printer_model, filename, filepath, parts_per_plate, created_at)
      VALUES (1, 'p1s', 'a', 'a', 1, 1), (2, 'p1s', 'b', 'b', 1, 1), (3, 'p1s', 'c', 'c', 1, 1);
  `);
  jest.resetModules();
  app = express();
  app.use(express.json());
  app.use('/api/parts', require('../routes/parts')(db));
});

const queueNames = async () => (await request(app).get('/api/parts/queue')).body.parts.map(p => p.part_name);
const nextPart = (ranked = true) => db.prepare(candidateSql(SCHEDULER_COLUMNS, 0, { ranked }))
  .get('p1s', null, ...materialBinds({}), null)?.part_id;

describe('PUT /api/parts/queue/order', () => {
  test('sets the order; the queue and the scheduler both follow it, across projects', async () => {
    expect(await queueNames()).toEqual(['Corone', 'Stellario', 'Corpo']);
    expect(nextPart()).toBe(1);

    const res = await request(app).put('/api/parts/queue/order').send({ part_ids: [3, 1, 2] });
    expect(res.status).toBe(200);
    expect(db.prepare('SELECT id, queue_rank FROM parts ORDER BY id').all())
      .toEqual([{ id: 1, queue_rank: 2 }, { id: 2, queue_rank: 3 }, { id: 3, queue_rank: 1 }]);
    expect(await queueNames()).toEqual(['Corpo', 'Corone', 'Stellario']);
    expect(nextPart()).toBe(3); // San Rocco's part first although its project priority is lower
  });

  test('a new part (no rank yet) goes after the ranked ones', async () => {
    await request(app).put('/api/parts/queue/order').send({ part_ids: [2, 3, 1] });
    db.prepare("INSERT INTO parts (id, project_id, name, target_qty, created_at, updated_at) VALUES (4, 1, 'Nuovo', 5, 2, 2)").run();
    expect(await queueNames()).toEqual(['Stellario', 'Corpo', 'Corone', 'Nuovo']);
    expect((await request(app).get('/api/parts/queue')).body.parts[3].queue_rank).toBeNull();
  });

  test('400 for a missing, empty, non-integer or duplicated list; 404 for an unknown part', async () => {
    for (const body of [{}, { part_ids: [] }, { part_ids: ['1'] }, { part_ids: [1, 1] }]) {
      expect((await request(app).put('/api/parts/queue/order').send(body)).status).toBe(400);
    }
    const res = await request(app).put('/api/parts/queue/order').send({ part_ids: [1, 99] });
    expect(res.status).toBe(404);
    expect(res.body.error).toMatch(/99/);
    expect(db.prepare('SELECT COUNT(*) AS n FROM parts WHERE queue_rank IS NOT NULL').get().n).toBe(0);
  });

  test('without the column (older schema) the old order is used', () => {
    db.prepare('UPDATE parts SET queue_rank = CASE id WHEN 3 THEN 1 ELSE 9 END').run();
    expect(nextPart(false)).toBe(1);
  });
});
