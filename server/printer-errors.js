// Printer errors (fork feature, see docs/printer-errors.md): decodes the error codes a
// Bambu printer reports over MQTT into readable messages, and turns each NEW error into
// a server notification and a printer event, so a printer that stops on an error is
// noticed even when nobody is looking at its screen.
//
// Wire format, from Bambu Studio (src/slic3r/GUI/DeviceCore/DevHMS.cpp, DeviceManager.cpp):
//   print.hms         = [{ attr, code }]  HMS code = attr as 8 hex digits + code as 8 hex
//                       digits; code >> 16 is the level (1 fatal, 2 serious, 3 common, 4 info).
//                       Shown on the printer as HMS_AAAA_AAAA_CCCC_CCCC.
//   print.print_error = int, 0 when none; looked up as 8 hex digits.
// Messages come from Bambu Studio's bundled HMS database (server/bambu-hms/*.json).

const path = require('path');

const LANG = (process.env.UI_LANG || 'it').toLowerCase() === 'en' ? 'en' : 'it';
const LEVELS = { 1: 'fatal', 2: 'serious', 3: 'common', 4: 'info' };
const HMS_HOST = 'e.bambulab.com'; // Bambu Studio AppConfig::get_hms_host() in release builds

const dbs = {};
function db(lang) {
  if (!dbs[lang]) {
    try { dbs[lang] = require(path.join(__dirname, 'bambu-hms', `${lang}.json`)); }
    catch (_) { dbs[lang] = { hms: {}, error: {} }; }
  }
  return dbs[lang];
}

function hex(n, width) {
  return (Number(n) >>> 0).toString(16).toUpperCase().padStart(width, '0');
}

function lookup(table, key) {
  const local = db(LANG)[table][key];
  const en = db('en')[table][key];
  return { message: local || en || null, message_en: en || null };
}

// raw: { hms: [{ attr, code }], printError } from the Bambu driver, or null.
// Returns [{ kind, key, code, level, message, message_en, url }], most severe first.
function decodeBambu(raw, serial = '') {
  if (!raw) return [];
  const out = [];
  for (const h of Array.isArray(raw.hms) ? raw.hms : []) {
    const attr = Number(h?.attr), code = Number(h?.code);
    if (!Number.isFinite(attr) || !Number.isFinite(code)) continue;
    const key = hex(attr, 8) + hex(code, 8);
    out.push({
      kind: 'hms', key,
      code: 'HMS_' + key.match(/.{4}/g).join('_'),
      level: LEVELS[code >>> 16] || 'unknown',
      ...lookup('hms', key),
      url: `https://${HMS_HOST}/index.php?e=${key}${serial ? `&d=${encodeURIComponent(serial)}` : ''}&s=device_hms&lang=${LANG}`,
    });
  }
  const pe = Number(raw.printError);
  if (Number.isFinite(pe) && pe !== 0) {
    const key = hex(pe, 8);
    // Same key often appears in the HMS list too; keep it once, as the print error.
    out.push({
      kind: 'print_error', key,
      code: `${key.slice(0, 4)}_${key.slice(4)}`,
      level: 'serious',
      ...lookup('error', key),
      url: null,
    });
  }
  const rank = { fatal: 0, serious: 1, common: 2, info: 3, unknown: 4 };
  return out.sort((a, b) => rank[a.level] - rank[b.level]);
}

// Errors for one printer row, using the driver's raw reading when it has one.
function errorsFor(printer, driver) {
  if (!driver || typeof driver.getRawErrors !== 'function') return [];
  return decodeBambu(driver.getRawErrors(printer), printer.serial_number || '');
}

// Notifies once per new error per printer. Errors that go away are forgotten, so a
// recurrence notifies again. In memory: after a server restart, errors still present
// are notified once more, which is the safe direction.
function createWatcher({ notify, logEvent }) {
  const seen = new Map(); // printer.id -> Set of keys
  return function check(printer, errors) {
    const before = seen.get(printer.id) || new Set();
    const now = new Set();
    for (const e of errors) {
      if (e.level === 'info') continue; // informational messages are shown, not notified
      now.add(e.kind + ':' + e.key);
      if (!before.has(e.kind + ':' + e.key)) {
        const text = `${printer.name}: printer error ${e.code}: ${e.message || e.message_en || 'unknown code'}`;
        try { notify(text); } catch (_) {}
        try { logEvent(printer.id, 'printer_error', `${e.code}: ${e.message || e.message_en || 'unknown code'}`); } catch (_) {}
      }
    }
    seen.set(printer.id, now);
  };
}

module.exports = { decodeBambu, errorsFor, createWatcher, LEVELS };
