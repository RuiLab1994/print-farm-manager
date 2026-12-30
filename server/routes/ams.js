const express = require('express');
const BAMBU_FILAMENTS = require('../bambu-filaments');

// Live AMS contents of one Bambu printer, and per-slot material/colour settings
// (fork feature, see docs/ams.md). Mounted at /api/printers/:id/ams with mergeParams.
// `driver` is injectable for tests; it defaults to the Bambu driver module.
// `events` is the printer event log (server/events.js), loaded lazily so tests can pass a fake.
module.exports = (db, driver = require('../drivers/bambu'), events = null, anycubicDriver = null) => {
  const router = express.Router({ mergeParams: true });
  // Fork: Anycubic shows its ACE and external spool too. Its spool settings cannot be
  // sent to the printer (no documented command), so only the external spool can be set,
  // and it is stored on the printer row as the manual material (see drivers/anycubic.js).
  const SPOOL_TYPES = new Set(['bambu', 'anycubic']);
  const driverFor = p => (p.type === 'anycubic' ? (anycubicDriver || require('../drivers/anycubic')) : driver);

  const { amsForDisplay } = require('../ams-display');
  const loadPrinter = id => db.prepare('SELECT * FROM printers WHERE id = ?').get(id);

  // GET /api/printers/:id/ams
  router.get('/', (req, res) => {
    const printer = loadPrinter(req.params.id);
    if (!printer) return res.status(404).json({ error: 'Printer not found' });
    if (!SPOOL_TYPES.has(printer.type)) return res.status(400).json({ error: 'AMS is only available for Bambu and Anycubic printers' });
    // Fork: a printer without AMS still shows its external spool (docs/ams.md).
    const ams = amsForDisplay(driverFor(printer).getAmsDetails(printer), printer.has_ams);
    res.json({
      has_ams: printer.has_ams ?? null,
      editable: printer.type === 'bambu' ? 'all' : 'external',
      connected: ams !== null,
      ams,
      filament_options: BAMBU_FILAMENTS,
    });
  });

  // PUT /api/printers/:id/ams/slots/:slot  { filament_id, color }
  // Sends the setting to the printer; the new values show up once the printer reports.
  router.put('/slots/:slot', (req, res) => {
    const printer = loadPrinter(req.params.id);
    if (!printer) return res.status(404).json({ error: 'Printer not found' });
    if (!SPOOL_TYPES.has(printer.type)) return res.status(400).json({ error: 'AMS is only available for Bambu and Anycubic printers' });
    // Fork: slot -1 is the external spool, which every printer has (docs/ams.md).
    const slot = Number(req.params.slot);
    if (!Number.isInteger(slot) || slot < -1 || slot > 15) {
      return res.status(400).json({ error: 'slot must be -1 (external spool) or an AMS slot from 0 to 15' });
    }
    if (slot >= 0 && printer.has_ams === 0) return res.status(409).json({ error: 'AMS is turned off for this printer' });
    const { filament_id, color } = req.body || {};
    const missing = [!filament_id && 'filament_id', !color && 'color'].filter(Boolean);
    if (missing.length) return res.status(400).json({ error: `${missing.join(', ')} required` });
    const preset = BAMBU_FILAMENTS.find(f => f.id === filament_id);
    if (!preset) return res.status(400).json({ error: `Unknown filament "${filament_id}"` });
    if (!/^#?[0-9a-fA-F]{6}$/.test(color)) return res.status(400).json({ error: 'color must be #RRGGBB' });
    const hex = '#' + color.replace('#', '').toUpperCase();

    if (printer.type === 'anycubic') {
      if (slot !== -1) return res.status(400).json({ error: 'On Anycubic printers only the external spool can be set from the farm' });
      db.prepare('UPDATE printers SET loaded_material = ?, loaded_color = ? WHERE id = ?').run(preset.type, hex, printer.id);
      (events || require('../events')).insert(printer.id, 'info_changed', `External spool (manual): ${preset.name} ${hex}`);
      return res.status(202).json({ sent: false, stored: true, slot, filament_id: preset.id, type: preset.type, color: hex });
    }

    // Changing the tray the printer is feeding from in the middle of a print is refused:
    // that is a decision for the operator at the printer, not for a remote click.
    const ams = driver.getAmsDetails(printer);
    const printing = printer.status === 'PRINTING' || printer.status === 'PAUSED';
    const trays = ams?.units.flatMap(u => u.trays) || [];
    // The external spool is in use when the printer has no AMS, or no AMS tray is feeding.
    const inUse = slot === -1
      ? printer.has_ams === 0 || !trays.some(t => t.active)
      : !!trays.find(t => t.slot === slot)?.active;
    if (inUse && printing) {
      return res.status(409).json({ error: 'This slot is in use by the current print' });
    }

    try {
      driver.setAmsFilament(printer, {
        slot, trayInfoIdx: preset.id, trayType: preset.type, color: hex,
        tempMin: preset.tempMin, tempMax: preset.tempMax,
      });
    } catch (err) {
      if (err.code === 'NOT_CONNECTED') return res.status(503).json({ error: 'Printer is not connected' });
      throw err;
    }
    const label = slot === -1 ? 'External spool' : `AMS ${'ABCD'[Math.floor(slot / 4)] || Math.floor(slot / 4) + 1}${(slot % 4) + 1}`;
    (events || require('../events')).insert(printer.id, 'info_changed', `${label}: ${preset.name} ${hex}`);
    res.status(202).json({ sent: true, slot, filament_id: preset.id, type: preset.type, color: hex });
  });

  return router;
};
