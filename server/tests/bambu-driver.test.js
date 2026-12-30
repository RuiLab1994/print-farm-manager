// Unit tests for server/drivers/bambu.js
// mqtt and basic-ftp are mocked — no real network connections needed.
//
// Each test uses a unique printer ID to avoid sharing the module-level
// connection cache (Map of id → conn) between test cases.

jest.mock('mqtt');
jest.mock('basic-ftp');

const mqtt = require('mqtt');
const ftp  = require('basic-ftp');
const bambu = require('../drivers/bambu');

// ─── Mock setup ───────────────────────────────────────────────────────────────

let mockPublish;
let mockSubscribe;
let mockMqttClient;
let messageHandler; // captured from client.on('message', handler)

let mockFtpClient;

beforeEach(() => {
  messageHandler = null;

  mockPublish   = jest.fn();
  mockSubscribe = jest.fn();

  mockMqttClient = {
    // Fire 'connect' synchronously so conn.connected = true immediately.
    // Capture 'message' handler for AMS state injection in tests.
    on: jest.fn((event, handler) => {
      if (event === 'connect') handler();
      if (event === 'message') messageHandler = handler;
    }),
    publish:   mockPublish,
    subscribe: mockSubscribe,
    end:       jest.fn(),
  };
  mqtt.connect.mockReturnValue(mockMqttClient);

  mockFtpClient = {
    ftp:        { verbose: false },
    access:     jest.fn().mockResolvedValue(undefined),
    uploadFrom: jest.fn().mockResolvedValue(undefined),
    close:      jest.fn(),
  };
  ftp.Client.mockImplementation(() => mockFtpClient);
});

afterEach(() => jest.clearAllMocks());

// ─── Helpers ──────────────────────────────────────────────────────────────────

let idSeq = 300;
function nextPrinter() {
  const id = idSeq++;
  return { id, name: `Bambu_${id}`, ip: '192.168.1.50', api_key: 'TESTCODE',
           serial_number: `SN${id}`, model: 'x1c', type: 'bambu' };
}

// Establish a connection for the printer (populates the internal Map)
// then inject a status push to set conn.latestPrint.
function pushStatus(printer, printData) {
  bambu.getStatus(printer); // creates connection, registers message handler
  expect(messageHandler).not.toBeNull();
  messageHandler(null, Buffer.from(JSON.stringify({ print: printData })));
}

// Parse the MQTT payload from the first publish call that matches a command.
function findPayload(command) {
  const call = mockPublish.mock.calls.find(c => {
    try { return JSON.parse(c[1]).print?.command === command; } catch { return false; }
  });
  return call ? JSON.parse(call[1]).print : null;
}

// ─── getAmsSlots ──────────────────────────────────────────────────────────────

