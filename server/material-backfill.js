// Fork (docs/material-check.md): read the sliced-for material out of G-code files that
// were uploaded before the farm read it at upload time.
//
// Runs once per file: gcodes.detected_material is NULL only for rows never read, and is
// set to the material found or '' when none was found. A row with no required_material
// gets the detected one as its requirement; a requirement the operator set is left alone,
// and so is one the operator clears later (the row is not read again).

const fs = require('fs');
const path = require('path');
const { readSlicerMetadata } = require('./slicer-metadata');

const GCODE_DIR = path.join(__dirname, 'gcode');

function backfillDetectedMaterials(db, gcodeDir = GCODE_DIR) {
  let rows;
  try {
    rows = db.prepare(
      'SELECT id, filename, filepath, required_material FROM gcodes WHERE detected_material IS NULL'
    ).all();
  } catch (_) {
    return { scanned: 0, applied: 0 };
  }

  const setDetected = db.prepare('UPDATE gcodes SET detected_material = ? WHERE id = ?');
  const setRequired = db.prepare(
    'UPDATE gcodes SET required_material = ? WHERE id = ? AND required_material IS NULL'
  );
  let applied = 0;

  for (const row of rows) {
    const full = path.join(gcodeDir, String(row.filepath).split(/[\\/]/).pop());
    if (!fs.existsSync(full)) continue; // missing file: try again next start
    let material = null;
    try {
      material = readSlicerMetadata(full, row.filename).filament_type || null;
    } catch (_) {
      material = null;
    }
    db.transaction(() => {
      setDetected.run(material || '', row.id);
      if (material && !row.required_material) {
        setRequired.run(material, row.id);
        applied++;
        console.log(`[material] "${row.filename}" was sliced for ${material}: set as its required material`);
      }
    })();
  }
  return { scanned: rows.length, applied };
}

module.exports = { backfillDetectedMaterials };
