# Single prints (fork)

One-off prints that are not production: a sample, a test, a spare part. Queued from the
Dashboard ("Single prints" card), never counted in any project, and sent before
production work to the first free printer that can take them.

Asked for on 2026-12-30 by the farm's operators: the free print on the printer page
needs someone to pick a free printer by hand; a single print waits for one by itself.

## Using it

1. Dashboard, "Single prints": choose the file (`.3mf` for Bambu), the printer model and,
   if needed, the material ("From the file" reads it from the file, as for G-code
   uploads). An optional note says what it is for.
2. "Queue with priority". If a matching printer is free it starts at once; otherwise it
   waits and goes to the next printer that frees up, before any project part.
3. When it is done, remove it from the plate and press "Plate clear" (on the card or on
   the printer page). Until then the printer receives no farm job, exactly like after a
   free print.

A queued single print can be removed; once it is on a printer it cannot be cancelled
from the card (stop it from the printer page, then "Plate clear").

## Which printer

The oldest queued single print goes to a printer that is:

- of the same model, active, not held, not printing, without a farm job or an upload in
  flight, and without a free print on the plate (`manual_print = 0`);
- holding the material of the file (same rule as production, docs/material-check.md);
  with an AMS the slot is chosen by `chooseAmsSlot` (server/ams-slot.js).

Only printers whose driver supports free prints (Bambu today) take single prints.

Priority: in every dispatch sweep (`scheduler._sweepInBatches`) a printer is first offered
the single-print queue (`scheduler._reserveQuickPrint`); only if none fits does it reserve a
production job. Queuing a single print triggers a sweep.

## Counting and safety

- No job row is created, so nothing here can change `parts.completed_qty`.
- The printer is marked `manual_print = 1` in the same transaction that takes the print
  off the queue, before the upload starts, so no production job can be sent to it.
- A refused upload gives the printer back (`manual_print = 0`) and puts the print back in
  the queue; after 3 refusals (`MAX_SEND_ATTEMPTS`) it is marked failed and its file is
  deleted, so a broken file does not block every free printer in turn.
- A server restart during an upload leaves the print "on the printer" with a note to
  check it: it may already be printing, so it is not sent again. "Plate clear" closes it.
- Files live in `server/gcode/quick/` and are deleted when the print is done, cancelled
  or failed.
- Backups do not include single prints (their files are not in the backup and they refer
  to printer ids being replaced); a restore empties the queue.

## Statuses

`queued` -> `sending` -> `printing` -> `done`, or `cancelled` (removed while queued) or
`failed` (upload refused 3 times).

## Code

| File | Role |
|---|---|
| `server/quick-prints.js` | table, reservation, upload, close on plate clear, restart recovery |
| `server/routes/quick-prints.js` | `GET /api/quick-prints`, `POST /api/quick-prints`, `POST /api/quick-prints/:id/cancel` |
| `server/scheduler.js` | `_reserveQuickPrint`, called first in each sweep |
| `server/routes/printer-control.js` | "Plate clear" also closes the single print |
| `client/src/components/QuickPrintPanel.jsx` | Dashboard card |

Not yet validated on hardware.
