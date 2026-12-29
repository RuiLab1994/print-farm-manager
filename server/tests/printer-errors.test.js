// Tests for server/printer-errors.js and GET /api/printers/:id/errors (fork,
// docs/printer-errors.md). Codes and messages come from the bundled Bambu database.

const request  = require('supertest');
const express  = require('express');
const Database = require('better-sqlite3');
const pe = require('../printer-errors');

describe('decodeBambu', () => {
  test('builds the HMS code, level and Italian message from attr/code', () => {
    const [e] = pe.decodeBambu({ hms: [{ attr: 0x03000D00, code: 0x00020003 }], printError: 0 }, 'SN123');
    expect(e).toMatchObject({
      kind: 'hms', key: '03000D0000020003', code: 'HMS_0300_0D00_0002_0003', level: 'serious',
    });
    expect(e.message).toMatch(/piatto/i);
    expect(e.message_en).toMatch(/build plate/i);
    expect(e.url).toBe('https://e.bambulab.com/index.php?e=03000D0000020003&d=SN123&s=device_hms&lang=it');
  });

  test('decodes print_error as 8 hex digits', () => {
    const [e] = pe.decodeBambu({ hms: [], printError: 0x0300400C });
    expect(e).toMatchObject({ kind: 'print_error', key: '0300400C', code: '0300_400C' });
    expect(e.message_en).toBe('The task was canceled.');
  });

  test('no errors: empty list; unknown code: null message', () => {
    expect(pe.decodeBambu({ hms: [], printError: 0 })).toEqual([]);
    expect(pe.decodeBambu(null)).toEqual([]);
    const [e] = pe.decodeBambu({ hms: [{ attr: 0x7F7F7F7F, code: 0x00017F7F }] });
    expect(e).toMatchObject({ level: 'fatal', message: null, message_en: null });
  });

  test('sorts the most severe first', () => {
    const list = pe.decodeBambu({ hms: [{ attr: 0x03000D00, code: 0x00040003 }, { attr: 0x03000100, code: 0x00010003 }] });
    expect(list.map(e => e.level)).toEqual(['fatal', 'info']);
  });
});

describe('createWatcher', () => {
  const printer = { id: 1, name: 'Bambu-N3' };
  const err = { kind: 'hms', key: '03000D0000020003', code: 'HMS_0300_0D00_0002_0003', level: 'serious', message: 'Il piatto...' };

  test('notifies and logs a new error once, again after it clears and returns', () => {
    const notify = jest.fn(), logEvent = jest.fn();
    const check = pe.createWatcher({ notify, logEvent });
    check(printer, [err]);
    check(printer, [err]);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith('Bambu-N3: printer error HMS_0300_0D00_0002_0003: Il piatto...');
    expect(logEvent).toHaveBeenCalledWith(1, 'printer_error', 'HMS_0300_0D00_0002_0003: Il piatto...');
    check(printer, []);
    check(printer, [err]);
    expect(notify).toHaveBeenCalledTimes(2);
  });

  test('informational messages are not notified', () => {
    const notify = jest.fn();
    pe.createWatcher({ notify, logEvent: jest.fn() })(printer, [{ ...err, level: 'info' }]);
    expect(notify).not.toHaveBeenCalled();
  });
});

describe('GET /api/printers/:id/errors', () => {
  let app, raw;
  beforeEach(() => {
    const db = new Database(':memory:');
    db.exec("CREATE TABLE printers (id INTEGER PRIMARY KEY, name TEXT, type TEXT, serial_number TEXT)");
    db.prepare("INSERT INTO printers VALUES (1, 'N3', 'bambu', 'SN1'), (2, 'MK4', 'prusa', '')").run();
    raw = { hms: [{ attr: 0x03000D00, code: 0x00020003 }], printError: 0 };
    const drivers = { bambu: { getRawErrors: () => raw }, prusa: {} };
    app = express();
    app.use('/api/printers/:id/errors', require('../routes/printer-errors')(db, t => drivers[t]));
  });

  test('returns decoded errors for a supported printer', async () => {
    const res = await request(app).get('/api/printers/1/errors');
    expect(res.status).toBe(200);
    expect(res.body.supported).toBe(true);
    expect(res.body.errors[0].code).toBe('HMS_0300_0D00_0002_0003');
  });

  test('supported false for a driver without error reading', async () => {
    const res = await request(app).get('/api/printers/2/errors');
    expect(res.body).toEqual({ supported: false, errors: [] });
  });

  test('404 for an unknown printer', async () => {
    expect((await request(app).get('/api/printers/9/errors')).status).toBe(404);
  });
});
