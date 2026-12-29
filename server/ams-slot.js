// Fork (docs/material-check.md): which spool a Bambu job is fed from.
//
// G-codes are uploaded with the material they were sliced for, not an AMS slot. At
// dispatch the farm picks the slot on that printer holding that material:
//   - printer set to no AMS: the external spool (-1), always;
//   - otherwise, from the printer's live report (printers.live_filaments): the tray the
//     printer is feeding from now if it holds the material (no spool change), else the
//     lowest AMS slot holding it, else the external spool if that holds it;
//   - no required material, or no live report: the slot stored on the G-code (files
//     uploaded before this change), or the external spool.
// Returns null when the printer reports and nothing holds the material: the candidate
// query does not offer such a printer, so this only guards a report that changed
// between the query and the upload; the caller then does not send the job.
function chooseAmsSlot({ hasAms, liveFilaments, requiredMaterial, activeSlot = null, gcodeSlot = null }) {
  if (hasAms === 0) return -1;
  const legacy = gcodeSlot ?? -1;
  if (!requiredMaterial || !liveFilaments) return legacy;
  let map;
  try { map = JSON.parse(liveFilaments); } catch (_) { return legacy; }
  if (!map || typeof map !== 'object') return legacy;

  const want = String(requiredMaterial).toUpperCase();
  const holds = slot => String(map[String(slot)] || '').toUpperCase() === want;
  const amsSlots = Object.keys(map).map(Number).filter(s => Number.isInteger(s) && s >= 0 && holds(s)).sort((a, b) => a - b);

  if (activeSlot != null && activeSlot >= 0 && amsSlots.includes(activeSlot)) return activeSlot;
  if (amsSlots.length > 0) return amsSlots[0];
  if (holds(-1)) return -1;
  return null;
}

module.exports = { chooseAmsSlot };