describe('getAmsSlots', () => {
  test('returns null when printer has no connection yet', () => {
    expect(bambu.getAmsSlots(nextPrinter())).toBeNull();
  });

  test('returns null when connected but no status received yet', () => {
    const printer = nextPrinter();
    bambu.getStatus(printer); // creates connection; latestPrint is still null
    expect(bambu.getAmsSlots(printer)).toBeNull();
  });

  test('returns loaded AMS trays, skipping empty slots', () => {
    const printer = nextPrinter();
    pushStatus(printer, {
      ams: {
        ams: [{
          id: '0',
          tray: [
            { id: '0' },                                             // empty — no tray_type
            { id: '1', tray_type: 'PLA', tray_color: 'FFFFFFFF' }, // loaded
          ],
        }],
      },
      vt_tray: { tray_type: 'PETG', tray_color: 'FF0000FF' },
    });

    const slots = bambu.getAmsSlots(printer);
    // AMS unit 0, tray 1 → compound slot (0*4)+1 = 1
    expect(slots).toContainEqual({ slot: 1, type: 'PLA', color: 'FFFFFFFF' });
    // Empty tray (id 0) must be excluded
    expect(slots.find(s => s.slot === 0 && s.type)).toBeUndefined();
  });

  test('always includes external spool as slot -1', () => {
    const printer = nextPrinter();
    pushStatus(printer, {
      ams:     { ams: [] },
      vt_tray: { tray_type: 'ABS', tray_color: '000000FF' },
    });
    expect(bambu.getAmsSlots(printer)).toContainEqual(
      { slot: -1, type: 'ABS', color: '000000FF' }
    );
  });

  test('includes external spool even when no filament is loaded', () => {
    const printer = nextPrinter();
    pushStatus(printer, { ams: { ams: [] }, vt_tray: {} });
    const ext = bambu.getAmsSlots(printer).find(s => s.slot === -1);
    expect(ext).toBeDefined();
    expect(ext.type).toBe('');
  });

  test('computes compound slot IDs for multi-unit AMS', () => {
    const printer = nextPrinter();
    pushStatus(printer, {
      ams: {
        ams: [
          { id: '0', tray: [{ id: '0', tray_type: 'PLA',  tray_color: 'FFFF00FF' }] },
          { id: '1', tray: [{ id: '2', tray_type: 'ABS',  tray_color: '000000FF' }] },
        ],
      },
      vt_tray: {},
    });
    const slots = bambu.getAmsSlots(printer);
    expect(slots).toContainEqual({ slot: 0, type: 'PLA', color: 'FFFF00FF' }); // (0*4)+0
    expect(slots).toContainEqual({ slot: 6, type: 'ABS', color: '000000FF' }); // (1*4)+2
  });
});

// ─── dropConnection ───────────────────────────────────────────────────────────
// The connection cache is keyed by printer.id and clients reconnect on their own
// with the credentials they were created with. dropConnection is how the routes
// layer forces a reconnect after an operator edits ip/api_key/serial_number, or
// stops the reconnect loop entirely after a delete/decommission.

describe('dropConnection', () => {
  test('ends the MQTT client with force=true', () => {
    const printer = nextPrinter();
    bambu.getStatus(printer); // creates the cached connection
    bambu.dropConnection(printer.id);
    expect(mockMqttClient.end).toHaveBeenCalledWith(true);
  });

  test('next getStatus reconnects using the credentials it is given', async () => {
    const printer = nextPrinter();
    pushStatus(printer, { gcode_state: 'IDLE' });
    expect(mqtt.connect).toHaveBeenCalledTimes(1);

    // Same status call again: cached, no new client.
    await bambu.getStatus(printer);
    expect(mqtt.connect).toHaveBeenCalledTimes(1);

    bambu.dropConnection(printer.id);

    // Operator fixed a mistyped access code; the poller passes the updated row.
    const updated = { ...printer, api_key: 'NEWCODE1' };
    await bambu.getStatus(updated);
    expect(mqtt.connect).toHaveBeenCalledTimes(2);
    expect(mqtt.connect.mock.calls[1][1].password).toBe('NEWCODE1');
  });

  test('is a no-op for a printer with no cached connection', () => {
    expect(() => bambu.dropConnection(999999)).not.toThrow();
    expect(mockMqttClient.end).not.toHaveBeenCalled();
  });
});

// ─── getStatus — FAILED disambiguation ───────────────────────────────────────
// Bambu reports user-cancelled prints as gcode_state FAILED, same as genuine
// failures. print_error tells them apart: 50348044 = cancelled by user (resets
// to 0 a few seconds later while gcode_state stays FAILED); any other nonzero
// value = real firmware-detected failure.

