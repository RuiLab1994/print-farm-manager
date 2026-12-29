// Fork (docs/material-check.md): the poller mirrors a Bambu printer's per-slot filament
// report into printers.live_filaments.

const Database = require('better-sqlite3');
jest.mock('../drivers', () => ({ getDriver: jest.fn() }));
jest.mock('../events', () => ({ insert: jest.fn() }));
const Poller = require('../poller');

function setup() {
  const db = new Database(':memory:');
  db.exec(`CREATE TABLE printers (id INTEGER PRIMARY KEY, name TEXT, live_filaments TEXT);
           INSERT INTO printers (id, name) VALUES (1, 'N1');`);
  return { db, poller: new Poller(db) };
}

const read = (db) => db.prepare('SELECT live_filaments FROM printers WHERE id = 1').get().live_filaments;

test('writes external spool and loaded AMS trays, upper-cased, skipping empty ones', () => {
  const { db, poller } = setup();
  const driver = { getAmsDetails: () => ({
    units: [{ id: 0, trays: [
      { slot: 0, loaded: true, type: 'PLA' },
      { slot: 1, loaded: false, type: null },
      { slot: 2, loaded: true, type: 'petg' },
    ] }],
    external: { slot: -1, loaded: true, type: 'PETG' },
  }) };
  poller._syncLiveFilaments({ id: 1, live_filaments: null }, driver);
  expect(JSON.parse(read(db))).toEqual({ '-1': 'PETG', '0': 'PLA', '2': 'PETG' });
});

test('clears to NULL when the printer is not reporting', () => {
  const { db, poller } = setup();
  db.exec(`UPDATE printers SET live_filaments = '{"-1":"PLA"}'`);
  poller._syncLiveFilaments({ id: 1, live_filaments: '{"-1":"PLA"}' }, { getAmsDetails: () => null });
  expect(read(db)).toBeNull();
});

test('drivers without a filament report are left alone', () => {
  const { db, poller } = setup();
  db.exec(`UPDATE printers SET live_filaments = 'x'`);
  poller._syncLiveFilaments({ id: 1, live_filaments: 'x' }, {});
  expect(read(db)).toBe('x');
});

test('reports a real spool change, but not a connect or disconnect', () => {
  const { poller } = setup();
  const drv = (type) => ({ getAmsDetails: () => ({ units: [], external: { slot: -1, loaded: true, type } }) });
  const p = { id: 1, live_filaments: null };
  expect(poller._syncLiveFilaments(p, drv('PETG'))).toBe(false); // connect
  expect(poller._syncLiveFilaments(p, drv('PETG'))).toBe(false); // unchanged
  expect(poller._syncLiveFilaments(p, drv('PLA'))).toBe(true);   // spool swapped
  expect(poller._syncLiveFilaments(p, { getAmsDetails: () => null })).toBe(false); // disconnect
});
