// Fork (docs/material-check.md): a file is only dispatched to a printer feeding the
// material it was sliced for.

const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');
const { candidateSql, SCHEDULER_COLUMNS, materialBinds, materialMatches, effectiveMaterial } = require('../candidate-query');
const { backfillDetectedMaterials } = require('../material-backfill');
const { buildZip } = require('./helpers/build-zip');

function makeDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE projects (id INTEGER PRIMARY KEY, status TEXT DEFAULT 'active', priority INTEGER DEFAULT 0,
      created_at INTEGER DEFAULT 0, required_material TEXT, required_color TEXT, allowed_groups TEXT);
    CREATE TABLE parts (id INTEGER PRIMARY KEY, project_id INTEGER, name TEXT, target_qty INTEGER,
      completed_qty INTEGER DEFAULT 0, status TEXT DEFAULT 'open', sort_order INTEGER DEFAULT 0, created_at INTEGER DEFAULT 0);
    CREATE TABLE gcodes (id INTEGER PRIMARY KEY, part_id INTEGER, printer_model TEXT, filename TEXT, filepath TEXT,
      parts_per_plate INTEGER DEFAULT 1, ams_slot INTEGER, allowed_groups TEXT, required_material TEXT,
      required_color TEXT, detected_material TEXT);
    INSERT INTO projects (id) VALUES (1);
    INSERT INTO parts (id, project_id, name, target_qty) VALUES (1, 1, 'Corone', 10);
    INSERT INTO gcodes (id, part_id, printer_model, filename, filepath, required_material)
      VALUES (1, 1, 'p1s', 'corone.gcode.3mf', 'corone.gcode.3mf', 'PLA');
  `);
  return db;
}

function candidateFor(db, printer) {
  return db.prepare(candidateSql(SCHEDULER_COLUMNS, 0))
    .get('p1s', null, ...materialBinds(printer), null);
}

describe('candidate query material match', () => {
  test('a PLA file is not dispatched to a Bambu feeding PETG from the external spool', () => {
    const db = makeDb();
    expect(candidateFor(db, { has_ams: 0, live_filaments: '{"-1":"PETG"}' })).toBeUndefined();
  });

  test('it is dispatched when the external spool reports PLA (case ignored)', () => {
    const db = makeDb();
    expect(candidateFor(db, { has_ams: 0, live_filaments: '{"-1":"pla"}' })).toMatchObject({ part_id: 1 });
  });

  test('the live report wins over a stale manual loaded_material', () => {
    const db = makeDb();
    expect(candidateFor(db, { has_ams: 0, live_filaments: '{"-1":"PETG"}', loaded_material: 'PLA' })).toBeUndefined();
  });

  test('with an AMS any slot holding the material matches (the slot is picked at dispatch)', () => {
    const db = makeDb();
    expect(candidateFor(db, { has_ams: 1, live_filaments: '{"0":"PETG","2":"PLA"}' })).toMatchObject({ part_id: 1, required_material: 'PLA' });
    expect(candidateFor(db, { has_ams: null, live_filaments: '{"0":"PETG","1":"PETG"}' })).toBeUndefined();
  });

  test('set to no AMS, a PLA tray in the AMS does not count', () => {
    const db = makeDb();
    expect(candidateFor(db, { has_ams: 0, live_filaments: '{"-1":"PETG","2":"PLA"}' })).toBeUndefined();
  });

  test('an empty slot matches no requirement', () => {
    const db = makeDb();
    expect(candidateFor(db, { has_ams: 0, live_filaments: '{}' })).toBeUndefined();
  });

  test('without a live report the manual loaded_material applies as before', () => {
    const db = makeDb();
    expect(candidateFor(db, { loaded_material: 'PLA' })).toMatchObject({ part_id: 1 });
    expect(candidateFor(db, { loaded_material: 'PETG' })).toBeUndefined();
    expect(candidateFor(db, {})).toBeUndefined();
  });

  test('a file with no required material goes anywhere', () => {
    const db = makeDb();
    db.exec('UPDATE gcodes SET required_material = NULL');
    expect(candidateFor(db, { has_ams: 0, live_filaments: '{"-1":"PETG"}' })).toMatchObject({ part_id: 1 });
  });

  test('the JS mirror agrees with the SQL', () => {
    expect(effectiveMaterial({ has_ams: 1, live_filaments: '{"-1":"PETG","2":"PLA"}' })).toBe('PLA, PETG');
    expect(effectiveMaterial({ has_ams: 0, live_filaments: '{"-1":"PETG","2":"PLA"}' })).toBe('PETG');
    expect(effectiveMaterial({ loaded_material: 'PLA' })).toBe('PLA');
    expect(materialMatches('PLA', { has_ams: 1, live_filaments: '{"0":"PETG","2":"PLA"}' })).toBe(true);
    expect(materialMatches('PLA', { has_ams: 0, live_filaments: '{"-1":"PETG","2":"PLA"}' })).toBe(false);
    expect(materialMatches(null, { has_ams: 0, live_filaments: '{}' })).toBe(true);
  });
});

describe('chooseAmsSlot', () => {
  const { chooseAmsSlot } = require('../ams-slot');
  const live = '{"-1":"PLA","0":"PETG","1":"PLA","3":"PLA"}';
  test('no AMS: external spool', () => {
    expect(chooseAmsSlot({ hasAms: 0, liveFilaments: live, requiredMaterial: 'PETG' })).toBe(-1);
  });
  test('the tray in use wins when it holds the material', () => {
    expect(chooseAmsSlot({ hasAms: null, liveFilaments: live, requiredMaterial: 'pla', activeSlot: 3 })).toBe(3);
  });
  test('otherwise the lowest AMS slot holding it', () => {
    expect(chooseAmsSlot({ hasAms: 1, liveFilaments: live, requiredMaterial: 'PLA', activeSlot: 0 })).toBe(1);
  });
  test('external spool when only it holds the material', () => {
    expect(chooseAmsSlot({ hasAms: 1, liveFilaments: '{"-1":"ASA","0":"PLA"}', requiredMaterial: 'ASA' })).toBe(-1);
  });
  test('null when nothing holds it', () => {
    expect(chooseAmsSlot({ hasAms: 1, liveFilaments: '{"0":"PLA"}', requiredMaterial: 'PETG' })).toBeNull();
  });
  test('older files without a material keep their stored slot', () => {
    expect(chooseAmsSlot({ hasAms: 1, liveFilaments: live, requiredMaterial: null, gcodeSlot: 2 })).toBe(2);
    expect(chooseAmsSlot({ hasAms: 1, liveFilaments: null, requiredMaterial: 'PLA', gcodeSlot: null })).toBe(-1);
  });
});

describe('backfillDetectedMaterials', () => {
  const sliceInfo = (type) => `<config><plate><metadata key="index" value="1"/><filament id="1" type="${type}"/></plate></config>`;
  let dir;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pfm-mat-')); });

  test('sets the detected material as requirement once, and leaves operator choices alone', () => {
    const db = makeDb();
    db.exec(`UPDATE gcodes SET required_material = NULL;
      INSERT INTO gcodes (id, part_id, printer_model, filename, filepath, required_material)
        VALUES (2, 1, 'p1s', 'b.gcode.3mf', 'b.gcode.3mf', 'PETG');`);
    fs.writeFileSync(path.join(dir, 'corone.gcode.3mf'), buildZip({ 'Metadata/slice_info.config': sliceInfo('PLA') }));
    fs.writeFileSync(path.join(dir, 'b.gcode.3mf'), buildZip({ 'Metadata/slice_info.config': sliceInfo('PLA') }));

    expect(backfillDetectedMaterials(db, dir)).toEqual({ scanned: 2, applied: 1 });
    const rows = db.prepare('SELECT id, required_material, detected_material FROM gcodes ORDER BY id').all();
    expect(rows).toEqual([
      { id: 1, required_material: 'PLA', detected_material: 'PLA' },
      { id: 2, required_material: 'PETG', detected_material: 'PLA' },
    ]);

    // Operator clears the requirement: a later start does not put it back.
    db.exec('UPDATE gcodes SET required_material = NULL WHERE id = 1');
    expect(backfillDetectedMaterials(db, dir)).toEqual({ scanned: 0, applied: 0 });
    expect(db.prepare('SELECT required_material FROM gcodes WHERE id = 1').get().required_material).toBeNull();
  });

  test('a missing file is retried on the next start', () => {
    const db = makeDb();
    expect(backfillDetectedMaterials(db, dir)).toEqual({ scanned: 1, applied: 0 });
    expect(db.prepare('SELECT detected_material FROM gcodes WHERE id = 1').get().detected_material).toBeNull();
  });
});