describe('getStatus — FAILED: user cancel vs real failure', () => {
  test('FAILED with cancel code 50348044 maps to STOPPED', async () => {
    const printer = nextPrinter();
    pushStatus(printer, { gcode_state: 'FAILED', print_error: 50348044 });
    expect((await bambu.getStatus(printer)).status).toBe('STOPPED');
  });

  test('FAILED with print_error 0 (settled cancel) maps to STOPPED', async () => {
    const printer = nextPrinter();
    pushStatus(printer, { gcode_state: 'FAILED', print_error: 0 });
    expect((await bambu.getStatus(printer)).status).toBe('STOPPED');
  });

  test('FAILED with no print_error field maps to STOPPED', async () => {
    const printer = nextPrinter();
    pushStatus(printer, { gcode_state: 'FAILED' });
    expect((await bambu.getStatus(printer)).status).toBe('STOPPED');
  });

  test('FAILED with a different nonzero print_error maps to ERROR', async () => {
    const printer = nextPrinter();
    pushStatus(printer, { gcode_state: 'FAILED', print_error: 117473285 });
    expect((await bambu.getStatus(printer)).status).toBe('ERROR');
  });

  test('RUNNING with a nonzero print_error stays PRINTING', async () => {
    const printer = nextPrinter();
    pushStatus(printer, { gcode_state: 'RUNNING', print_error: 50348044, mc_percent: 40 });
    expect((await bambu.getStatus(printer)).status).toBe('PRINTING');
  });
});

// ─── uploadAndPrint — .3mf ────────────────────────────────────────────────────

describe('uploadAndPrint — .3mf (project_file)', () => {
  test('uses project_file MQTT command', async () => {
    const printer = nextPrinter();
    bambu.getStatus(printer);
    mockPublish.mockClear();

    await bambu.uploadAndPrint(printer, '/tmp/1234_part.3mf', 'part.3mf', { amsSlot: 0 });

    expect(findPayload('project_file')).not.toBeNull();
  });

  test('URL is ftp:///filename (per OpenBambuAPI spec)', async () => {
    const printer = nextPrinter();
    bambu.getStatus(printer);
    mockPublish.mockClear();

    await bambu.uploadAndPrint(printer, '/tmp/1234_part.3mf', 'part.3mf', { amsSlot: 0 });

    expect(findPayload('project_file').url).toBe('ftp:///1234_part.3mf');
  });

  test('AMS slot 0: use_ams true, ams_mapping [0]', async () => {
    const printer = nextPrinter();
    bambu.getStatus(printer);
    mockPublish.mockClear();

    await bambu.uploadAndPrint(printer, '/tmp/1234_part.3mf', 'part.3mf', { amsSlot: 0 });

    const p = findPayload('project_file');
    expect(p.use_ams).toBe(true);
    expect(p.ams_mapping).toEqual([0]);
  });

  test('AMS slot 3: ams_mapping is [3]', async () => {
    const printer = nextPrinter();
    bambu.getStatus(printer);
    mockPublish.mockClear();

    await bambu.uploadAndPrint(printer, '/tmp/1234_part.3mf', 'part.3mf', { amsSlot: 3 });

    expect(findPayload('project_file').ams_mapping).toEqual([3]);
  });

  test('external spool (amsSlot: -1): use_ams false, ams_mapping empty array', async () => {
    const printer = nextPrinter();
    bambu.getStatus(printer);
    mockPublish.mockClear();

    await bambu.uploadAndPrint(printer, '/tmp/1234_part.3mf', 'part.3mf', { amsSlot: -1 });

    const p = findPayload('project_file');
    expect(p.use_ams).toBe(false);
    expect(p.ams_mapping).toEqual([]);
  });

  test('null amsSlot defaults to use_ams false (external spool)', async () => {
    const printer = nextPrinter();
    bambu.getStatus(printer);
    mockPublish.mockClear();

    await bambu.uploadAndPrint(printer, '/tmp/1234_part.3mf', 'part.3mf', { amsSlot: null });

    expect(findPayload('project_file').use_ams).toBe(false);
  });

  test('omitting options entirely defaults to use_ams false', async () => {
    const printer = nextPrinter();
    bambu.getStatus(printer);
    mockPublish.mockClear();

    await bambu.uploadAndPrint(printer, '/tmp/1234_part.3mf', 'part.3mf');

    expect(findPayload('project_file').use_ams).toBe(false);
  });

  test('uploads to FTP root (no ensureDir for .3mf)', async () => {
    const printer = nextPrinter();
    bambu.getStatus(printer);

    await bambu.uploadAndPrint(printer, '/tmp/1234_part.3mf', 'part.3mf', { amsSlot: 0 });

    expect(mockFtpClient.uploadFrom).toHaveBeenCalledWith('/tmp/1234_part.3mf', '1234_part.3mf');
  });

  test('throws when MQTT is not connected', async () => {
    const printer = nextPrinter();
    // Override: suppress 'connect' so conn.connected stays false
    mockMqttClient.on = jest.fn((event, handler) => {
      if (event === 'message') messageHandler = handler;
    });
    bambu.getStatus(printer);

    await expect(
      bambu.uploadAndPrint(printer, '/tmp/1234_part.3mf', 'part.3mf')
    ).rejects.toThrow(/MQTT not connected/);
  });

  test('throws when serial_number is missing', async () => {
    const printer = { ...nextPrinter(), serial_number: '' };
    await expect(
      bambu.uploadAndPrint(printer, '/tmp/1234_part.3mf', 'part.3mf')
    ).rejects.toThrow(/no serial number/);
  });
});

