# Material check (fork)

Stops the farm from sending a file to a printer that is feeding a different material.
Real trigger (2026-12-29): a "Corone da 40" file sliced for PLA was dispatched to Bambu
P1S printers loaded with PETG, because neither the file nor the printers said what
material they were. The prints failed.

The rule itself is unchanged from upstream: a G-code with a required material (its own
`required_material`, or the project default) only goes to a printer whose material
matches. What the fork adds is where those two values come from.

## The file side: material read from the sliced file

- On upload (`POST /api/gcodes/upload`), `server/slicer-metadata.js` reads the material
  the file was sliced for:
  - `.3mf` from Bambu Studio / Orca Slicer: the `<filament type="...">` entries of plate 1
    in `Metadata/slice_info.config` (`FILAMENT_TYPE_TAG = "type"` in Bambu Studio
    `src/libslic3r/Format/bbs_3mf.cpp`).
  - `.gcode`: the `; filament_type = PLA` line of the dumped slicer config.
  - Only one distinct type is used. A multi-material file reports none, because the farm
    feeds one spool per job.
- If the operator left "required material" empty, the detected one becomes the
  requirement. An explicit choice wins.
- The value read is stored in `gcodes.detected_material` (`''` when the file names none).
- Files uploaded before this existed are read once at server start
  (`server/material-backfill.js`, rows with `detected_material IS NULL`). A requirement the
  operator set is kept, and one the operator clears later is not put back (the row is not
  read again). A file missing on disk is retried at the next start.

## The printer side: material reported by the printer

- For Bambu printers the poller copies what the printer reports in each slot into
  `printers.live_filaments`, as JSON: `{"-1": "PETG", "0": "PLA", "2": "PETG"}`, where
  `-1` is the external spool and `0`..`15` are AMS trays (`ams_id * 4 + tray_id`). Source:
  `tray_type` of `print.ams.ams[].tray[]` and `print.vt_tray` (OpenBambuAPI `mqtt.md`),
  through the driver's `getAmsDetails`. Empty trays are left out. `NULL` while the printer
  is not reporting.
- No AMS slot is chosen at upload (the upload form asks only for the material, "From the
  file" by default). A printer set to "no AMS" matches only on its external spool; any
  other printer matches when any of its slots holds the material.
- At dispatch `server/ams-slot.js` (`chooseAmsSlot`) picks the spool: external for "no
  AMS"; otherwise the tray in use if it holds the material (no spool change), else the
  lowest AMS slot holding it, else the external spool if that holds it. Files without a
  material, or a printer without a live report, keep the slot stored on the G-code
  (uploads made before this change), else the external spool. If the spool was swapped
  between choosing the job and sending it and nothing holds the material any more, the
  job row is cancelled and nothing is sent.
- Colour is not used to choose between two slots with the same material.
- When the printer reports, its report is the truth and the manual "loaded material" on
  the printer page is ignored. An empty or unreported slot matches no requirement, so a
  missing value blocks the job instead of wasting filament. Without a report (other
  brands, or a Bambu not connected) the manual value applies as before.
- Comparison ignores case (`pla` matches `PLA`).
- A spool change on a reporting printer (report before and after, so not a connect or a
  disconnect) emits `filamentsChanged`, and the scheduler sweeps free printers, so a
  printer just loaded with the right spool picks up waiting work.

## Where the rule lives

- `server/candidate-query.js`: the SQL expression and `materialBinds(printer)` used by the
  scheduler, the schedule projection and the queue's "next up"; `effectiveMaterial` and
  `materialMatches` are the JS twin used by `GET /api/parts/:id/dispatch-status`, whose
  printer list now shows the material each printer would feed for that G-code.
- `server/poller.js`: `_syncLiveFilaments`.
- `server/schedule-state.js`: the schedule fingerprint includes `has_ams`,
  and `live_filaments`.

## Limits

- What a Bambu reports for the external spool is whatever was last set for it on the
  printer or in Bambu Studio. If a spool is swapped without updating that setting, the
  report is stale. Same for AMS trays with non-Bambu spools (set them in the AMS editor).
- Colour is not checked automatically.
- Implemented from protocol docs and Bambu Studio source; not yet validated on hardware.
