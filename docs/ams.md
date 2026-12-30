# Bambu AMS contents (fork RuiLab1994)

Shows what is loaded in every AMS slot of each Bambu printer: material, spool name, colour, the percentage left (Bambu RFID spools only) and the tray in use. It appears as a row of colour squares on every Bambu card in Fleet, and as an "AMS" card with details on the printer page.

Dispatch picks the AMS slot by material: the upload form no longer asks for a slot, and the farm feeds the job from the slot holding the material the file was sliced for (see [material-check.md](material-check.md)). A printer marked **without AMS** prints from the external spool (see below).

## Printer with or without AMS

Each Bambu printer has an **AMS** setting (Add Printer in Settings, or Edit on the printer page), stored in `printers.has_ams`:

| Value | Meaning |
|---|---|
| Automatic (`NULL`, default) | Whatever the printer reports. Dispatch sends the G-code's slot. |
| Yes (`1`) | Same as automatic today; records that the printer is meant to have an AMS. |
| No (`0`) | AMS trays hidden on Fleet and on the printer page; the external spool is still shown with the material the printer reports for it (Fleet card chip "External spool PETG", or an amber "External spool: not set" when none is set, since the material check then blocks every job that needs a material); every job is sent with the external spool (`amsSlot: -1`, so `use_ams: false`), whatever slot its G-code was uploaded with. Read at upload time in `scheduler._executeUpload`. |

So the same G-code can run on printers with and without an AMS.

## Changing a slot

On the printer page, click a slot in the AMS card, choose a material and a colour, and press "Send to printer". The server sends the `ams_filament_setting` command (OpenBambuAPI mqtt.md) with:

- `tray_info_idx`, `tray_type` and the nozzle temperature range of the chosen **Generic** preset. The list (`server/bambu-filaments.js`) is taken from Bambu Studio's official profiles (`resources/profiles/BBL/filament/Generic * @base.json`, filament_id, filament_type and temperature range resolved through `inherits`). Generic presets are the right choice for spools of other brands; Bambu RFID spools set themselves.
- `tray_color` as `RRGGBBFF`. Colours of the filament library that have a hex value are offered as quick picks.

The printer stores the setting and reports it; the card shows it within a few seconds. Refused: the tray in use while printing or paused (409), an AMS slot on a printer marked without AMS (409), a printer that is not connected (503). Each change is logged in the printer's event history.

**External spool (fork, slot `-1`).** Click the external spool on the printer page to set it the same way, also on printers marked without AMS. OpenBambuAPI documents only the AMS form of the command, so the addressing comes from Bambu Studio's own source: `ams_id` 255 (`VIRTUAL_TRAY_MAIN_ID`), `tray_id` 254 (`VIRTUAL_TRAY_DEPUTY_ID`), `slot_id` 0 (`src/slic3r/GUI/DeviceCore/DevDefs.h`, `MachineObject::command_ams_filament_settings` in `DeviceManager.cpp`). Refused while it feeds the current print: always on a printer without AMS, or when no AMS tray is active. Since the material check (docs/material-check.md) matches jobs against what the printer reports, setting the spool here is how an operator tells the farm a spool was changed. Implemented from Bambu Studio source; not yet validated on hardware.

**Anycubic (fork).** The printer page shows the ACE slots and the external spool of an Anycubic printer, read-only except for the external spool. No command to set a spool on an Anycubic printer is documented, so clicking the external spool stores the material and colour on the printer row (`loaded_material` / `loaded_color`) instead of sending them. The driver uses that manual setting as the external spool's material only until the printer reports the spool itself (it does so on its own `extfilbox` topic, often only when the spool changes); a report always wins. The card says "Set in the farm" while the manual setting is in use.

## Where the data comes from

The Bambu driver already keeps the printer's MQTT reports (`server/drivers/bambu.js`). The AMS fields, as documented in [OpenBambuAPI mqtt.md](https://github.com/Doridian/OpenBambuAPI/blob/main/mqtt.md):

| Field | Used for |
|---|---|
| `ams.ams[].tray[]` with `tray_type`, `tray_sub_brands`, `tray_color` (RRGGBBAA), `remain` | material, spool name, colour, percent left |
| `ams.tray_exist_bits` | whether a slot holds a spool (bit `ams_id * 4 + tray_id`) |
| `ams.tray_is_bbl_bits` | whether the spool is a Bambu RFID spool; `remain` is shown only for these |
| `ams.tray_now` | tray in use (`254` = external spool) |
| `vt_tray` | the external spool |

Spools from other brands have no chip: material and colour appear only if they were set on the printer screen or in Bambu Studio, and there is no percentage.

**Partial reports.** P1 printers send only the values that changed. The driver used to replace the whole `ams` object with each push, so a report carrying one tray or only `tray_now` dropped the other trays from the cache. It now merges AMS reports by unit and tray id (`mergeAms`), and decides whether a slot is loaded from `tray_exist_bits`, so a removed spool does not linger.

## Code

| File | Role |
|---|---|
| `server/drivers/bambu.js` | `mergeAms`, `getAmsDetails`, `setAmsFilament` |
| `server/bambu-filaments.js` | Generic filament presets from Bambu Studio |
| `server/scheduler.js` | external spool for printers with `has_ams = 0` |
| `server/routes/printers.js` | `GET /api/printers` adds `ams` to Bambu printers |
| `server/routes/ams.js` | `GET /api/printers/:id/ams`, `PUT /api/printers/:id/ams/slots/:slot` |
| `server/routes/printers.js` (PUT/POST) | `has_ams` |
| `client/src/components/AmsView.jsx` | compact row for Fleet cards; detailed view, slot editor and self-refreshing `AmsPanel` (10 s) for the printer page |
| `client/src/pages/PrinterDetail.jsx`, `client/src/pages/Settings.jsx` | AMS setting on edit and Add Printer |

Display: implemented from the protocol docs with mocked MQTT tests, and checked on a real P1S with one AMS on 2026-12-28 (four slots, one empty, tray in use shown). Slot changes and the AMS setting: implemented from the protocol docs and Bambu Studio profiles, tested with mocks and a browser test of the editor; **not yet validated on hardware**.