// ─── uploadAndPrint — non-.3mf rejection ─────────────────────────────────────
// Bambu printers only accept .3mf files (project_file command). Plain .gcode
// and .bgcode uploads are rejected before any FTP/MQTT activity.

describe('uploadAndPrint — non-.3mf rejection', () => {
  test('throws for .gcode with descriptive message', async () => {
    const printer = nextPrinter();
    bambu.getStatus(printer);

    await expect(
      bambu.uploadAndPrint(printer, '/tmp/1234_part.gcode', 'part.gcode')
    ).rejects.toThrow(/requires a \.3mf file/);
  });

  test('throws for .bgcode with descriptive message', async () => {
    const printer = nextPrinter();
    bambu.getStatus(printer);

    await expect(
      bambu.uploadAndPrint(printer, '/tmp/1234_part.bgcode', 'part.bgcode')
    ).rejects.toThrow(/requires a \.3mf file/);
  });

  test('does not attempt FTP upload when file is rejected', async () => {
    const printer = nextPrinter();
    bambu.getStatus(printer);

    await expect(
      bambu.uploadAndPrint(printer, '/tmp/1234_part.gcode', 'part.gcode')
    ).rejects.toThrow();

    expect(mockFtpClient.uploadFrom).not.toHaveBeenCalled();
  });

  test('does not publish MQTT when file is rejected', async () => {
    const printer = nextPrinter();
    bambu.getStatus(printer);
    mockPublish.mockClear();

    await expect(
      bambu.uploadAndPrint(printer, '/tmp/1234_part.gcode', 'part.gcode')
    ).rejects.toThrow();

    expect(mockPublish).not.toHaveBeenCalled();
  });
});

// ─── getAmsDetails (fork: AMS contents on Fleet and printer page) ───────────

