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
// Fork (docs/material-check.md): does the printer hold the material the file needs? A
// Bambu printer reports what is in each slot (printers.live_filaments, kept by the
// poller). Set to no AMS, only its external spool (-1) counts; otherwise any slot does,
// because the slot is picked at dispatch by material (server/ams-slot.js), not stored on
// the G-code. When the printer reports, its report is the truth and the manual
// loaded_material is ignored; nothing holding the material matches no requirement.
// Without a report, the manual loaded_material is used as before. Comparison ignores case.
function materialBinds(printer) {
  const live = printer.live_filaments || null;
  const hasAms = printer.has_ams === 0 ? 0 : 1;
  return [live, live, hasAms, printer.loaded_material ?? null];
}

// JS twin of the material expression below, for GET /api/parts/:id/dispatch-status.
// The materials a printer can feed a job from (upper-cased live report, or the manual
// value as typed).
function availableMaterials(printer) {
  if (printer.live_filaments) {
    let map = null;
    try { map = JSON.parse(printer.live_filaments); } catch (_) { map = null; }
    if (!map) return [];
    if (printer.has_ams === 0) return map['-1'] ? [map['-1']] : [];
    return [...new Set(Object.values(map).filter(Boolean))];
  }
  return printer.loaded_material ? [printer.loaded_material] : [];
}

// Display text for the dispatch-status printer list.
function effectiveMaterial(printer) {
  const list = availableMaterials(printer);
  return list.length ? list.join(', ') : null;
}

function materialMatches(required, printer) {
  if (!required) return true;
  const want = String(required).toUpperCase();
  return availableMaterials(printer).some(m => String(m).toUpperCase() === want);
}

// Which printer columns to SELECT for materialBinds; installs and test schemas without
// the fork columns fall back to the manual material only.
function printerMaterialColumns(db) {
  let names = [];
  try { names = db.prepare("SELECT name FROM pragma_table_info('printers')").all().map(r => r.name); } catch (_) {}
  return ['has_ams', 'live_filaments'].filter(c => names.includes(c));
}
// Fork (docs/web-app.md, Print Queue): the operator sets the print order by dragging parts
// in the Print Queue, stored as parts.queue_rank. Only that order counts: ranked parts come
// first, by rank; parts not ranked yet (new parts) come after them, in the old order
// (project priority, then part order) until the operator places them. Installs and test
// schemas without the column keep the old order.
const BASE_ORDER = 'projects.priority ASC, projects.created_at ASC, parts.sort_order ASC, parts.created_at ASC';

function hasQueueRank(db) {
  try {
    return db.prepare("SELECT name FROM pragma_table_info('parts')").all().some(r => r.name === 'queue_rank');
  } catch (_) { return false; }
}

function queueOrderSql(ranked) {
  return ranked ? `parts.queue_rank IS NULL, parts.queue_rank ASC, ${BASE_ORDER}` : BASE_ORDER;
}

function candidateSql(selectColumns, excludeCount = 0, { ranked = false } = {}) {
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
               OR CASE WHEN ? IS NOT NULL
                    THEN EXISTS (SELECT 1 FROM json_each(?) AS slot
                                 WHERE (? <> 0 OR slot.key = '-1')
                                   AND UPPER(slot.value) = UPPER(COALESCE(gcodes.required_material, projects.required_material)))
                    ELSE UPPER(?) = UPPER(COALESCE(gcodes.required_material, projects.required_material)) END)
          AND (COALESCE(gcodes.required_color, projects.required_color) IS NULL OR COALESCE(gcodes.required_color, projects.required_color) = ?)
          ${excludeClause}
        ORDER BY ${queueOrderSql(ranked)}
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
          gcodes.ams_slot,
          COALESCE(gcodes.required_material, projects.required_material) AS required_material`;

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
  hasQueueRank, queueOrderSql,
};
