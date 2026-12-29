// Generic filament presets for Bambu AMS slots (fork feature, see docs/ams.md).
// Source: Bambu Studio's official profiles, resources/profiles/BBL/filament/Generic * @base.json
// (github.com/bambulab/BambuStudio, commit 9d78c04, 2026-12-21): filament_id, filament_type and
// nozzle_temperature_range_low/high, resolved through each profile's `inherits` chain.
// `id` is what the printer stores as tray_info_idx; `type` is tray_type.
module.exports = [
  { id: 'GFB99', name: 'Generic ABS', type: 'ABS', tempMin: 240, tempMax: 280 },
  { id: 'GFB98', name: 'Generic ASA', type: 'ASA', tempMin: 240, tempMax: 280 },
  { id: 'GFS97', name: 'Generic BVOH', type: 'BVOH', tempMin: 190, tempMax: 240 },
  { id: 'GFR99', name: 'Generic EVA', type: 'EVA', tempMin: 175, tempMax: 220 },
  { id: 'GFS98', name: 'Generic HIPS', type: 'HIPS', tempMin: 220, tempMax: 270 },
  { id: 'GFN99', name: 'Generic PA', type: 'PA', tempMin: 240, tempMax: 280 },
  { id: 'GFN98', name: 'Generic PA-CF', type: 'PA-CF', tempMin: 260, tempMax: 300 },
  { id: 'GFC99', name: 'Generic PC', type: 'PC', tempMin: 260, tempMax: 290 },
  { id: 'GFG97', name: 'Generic PCTG', type: 'PCTG', tempMin: 240, tempMax: 270 },
  { id: 'GFP99', name: 'Generic PE', type: 'PE', tempMin: 175, tempMax: 220 },
  { id: 'GFP98', name: 'Generic PE-CF', type: 'PE-CF', tempMin: 175, tempMax: 220 },
  { id: 'GFG99', name: 'Generic PETG', type: 'PETG', tempMin: 220, tempMax: 270 },
  { id: 'GFG96', name: 'Generic PETG HF', type: 'PETG', tempMin: 220, tempMax: 270 },
  { id: 'GFG98', name: 'Generic PETG-CF', type: 'PETG-CF', tempMin: 240, tempMax: 270 },
  { id: 'GFR98', name: 'Generic PHA', type: 'PHA', tempMin: 190, tempMax: 240 },
  { id: 'GFL99', name: 'Generic PLA', type: 'PLA', tempMin: 190, tempMax: 240 },
  { id: 'GFL95', name: 'Generic PLA High Speed', type: 'PLA', tempMin: 190, tempMax: 240 },
  { id: 'GFL96', name: 'Generic PLA Silk', type: 'PLA', tempMin: 190, tempMax: 240 },
  { id: 'GFL98', name: 'Generic PLA-CF', type: 'PLA-CF', tempMin: 190, tempMax: 240 },
  { id: 'GFP97', name: 'Generic PP', type: 'PP', tempMin: 220, tempMax: 250 },
  { id: 'GFP96', name: 'Generic PP-CF', type: 'PP-CF', tempMin: 220, tempMax: 250 },
  { id: 'GFP95', name: 'Generic PP-GF', type: 'PP-GF', tempMin: 220, tempMax: 250 },
  { id: 'GFN97', name: 'Generic PPA-CF', type: 'PPA-CF', tempMin: 280, tempMax: 320 },
  { id: 'GFN96', name: 'Generic PPA-GF', type: 'PPA-GF', tempMin: 280, tempMax: 320 },
  { id: 'GFT97', name: 'Generic PPS', type: 'PPS', tempMin: 300, tempMax: 340 },
  { id: 'GFT98', name: 'Generic PPS-CF', type: 'PPS-CF', tempMin: 310, tempMax: 340 },
  { id: 'GFS99', name: 'Generic PVA', type: 'PVA', tempMin: 190, tempMax: 240 },
  { id: 'GFU99', name: 'Generic TPU', type: 'TPU', tempMin: 200, tempMax: 250 },
  { id: 'GFU98', name: 'Generic TPU for AMS', type: 'TPU-AMS', tempMin: 200, tempMax: 250 },
  { id: 'GFU97', name: 'Generic TPU(2.85mm)', type: 'TPU', tempMin: 200, tempMax: 250 },
];
