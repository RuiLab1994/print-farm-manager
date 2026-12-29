// Estimated finish time of each active project (fork feature, see docs/web-app.md,
// "Project finish estimate"). Derived from the Schedule projection (server/projection.js),
// so it uses the same priority rules, print-time estimates, changeover and staffed hours:
// a project finishes when its last projected plate ends. Read-only.

const { projectSchedule, MAX_HORIZON_HOURS } = require('./projection');

// Returns Map(project_id -> { status, at, approximate, remaining_qty })
//   status 'scheduled'     at = end of the last plate (ms), approximate when any plate
//                          uses the 2 h default because no print time is known
//          'beyond_horizon' more work than fits in the projection window (7 days)
//          'no_printer'     some open part has no eligible printer: no date possible
//          'done'           nothing left to print
function projectEtas(db, projectIds) {
  const sched = projectSchedule(db, { horizonHours: MAX_HORIZON_HOURS });
  const out = new Map();
  for (const id of projectIds) {
    const blocks = sched.blocks.filter(b => b.project_id === id);
    const missing = sched.unscheduled.filter(u => u.project_id === id);
    if (missing.some(u => u.reason === 'no_eligible_printer')) {
      out.set(id, { status: 'no_printer', at: null, approximate: false,
        remaining_qty: missing.reduce((n, u) => n + u.remaining_qty, 0) });
    } else if (missing.length) {
      out.set(id, { status: 'beyond_horizon', at: null, approximate: false,
        remaining_qty: missing.reduce((n, u) => n + u.remaining_qty, 0) });
    } else if (blocks.length === 0) {
      out.set(id, { status: 'done', at: null, approximate: false, remaining_qty: 0 });
    } else {
      out.set(id, {
        status: 'scheduled',
        at: Math.max(...blocks.map(b => b.end)),
        approximate: blocks.some(b => b.time_unknown),
        remaining_qty: 0,
      });
    }
  }
  return out;
}

module.exports = { projectEtas };
