# Live values, controls and free prints (fork RuiLab1994)

The printer page of a Bambu printer has a "Printer live" card with what the printer screen shows, the main buttons, and a way to start a one-off print from a file.

## Live values

Refreshed every 5 s from the printer's MQTT reports (field names from OpenBambuAPI mqtt.md):

| Shown | Field |
|---|---|
| Nozzle, bed (current and target) | `nozzle_temper`, `nozzle_target_temper`, `bed_temper`, `bed_target_temper` |
| Chamber (X1, H2, P2S only: P1 and A1 have no chamber sensor) | `chamber_temper` |
| Layer | `layer_num` / `total_layer_num` |
| Speed mode and percentage | `spd_lvl` (1 silent, 2 standard, 3 sport, 4 ludicrous), `spd_mag` |
| Part, aux and chamber fans | `cooling_fan_speed`, `big_fan1_speed`, `big_fan2_speed` (0-15, converted as Bambu Studio does: `floor(v / 1.5) * 10` percent), or `fan_gear` bytes on newer firmware |
| Wi-Fi | `wifi_signal` (dBm; good from -60, fair from -70) |
| Chamber light | `lights_report`, node `chamber_light` |

## Buttons

Pause (while printing), Resume (while paused), Stop (while printing or paused, always asks for confirmation) and Light on/off. They send `print.pause`, `print.resume`, `print.stop` (QoS 1) and `system.ledctrl` as documented in OpenBambuAPI. Pause, resume and stop are logged in the printer history.

The farm reacts to the new state exactly as when the operator presses the same button on the printer screen: a paused farm job holds the printer and is released when it resumes; a stopped farm job is cancelled and the printer waits for sign-off.

## Free prints

"Free print" sends a `.3mf` file you pick (with the AMS slot, or the external spool) and starts it at once. It is **not counted** in any project: no job is created, so no part count can change.

So that the farm does not send its next job onto a plate that still holds the free print, the printer is marked `printers.manual_print = 1` from before the upload starts. While it is set, the scheduler skips the printer (`scheduler._reserveJob`). When the free print is done, the Fleet card says so and the printer counts in the sidebar badge; after removing the part, press **Plate clear** on the printer page: the flag is cleared and the farm sends the printer its next job. If the upload fails, the flag is cleared at once.

A free print is refused while the printer is printing, paused, offline or in error, while it has a farm job, while it waits for sign-off, or while a previous free print is still marked on it.

The regular Set Ready is not used for free prints on purpose: its missed-finish path can credit the last cancelled or finished farm job of the printer.

## Code

| File | Role |
|---|---|
| `server/drivers/bambu.js` | `getTelemetry`, `sendControl` |
| `server/routes/printer-control.js` | `GET /telemetry`, `POST /control`, `POST /free-print`, `POST /plate-clear` under `/api/printers/:id` |
| `server/scheduler.js` | skips printers with `manual_print = 1` |
| `server/db.js` | `printers.manual_print` |
| `client/src/components/PrinterLivePanel.jsx` | the card on the printer page |
| `client/src/pages/Fleet.jsx`, `client/src/components/AwaitingBadge.jsx` | free-print notice on cards, badge count |

Implemented from OpenBambuAPI and Bambu Studio's source; tested with mocks and a browser test with faked live values. Not yet validated on hardware.
