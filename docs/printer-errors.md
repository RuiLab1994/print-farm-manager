# Printer errors (fork RuiLab1994)

When a Bambu printer stops on an error (an HMS code such as `HMS_0300_0D00_0002_0003`, or a print error), the farm now says so and explains it in Italian, instead of leaving the printer silently idle.

## Where it shows

- **Fleet:** a red box on the printer card with the code and the explanation (the most severe error; "+N more" if there are others).
- **Printer page:** a "Printer errors" card with every current error, its level, the explanation and a link to Bambu's guide for that code. Refreshed every 10 s.
- **Sidebar badge:** the red count on "Printers" includes printers with an error (anything but informational messages), next to those awaiting sign-off.
- **Notifications and history:** every new error becomes a server alert (Settings, Server Alerts) and a `printer_error` event in the printer's history. An error is notified once; if it clears and comes back, it is notified again. Informational messages are shown but not notified.

This is reporting only: status, holds, jobs and part counts are not changed by it.

## Where the data comes from

The Bambu driver keeps the printer's MQTT reports. Two fields carry errors, parsed the way Bambu Studio parses them (`src/slic3r/GUI/DeviceCore/DevHMS.cpp`, `DeviceManager.cpp`):

| Field | Meaning |
|---|---|
| `print.hms` | List of `{ attr, code }`. The HMS code is `attr` as 8 hex digits followed by `code` as 8 hex digits; `code >> 16` is the level: 1 fatal, 2 serious, 3 common (shown as warning), 4 info. The printer screen shows it as `HMS_AAAA_AAAA_CCCC_CCCC`. |
| `print.print_error` | Integer, 0 when none; looked up as 8 hex digits (shown as `XXXX_XXXX`). |

Explanations come from the HMS database that Bambu Studio ships (`resources/hms/hms_<lang>_*.json`), merged across printer types into `server/bambu-hms/it.json` and `en.json` (about 6500 HMS codes and 1750 print errors per language). Italian is used, with English as fallback; `UI_LANG=en` uses English. The "Bambu guide" link is the same address Bambu Studio opens (`https://e.bambulab.com/index.php?e=<code>&d=<serial>&s=device_hms&lang=it`).

Bambu Studio downloads the database for the P1 series from Bambu's server at runtime; the bundled files cover other printer types. Most codes are shared, but a P1-specific code can be missing: the card then says "Unknown code" and still shows the code and the guide link.

## Code

| File | Role |
|---|---|
| `server/drivers/bambu.js` | `getRawErrors`: `hms` and `print_error` from the cached report |
| `server/printer-errors.js` | `decodeBambu` (codes, levels, messages, guide link), `errorsFor`, `createWatcher` (notify once per new error) |
| `server/bambu-hms/it.json`, `en.json` | merged Bambu Studio HMS database |
| `server/poller.js` | runs the watcher after each poll of a printer whose driver can read errors |
| `server/routes/printers.js` | `GET /api/printers` adds `errors` to Bambu printers |
| `server/routes/printer-errors.js` | `GET /api/printers/:id/errors` |
| `client/src/components/PrinterErrors.jsx` | error boxes and the printer-page panel |
| `client/src/components/AwaitingBadge.jsx` | `hasPrinterError` in the sidebar count |

Implemented from Bambu Studio's source and database, tested with mocked reports. Not yet validated on hardware.
