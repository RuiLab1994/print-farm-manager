// Tests for server/project-eta.js (fork): project finish estimate from the projection.
// The projection is mocked; this checks how its blocks and unscheduled parts map to an ETA.

jest.mock('../projection', () => ({ MAX_HORIZON_HOURS: 168, projectSchedule: jest.fn() }));
const { projectSchedule } = require('../projection');
const { projectEtas } = require('../project-eta');

test('maps blocks and unscheduled parts to a status per project', () => {
  projectSchedule.mockReturnValue({
    blocks: [
      { project_id: 1, end: 1000, time_unknown: false },
      { project_id: 1, end: 5000, time_unknown: true },
      { project_id: 2, end: 2000, time_unknown: false },
      { project_id: 4, end: 9000, time_unknown: false },
    ],
    unscheduled: [
      { project_id: 2, remaining_qty: 3, reason: 'beyond_horizon' },
      { project_id: 4, remaining_qty: 1, reason: 'no_eligible_printer' },
    ],
  });
  const etas = projectEtas({}, [1, 2, 3, 4]);
  expect(projectSchedule).toHaveBeenCalledWith({}, { horizonHours: 168 });
  expect(etas.get(1)).toEqual({ status: 'scheduled', at: 5000, approximate: true, remaining_qty: 0 });
  expect(etas.get(2)).toEqual({ status: 'beyond_horizon', at: null, approximate: false, remaining_qty: 3 });
  expect(etas.get(3)).toEqual({ status: 'done', at: null, approximate: false, remaining_qty: 0 });
  expect(etas.get(4)).toEqual({ status: 'no_printer', at: null, approximate: false, remaining_qty: 1 });
});