describe('getAmsDetails', () => {
  // Message handler helper that sends more than one push for the same printer.
  function push(printer, printData) {
    messageHandler(null, Buffer.from(JSON.stringify({ print: printData })));
  }

  test('returns null before the printer has reported', () => {
    expect(bambu.getAmsDetails(nextPrinter())).toBeNull();
  });

  test('lists four trays per unit with type, colour, Bambu remain and the active tray', () => {
    const printer = nextPrinter();
    pushStatus(printer, {
      ams: {
        ams: [{ id: '0', humidity: '4', tray: [
          { id: '0' },
          { id: '1', tray_type: 'PLA', tray_sub_brands: 'PLA Basic', tray_color: 'FFD700FF', remain: 80 },
          { id: '2', tray_type: 'PETG', tray_color: '112233FF', remain: -1 },
          { id: '3', tray_type: 'PLA', tray_color: '000000FF', remain: 0 },
        ] }],
        tray_exist_bits: 'e',   // slots 1, 2, 3
        tray_is_bbl_bits: '2',  // only slot 1 is a Bambu RFID spool
        tray_now: '1',
      },
      vt_tray: { tray_type: '', tray_color: '00000000' },
    });
    const d = bambu.getAmsDetails(printer);
    expect(d.units).toHaveLength(1);
    const [t0, t1, t2, t3] = d.units[0].trays;
    expect(t0).toMatchObject({ slot: 0, loaded: false, type: null, active: false });
    expect(t1).toMatchObject({ slot: 1, loaded: true, type: 'PLA', name: 'PLA Basic', color: '#FFD700', remain: 80, active: true });
    expect(t2).toMatchObject({ slot: 2, loaded: true, type: 'PETG', remain: null }); // not Bambu: no remain
    expect(t3).toMatchObject({ slot: 3, loaded: true, remain: null });               // not Bambu even at 0
    expect(d.external).toMatchObject({ slot: -1, loaded: false });
  });

  test('a partial AMS push (P1 sends only changes) keeps the other trays', () => {
    const printer = nextPrinter();
    pushStatus(printer, {
      ams: { ams: [{ id: '0', tray: [
        { id: '0', tray_type: 'PLA', tray_color: 'FF0000FF' },
        { id: '1', tray_type: 'ABS', tray_color: '00FF00FF' },
      ] }], tray_exist_bits: '3', tray_now: '255' },
    });
    push(printer, { ams: { tray_now: '0' } });                                        // only the active tray
    push(printer, { ams: { ams: [{ id: '0', tray: [{ id: '1', remain: 50 }] }] } }); // one field of one tray
    const trays = bambu.getAmsDetails(printer).units[0].trays;
    expect(trays[0]).toMatchObject({ loaded: true, type: 'PLA', active: true });
    expect(trays[1]).toMatchObject({ loaded: true, type: 'ABS', color: '#00FF00' });
  });

  test('a spool removed after a merge is shown as empty', () => {
    const printer = nextPrinter();
    pushStatus(printer, {
      ams: { ams: [{ id: '0', tray: [{ id: '0', tray_type: 'PLA', tray_color: 'FF0000FF' }] }], tray_exist_bits: '1' },
    });
    push(printer, { ams: { ams: [{ id: '0', tray: [{ id: '0' }] }], tray_exist_bits: '0' } });
    expect(bambu.getAmsDetails(printer).units[0].trays[0]).toMatchObject({ loaded: false, type: null });
  });

  test('reports the external spool and marks it active on tray_now 254', () => {
    const printer = nextPrinter();
    pushStatus(printer, {
      ams: { ams: [], tray_now: '254' },
      vt_tray: { tray_type: 'PETG', tray_color: 'AABBCCFF' },
    });
    expect(bambu.getAmsDetails(printer).external).toMatchObject({ loaded: true, type: 'PETG', color: '#AABBCC', active: true });
  });
});

// ─── setAmsFilament (fork) ─────────────────────────────────────────────────────

describe('setAmsFilament', () => {
  test('publishes ams_filament_setting with the documented fields', () => {
    const printer = nextPrinter();
    bambu.getStatus(printer); // connect
    bambu.setAmsFilament(printer, { slot: 5, trayInfoIdx: 'GFL99', trayType: 'PLA', color: '#ffd700', tempMin: 190, tempMax: 240 });
    expect(findPayload('ams_filament_setting')).toEqual({
      sequence_id: '0', command: 'ams_filament_setting', ams_id: 1, tray_id: 1,
      tray_info_idx: 'GFL99', tray_color: 'FFD700FF', nozzle_temp_min: 190, nozzle_temp_max: 240, tray_type: 'PLA',
    });
    expect(mockPublish.mock.calls.find(c => c[1].includes('ams_filament_setting'))[0])
      .toBe(`device/${printer.serial_number}/request`);
  });

  test('the external spool (slot -1) is addressed as Bambu Studio does: ams_id 255, tray_id 254', () => {
    const printer = nextPrinter();
    bambu.getStatus(printer);
    bambu.setAmsFilament(printer, { slot: -1, trayInfoIdx: 'GFG99', trayType: 'PETG', color: '#ffffff', tempMin: 220, tempMax: 270 });
    expect(findPayload('ams_filament_setting')).toEqual({
      sequence_id: '0', command: 'ams_filament_setting', ams_id: 255, slot_id: 0, tray_id: 254,
      tray_info_idx: 'GFG99', tray_color: 'FFFFFFFF', nozzle_temp_min: 220, nozzle_temp_max: 270, tray_type: 'PETG',
    });
  });

  test('throws NOT_CONNECTED without a connection', () => {
    expect(() => bambu.setAmsFilament(nextPrinter(), { slot: 0, trayInfoIdx: 'GFL99', trayType: 'PLA', color: '#000000', tempMin: 190, tempMax: 240 }))
      .toThrow(expect.objectContaining({ code: 'NOT_CONNECTED' }));
  });
});

