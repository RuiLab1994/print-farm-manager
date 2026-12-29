// The dispatch candidate predicate, in exactly one place.
//
// Two callers need to answer "what would this printer print next?": the scheduler, which
// actually dispatches (server/scheduler.js, _reserveJob), and the forward-looking schedule,
// which projects the queue without touching anything (server/projection.js). Two copies of
// this WHERE clause would drift the first time a targeting rule changed, and a schedule
// that quietly disagrees with dispatch is worse than no schedule: the operator plans a
// shift around a projection the farm will not follow.
//
// What is shared is the predicate and the ordering, because those are the eligibility
// contract: open part, active project, matching printer model, group/material/color
// targeting where a per-gcode value overrides the project default, ordered by project
// priority, then project age, then part sort_order, then part age.
//
// What is NOT shared is the SELECT list. Each caller names the columns it needs (the
// projection wants the time estimates and display names the scheduler has no use for).
// Keeping the lists separate means adding a column for one caller cannot widen the other's
// query, which is what keeps this refactor behaviour-neutral for dispatch.
//
// GET /api/parts/:id/dispatch-status in routes/parts.js mirrors these same rules in JS to
// explain them one part at a time, and GET /api/parts/queue reuses that mirror plus this
// ORDER BY to list the whole queue; if the rules here change, both change with them.

// Bind order for every query built here: printer model, printer group, then the four
// values from materialBinds(printer), then loaded color, then one parameter per excluded
// part id.
//
// Fork (docs/material-check.md): the material a job will actually be fed from. A Bambu
// printer reports what is in each slot (printers.live_filaments, kept by the poller), and
// the slot a job uses is fixed: the external spool (-1) when the printer is set to no AMS,
// otherwise the G-code's ams_slot, or the external spool when that is empty (the same rule
// as _dispatchToPrinter). When the printer reports, its report is the truth and the
// manual loaded_material is ignored; an empty or unknown slot matches no requirement.
// Without a report, the manual loaded_material is used as before. Comparison ignores case.
function materialBinds(printer) {
  const live = printer.live_filaments || null;
  const hasAms = printer.has_ams === 0 ? 0 : 1;
  return [live, live, hasAms, printer.loaded_material ?? null];
}

// JS twin of the material expression below, for GET /api/parts/:id/dispatch-status.
function effectiveMaterial(printer, gcodeAmsSlot) {
  if (printer.live_filaments) {
    let map = null;
    try { map = JSON.parse(printer.live_filaments); } catch (_) { map = null; }
    if (!map) return null;
    const slot = printer.has_ams === 0 ? -1 : (gcodeAmsSlot ?? -1);
    return map[String(slot)] ?? null;
  }
  return printer.loaded_material ?? null;
}

function materialMatches(required, printer, gcodeAmsSlot) {
  if (!required) return true;
  const have = effectiveMaterial(printer, gcodeAmsSlot);
  return have != null && String(have).toUpperCase() === String(required).toUpperCase();
}

// Which printer columns to SELECT for materialBinds; installs and test schemas without
// the fork columns fall back to the manual material only.
function printerMaterialColumns(db) {
  let names = [];
  try { names = db.prepare("SELECT name FROM pragma_table_info('printers')").all().map(r => r.name); } catch (_) {}
  return ['has_ams', 'live_filaments'].filter(c => names.includes(c));
}
function candidateSql(selectColumns, excludeCount = 0) {
  const excludeClause = excludeCount > 0
    ? `AND parts.id NOT IN (${Array.from({ length: excludeCount }, () => '?').join(',')})`
    : '';

  return `
        SELECT
${selectColumns}
        FROM parts
        JOIN gcodes   ON gcodes.part_id    = parts.id
        JOIN projects ON projects.id       = parts.project_id
        WHERE parts.status    = 'open'
          AND projects.status = 'active'
          AND gcodes.printer_model = ?
          AND (COALESCE(gcodes.allowed_groups, projects.allowed_groups) IS NULL OR EXISTS (
            SELECT 1 FROM json_each(COALESCE(gcodes.allowed_groups, projects.allowed_groups)) WHERE value = ?
          ))
          AND (COALESCE(gcodes.required_material, projects.required_material) IS NULL
               OR UPPER(COALESCE(gcodes.required_material, projects.required_material)) = UPPER(
                    CASE WHEN ? IS NOT NULL
                      THEN json_extract(?, '$."' || (CASE WHEN ? = 0 THEN -1 ELSE COALESCE(gcodes.ams_slot, -1) END) || '"')
                      ELSE ? END))
          AND (COALESCE(gcodes.required_color, projects.required_color) IS NULL OR COALESCE(gcodes.required_color, projects.required_color) = ?)
          ${excludeClause}
        ORDER BY projects.priority ASC, projects.created_at ASC, parts.sort_order ASC, parts.created_at ASC
        LIMIT 1
      `;
}

// Exactly the columns _reserveJob reads. Unchanged from when this query lived inline in
// scheduler.js: dispatch must not start seeing new columns as a side effect of the
// schedule needing them.
const SCHEDULER_COLUMNS = `          parts.id          AS part_id,
          parts.target_qty,
          parts.completed_qty,
          parts.project_id,
          gcodes.id         AS gcode_id,
          gcodes.filename,
          gcodes.filepath,
          gcodes.parts_per_plate,
          gcodes.ams_slot`;

// The projection additionally needs the two time estimates (to size a block) and the
// display names (to label one).
const PROJECTION_COLUMNS = `          parts.id          AS part_id,
          parts.name        AS part_name,
          parts.target_qty,
          parts.completed_qty,
          parts.print_time_seconds,
          parts.project_id,
          projects.name     AS project_name,
          gcodes.id         AS gcode_id,
          gcodes.filename,
          gcodes.parts_per_plate,
          gcodes.est_print_secs`;

module.exports = {
  candidateSql, SCHEDULER_COLUMNS, PROJECTION_COLUMNS,
  materialBinds, effectiveMaterial, materialMatches, printerMaterialColumns,
};
