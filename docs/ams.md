# Bambu AMS contents (fork RuiLab1994)

Shows what is loaded in every AMS slot of each Bambu printer: material, spool name, colour, the percentage left (Bambu RFID spools only) and the tray in use. It appears as a row of colour squares on every Bambu card in Fleet, and as an "AMS" card with details on the printer page.

This is display only. Dispatch still uses the single `ams_slot` chosen when a G-code is uploaded, and the operator-set loaded material and colour; nothing here changes which printer or slot a job goes to.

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
| `server/drivers/bambu.js` | `mergeAms`, `getAmsDetails` |
| `server/routes/printers.js` | `GET /api/printers` adds `ams` to Bambu printers |
| `server/routes/ams.js` | `GET /api/printers/:id/ams` |
| `client/src/components/AmsView.jsx` | compact row for Fleet cards; detailed view and self-refreshing `AmsPanel` (10 s) for the printer page |

Implemented from the protocol docs with mocked MQTT tests, and checked on a real P1S with one AMS on 2026-12-28 (four slots, one empty, tray in use shown).
