const express = require('express');
const printerErrors = require('../printer-errors');

// GET /api/printers/:id/errors: decoded errors the printer is reporting now
// (fork feature, see docs/printer-errors.md). Mounted with mergeParams.
module.exports = (db, getDriver = require('../drivers').getDriver) => {
  const router = express.Router({ mergeParams: true });
  router.get('/', (req, res) => {
    const printer = db.prepare('SELECT * FROM printers WHERE id = ?').get(req.params.id);
    if (!printer) return res.status(404).json({ error: 'Printer not found' });
    let driver = null;
    try { driver = getDriver(printer.type); } catch (_) {}
    const supported = !!driver && typeof driver.getRawErrors === 'function';
    res.json({ supported, errors: supported ? printerErrors.errorsFor(printer, driver) : [] });
  });
  return router;
};
