// Fork: scheduler._handlePrinterStopped hands the cancelled plate to other free
// printers right away (sweepIdlePrinters), and changes no part counts.

const Database = require('better-sqlite3');
const JobScheduler = require('../scheduler');

jest.mock('../drivers', () => ({ getDriver: jest.fn(() => ({})) }));
jest.mock('../events', () => ({ insert: jest.fn() }));

function makeDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE printers (id INTEGER PRIMARY KEY, name TEXT, status TEXT, is_held INTEGER DEFAULT 0, is_active INTEGER DEFAULT 1);
    CREATE TABLE parts (id INTEGER PRIMARY KEY, completed_qty INTEGER DEFAULT 0, target_qty INTEGER);
    CREATE TABLE jobs (id INTEGER PRIMARY KEY, part_id INTEGER, printer_id INTEGER, status TEXT, finished_at INTEGER);
    INSERT INTO printers (id, name, status, is_held) VALUES (1, 'N1', 'STOPPED', 1);
    INSERT INTO parts (id, completed_qty, target_qty) VALUES (3, 4, 10);
    INSERT INTO jobs (id, part_id, printer_id, status) VALUES (16, 3, 1, 'printing');
  `);
  return db;
}

function makeScheduler(db) {
  const s = new JobScheduler(db, { on: () => {} });
  s.sweepIdlePrinters = jest.fn();
  return s;
}

describe('_handlePrinterStopped', () => {
  test('cancels the job and sweeps free printers so the plate is reprinted elsewhere', () => {
    const db = makeDb();
    const s = makeScheduler(db);
    s._handlePrinterStopped({ id: 1, name: 'N1' });
    expect(db.prepare('SELECT status FROM jobs WHERE id = 16').get().status).toBe('cancelled');
    expect(s.sweepIdlePrinters).toHaveBeenCalledTimes(1);
  });

  test('does not touch part counts', () => {
    const db = makeDb();
    const s = makeScheduler(db);
    s._handlePrinterStopped({ id: 1, name: 'N1' });
    expect(db.prepare('SELECT completed_qty FROM parts WHERE id = 3').get().completed_qty).toBe(4);
  });

  test('no sweep when there was no farm job (free print or already resolved)', () => {
    const db = makeDb();
    db.exec("UPDATE jobs SET status = 'finished'");
    const s = makeScheduler(db);
    s._handlePrinterStopped({ id: 1, name: 'N1' });
    expect(s.sweepIdlePrinters).not.toHaveBeenCalled();
  });
});