// ─── getRawErrors (fork) ───────────────────────────────────────────────────────

describe('getRawErrors', () => {
  test('null before the first report, then hms and print_error from the cache', () => {
    const printer = nextPrinter();
    expect(bambu.getRawErrors(printer)).toBeNull();
    pushStatus(printer, { hms: [{ attr: 50334976, code: 131075 }], print_error: 50348044 });
    expect(bambu.getRawErrors(printer)).toEqual({ hms: [{ attr: 50334976, code: 131075 }], printError: 50348044 });
  });

  test('defaults to no errors when the fields are absent', () => {
    const printer = nextPrinter();
    pushStatus(printer, { gcode_state: 'IDLE' });
    expect(bambu.getRawErrors(printer)).toEqual({ hms: [], printError: 0 });
  });
});

// ─── getTelemetry / sendControl (fork) ─────────────────────────────────────────

describe('getTelemetry', () => {
  test('reads temperatures, fans (0-15 scale), layers, speed, wifi and light', () => {
    const printer = nextPrinter();
    pushStatus(printer, {
      nozzle_temper: 219.5, nozzle_target_temper: 220, bed_temper: 55, bed_target_temper: 55, chamber_temper: 28,
      cooling_fan_speed: '15', big_fan1_speed: '9', big_fan2_speed: '0',
      layer_num: 12, total_layer_num: 140, spd_lvl: 2, spd_mag: 100, wifi_signal: '-52dBm',
      lights_report: [{ node: 'chamber_light', mode: 'on' }], gcode_state: 'RUNNING',
    });
    expect(bambu.getTelemetry(printer)).toMatchObject({
      nozzle: { temp: 219.5, target: 220 }, bed: { temp: 55, target: 55 }, chamber: 28,
      fans: { part: 100, aux: 60, chamber: 0 },
      layer: 12, totalLayers: 140, speedLevel: 'standard', speedPercent: 100, wifiDbm: -52, light: 'on', gcodeState: 'RUNNING',
    });
  });

  test('fan_gear (newer firmware) is read byte by byte', () => {
    const printer = nextPrinter();
    pushStatus(printer, { fan_gear: (255 << 16) | (128 << 8) | 0 });
    expect(bambu.getTelemetry(printer).fans).toEqual({ part: 0, aux: 50, chamber: 100 });
  });

  test('null before the first report', () => {
    expect(bambu.getTelemetry(nextPrinter())).toBeNull();
  });
});

describe('sendControl', () => {
  test('publishes pause/resume/stop with QoS 1 and the light command', () => {
    const printer = nextPrinter();
    bambu.getStatus(printer);
    bambu.sendControl(printer, 'pause');
    const call = mockPublish.mock.calls.find(c => c[1].includes('"pause"'));
    expect(JSON.parse(call[1])).toEqual({ print: { sequence_id: '0', command: 'pause', param: '' } });
    expect(call[2]).toEqual({ qos: 1 });
    bambu.sendControl(printer, 'light_off');
    const light = JSON.parse(mockPublish.mock.calls.find(c => c[1].includes('ledctrl'))[1]);
    expect(light.system).toMatchObject({ command: 'ledctrl', led_node: 'chamber_light', led_mode: 'off' });
  });

  test('NOT_CONNECTED without a connection; unknown action throws', () => {
    expect(() => bambu.sendControl(nextPrinter(), 'stop')).toThrow(expect.objectContaining({ code: 'NOT_CONNECTED' }));
    const printer = nextPrinter();
    bambu.getStatus(printer);
    expect(() => bambu.sendControl(printer, 'dance')).toThrow(/unknown action/);
  });
});
