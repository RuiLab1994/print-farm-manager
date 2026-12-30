// Unit tests for server/drivers/anycubic.js (fork).
// axios and mqtt are mocked: no network. The handshake answer is sealed with the same
// AES-128-CBC scheme the printer uses, so decryption is exercised for real.
// Each test uses its own printer id: the driver keeps a module-level connection Map.

jest.mock('axios');
jest.mock('mqtt');

const fs     = require('fs');
const path   = require('path');
const crypto = require('crypto');
const axios  = require('axios');
const mqtt   = require('mqtt');
const anycubic = require('../drivers/anycubic');
const { _internal } = anycubic;

const TOKEN = 'ABCDEFGHIJKLMNOPqrstuvwxyz012345'; // 32 chars: [0,16) sign, [16,32) AES key
const LOCAL_TOKEN = 'localtoken123456';
const MODEL = '20029';
const DEVICE = 'dev-abc';
const REPORT = `anycubic/anycubicCloud/v1/printer/public/${MODEL}/${DEVICE}`;
const CMD = `anycubic/anycubicCloud/v1/web/printer/${MODEL}/${DEVICE}`;

function seal(obj) {
  const c = crypto.createCipheriv('aes-128-cbc', Buffer.from(TOKEN.slice(16, 32)), Buffer.from(LOCAL_TOKEN));
  return Buffer.concat([c.update(JSON.stringify(obj)), c.final()]).toString('base64');
}

const INFO = {
  token: TOKEN, ctrlInfoUrl: 'http://192.168.1.36:18910/ctrl', modelId: 20029, modelName: 'Kobra S1 Max',
  ctrlType: 'lan', fileUploadurl: 'http://192.168.1.36:18910/gcode_upload?s=abc',
};

let client, handlers, published;

beforeEach(() => {
  handlers = {};
  published = [];
  client = {
    on: jest.fn((ev, fn) => { handlers[ev] = fn; }),
    subscribe: jest.fn(),
    publish: jest.fn((topic, body) => published.push({ topic, body: JSON.parse(body) })),
    end: jest.fn(),
  };
  mqtt.connect.mockReturnValue(client);
  axios.get.mockResolvedValue({ data: INFO });
  axios.post.mockImplementation(async (url) => {
    if (url.includes('/ctrl')) {
      return { data: { code: 200, data: { token: LOCAL_TOKEN, info: seal({
        broker: 'mqtts://192.168.1.36:9883', username: 'u', password: 'p', deviceId: DEVICE }) } } };
    }
    return { data: { code: 200, data: { gcode: 'part.gcode' } } };
  });
});

afterEach(() => {
  jest.clearAllMocks();
});

let nextId = 1000;
function printer() { const id = nextId++; return { id, name: `AC${id}`, ip: '192.168.1.36', type: 'anycubic' }; }

const flush = () => new Promise(r => setImmediate(r));

function report(type, data, extra = {}) {
  handlers.message(`${REPORT}/${type}/report`, Buffer.from(JSON.stringify({ type, action: 'report', data, ...extra })));
}

async function connected(p) {
  await anycubic.getStatus(p);       // starts the handshake
  await flush(); await flush();
  handlers.connect();                // broker accepts
  return p;
}

// ─── Handshake ───────────────────────────────────────────────────────────────

describe('handshake', () => {
  test('sign is md5(md5(token[0..16]) + ts + nonce)', () => {
    const md5 = s => crypto.createHash('md5').update(s).digest('hex');
    expect(_internal.sign(TOKEN, 1700000000000, 'abc123')).toBe(md5(md5(TOKEN.slice(0, 16)) + '1700000000000abc123'));
  });

  test('signs the ctrl request, decrypts the login and connects MQTT over TLS', async () => {
    const p = printer();
    await connected(p);
    const [ctrlUrl] = axios.post.mock.calls[0];
    expect(ctrlUrl).toMatch(/^http:\/\/192\.168\.1\.36:18910\/ctrl\?ts=\d+&nonce=[A-Za-z0-9]{6}&sign=[0-9a-f]{32}&did=[A-Z0-9]{32}$/);
    const [brokerUrl, opts] = mqtt.connect.mock.calls[0];
    expect(brokerUrl).toBe('mqtts://192.168.1.36:9883');
    expect(opts).toMatchObject({ username: 'u', password: 'p', rejectUnauthorized: false });
    expect(client.subscribe).toHaveBeenCalledWith(`${REPORT}/#`);
    expect(published.map(m => m.topic)).toEqual(expect.arrayContaining([`${CMD}/info`, `${CMD}/multiColorBox`]));
    expect(published.find(m => m.topic === `${CMD}/multiColorBox`).body.action).toBe('getInfo');
  });

  test('ctrl URL is moved onto the entered host, port 18910 when none is given', () => {
    expect(_internal.onHost('10.0.0.5', 'http://evil.example/ctrl')).toBe('http://10.0.0.5:18910/ctrl');
    expect(_internal.onHost('10.0.0.5', 'http://1.2.3.4:8080/x?a=1')).toBe('http://10.0.0.5:8080/x?a=1');
  });

  test('cloud mode stays OFFLINE and never connects MQTT', async () => {
    axios.get.mockResolvedValue({ data: { ...INFO, ctrlType: 'cloud' } });
    const p = printer();
    expect((await anycubic.getStatus(p)).status).toBe('OFFLINE');
    await flush(); await flush();
    expect(mqtt.connect).not.toHaveBeenCalled();
  });
});

// ─── Status ──────────────────────────────────────────────────────────────────

describe('getStatus', () => {
  test('OFFLINE (no throw) when the printer does not answer', async () => {
    axios.get.mockRejectedValue(new Error('ECONNREFUSED'));
    const p = printer();
    await expect(anycubic.getStatus(p)).resolves.toMatchObject({ status: 'OFFLINE', progress: null });
  });

  test('OFFLINE after connect until the first info report', async () => {
    const p = await connected(printer());
    expect((await anycubic.getStatus(p)).status).toBe('OFFLINE');
  });

  const cases = [
    [{ state: 'free' }, 'IDLE'],
    [{ state: 'free', last_project: { state: 'finished' } }, 'FINISHED'],
    [{ state: 'free', last_project: { state: 'stoped' } }, 'STOPPED'],
    [{ state: 'free', last_project: { state: 'paused', pause: 1 } }, 'IDLE'],
    [{ state: 'busy', project: { state: 'preheating' } }, 'PRINTING'],
    [{ state: 'busy', project: { state: 'auto_leveling' } }, 'PRINTING'],
    [{ state: 'busy', project: { state: 'printing', pause: 0 } }, 'PRINTING'],
    [{ state: 'busy', project: { state: 'updated', pause: 1 } }, 'PAUSED'],
    [{ state: 'busy', project: { state: 'pausing' } }, 'PAUSED'],
    [{ state: 'busy', project: { state: 'paused' } }, 'PAUSED'],
    [{ state: 'busy', project: { state: 'resuming' } }, 'PRINTING'],
    [{ state: 'busy', project: { state: 'stopping' } }, 'STOPPED'],
    [{ state: 'busy', project: { state: 'finished' } }, 'FINISHED'],
    [{ state: 'busy' }, 'UNKNOWN'],
    [{ state: 'busy', project: { state: 'mystery' } }, 'UNKNOWN'],
  ];
  test.each(cases)('info %j maps to %s', (info, expected) => {
    const conn = _internal.newConn();
    conn.info = info;
    expect(_internal.mapState(conn)).toBe(expected);
  });

  test('a stop the printer made for a fault is ERROR, a user stop is STOPPED', () => {
    const conn = _internal.newConn();
    conn.info = { state: 'free', last_project: { state: 'stoped' } };
    conn.reason = { code: 10601, state: 'stoped' };
    expect(_internal.mapState(conn)).toBe('STOPPED');
    conn.reason = { code: 10120, state: 'stoped' };
    expect(_internal.mapState(conn)).toBe('ERROR');
  });

  test('progress from the print push, remain_time minutes to seconds', async () => {
    const p = await connected(printer());
    report('info', { state: 'busy', project: { state: 'printing', progress: 10, remain_time: 50, filename: '1712_part.gcode' } });
    report('print', { progress: 42, remain_time: 30, filename: '1712_part.gcode', taskid: '9' });
    expect(await anycubic.getStatus(p)).toEqual({ status: 'PRINTING', progress: 42, timeRemaining: 1800, currentFile: 'part.gcode' });
  });

  test('a reconnect drops the cached info: no stale FINISHED replay', async () => {
    const p = await connected(printer());
    report('info', { state: 'free', last_project: { state: 'finished' } });
    expect((await anycubic.getStatus(p)).status).toBe('FINISHED');
    handlers.close();
    handlers.connect();
    expect((await anycubic.getStatus(p)).status).toBe('OFFLINE');
  });
});

// ─── checkIfPrinting ─────────────────────────────────────────────────────────

describe('checkIfPrinting', () => {
  test('true for printing and paused, false otherwise and on error', async () => {
    const p = await connected(printer());
    report('info', { state: 'busy', project: { state: 'printing' } });
    expect(await anycubic.checkIfPrinting(p)).toBe(true);
    report('info', { state: 'busy', project: { state: 'paused' } });
    expect(await anycubic.checkIfPrinting(p)).toBe(true);
    report('info', { state: 'free', last_project: { state: 'finished' } });
    expect(await anycubic.checkIfPrinting(p)).toBe(false);
    expect(await anycubic.checkIfPrinting({ id: -5, name: 'x' })).toBe(false);
  });
});

// ─── Spools ──────────────────────────────────────────────────────────────────

describe('getAmsDetails', () => {
  test('ACE slots and the external spool in the Bambu display shape', async () => {
    const p = await connected(printer());
    report('info', { state: 'free' });
    report('multiColorBox', { multi_color_box: [{ id: 0, loaded_slot: 1, humidity: 30, slots: [
      { index: 0, status: 5, type: 'PLA', color: [255, 0, 0] },
      { index: 1, status: 5, type: 'PETG', color: [0, 0, 255] },
      { index: 2, status: 4, type: 'PLA', color: [0, 0, 0] },
    ] }] });
    report('extfilbox', { type: 'TPU', color: [1, 2, 3], loaded: 1, status_type: 3, current_status: 10 });
    const d = anycubic.getAmsDetails(p);
    expect(d.units[0].trays.slice(0, 3)).toEqual([
      expect.objectContaining({ slot: 0, loaded: true, type: 'PLA', color: '#FF0000', active: false }),
      expect.objectContaining({ slot: 1, loaded: true, type: 'PETG', color: '#0000FF', active: true }),
      expect.objectContaining({ slot: 2, loaded: false, type: null }),
    ]);
    expect(d.external).toMatchObject({ slot: -1, loaded: true, type: 'TPU', color: '#010203' });
  });

  test('external spool not reported yet: the manual material on the printer row, marked manual', async () => {
    const p = { ...(await connected(printer())), loaded_material: 'petg', loaded_color: '#112233' };
    report('info', { state: 'free' });
    expect(anycubic.getAmsDetails(p).external).toMatchObject({ slot: -1, loaded: true, type: 'PETG', color: '#112233', manual: true });
    report('extfilbox', { type: '', loaded: 0, status_type: -1, current_status: -1 }); // partial query answer
    expect(anycubic.getAmsDetails(p).external.manual).toBe(true);
    report('extfilbox', { type: 'PLA', color: [0, 0, 0], loaded: 1, status_type: 3, current_status: 10 });
    expect(anycubic.getAmsDetails(p).external).toMatchObject({ type: 'PLA', manual: false });
  });

  test('ams_settings: external spool, or file filament 1 from the chosen ACE slot', () => {
    expect(_internal.amsSettings(null, -1)).toEqual({ use_ams: false, ams_box_mapping: [] });
    const details = { units: [{ trays: [{ slot: 2, loaded: true, type: 'PLA', color: '#00FF00' }] }] };
    expect(_internal.amsSettings(details, 2)).toEqual({ use_ams: true, ams_box_mapping: [
      { paint_index: 0, ams_index: 2, paint_color: [0, 255, 0, 255], ams_color: [0, 255, 0, 255], material_type: 'PLA' }] });
    expect(() => _internal.amsSettings(details, 1)).toThrow(/no spool/);
  });
});

// ─── Upload & print ──────────────────────────────────────────────────────────

describe('uploadAndPrint', () => {
  const file = path.join(__dirname, '..', 'gcode', 'anycubic-test-1712_part.gcode');
  beforeAll(() => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, 'G28\nG1 X10\n'); });
  afterAll(() => { try { fs.unlinkSync(file); } catch (_) {} });

  function answerStart(code, state) {
    const start = published.find(m => m.topic === `${CMD}/print` && m.body.action === 'start');
    handlers.message(`${REPORT}/print/response`, Buffer.from(JSON.stringify({ type: 'print', action: 'start', code, state, data: {} })));
    return start;
  }

  test('uploads the documented multipart form, then starts the stored file once', async () => {
    const p = await connected(printer());
    report('info', { state: 'free' });
    const run = anycubic.uploadAndPrint(p, file, '1712_part.gcode', { amsSlot: -1 });
    await new Promise(r => setTimeout(r, 20));
    const start = answerStart(200, 'printing');
    await expect(run).resolves.toBeUndefined();

    const uploadCall = axios.post.mock.calls.find(c => c[0].includes('gcode_upload'));
    expect(uploadCall[0]).toBe('http://192.168.1.36:18910/gcode_upload?s=abc');
    const form = uploadCall[1];
    // form-data keeps the part headers as strings in _streams; the file part is a stream.
    expect(form._streams.join('')).toMatch(/name="filename"[\s\S]*part\.gcode/);
    expect(form._streams.join('')).toMatch(/name="gcode"; filename="part\.gcode"/);
    expect(uploadCall[2].headers['X-File-Length']).toBe(String(fs.statSync(file).size));

    expect(start.body.data).toMatchObject({ filename: 'part.gcode', filepath: '/', filetype: 1,
      ams_settings: { use_ams: false, ams_box_mapping: [] },
      task_settings: { auto_leveling: 0, vibration_compensation: 0, flow_calibration: 0 } });
    expect(start.body.data.taskid).toMatch(/^\d{9}$/);
    // Until the new job shows in info, the latched old state is not reported.
    report('info', { state: 'free', last_project: { state: 'finished' } });
    expect((await anycubic.getStatus(p)).status).toBe('PRINTING');
    report('info', { state: 'busy', project: { state: 'preheating', filename: 'part.gcode' } });
    expect((await anycubic.getStatus(p)).status).toBe('PRINTING');
  });

  test('busy answer (10101) throws UPLOAD_CONFLICT', async () => {
    const p = await connected(printer());
    report('info', { state: 'free' });
    const run = anycubic.uploadAndPrint(p, file, 'part.gcode', { amsSlot: -1 });
    await new Promise(r => setTimeout(r, 20));
    answerStart(10101);
    await expect(run).rejects.toMatchObject({ code: 'UPLOAD_CONFLICT' });
  });

  test('a busy printer is refused before any upload', async () => {
    const p = await connected(printer());
    report('info', { state: 'busy', project: { state: 'printing' } });
    await expect(anycubic.uploadAndPrint(p, file, 'part.gcode', {})).rejects.toMatchObject({ code: 'UPLOAD_CONFLICT' });
    expect(axios.post.mock.calls.some(c => c[0].includes('gcode_upload'))).toBe(false);
  });

  test('upload error code from the printer is surfaced', async () => {
    const p = await connected(printer());
    report('info', { state: 'free' });
    axios.post.mockImplementation(async () => ({ data: { code: 19010 } }));
    await expect(anycubic.uploadAndPrint(p, file, 'part.gcode', {})).rejects.toThrow(/free space/);
  });

  test('3MF name: the printer keeps the plate as <stem>.gcode', () => {
    expect(_internal.safeName('1712_Corona mercede.3mf')).toBe('Corona_mercede.3mf');
    expect(_internal.safeName('x.gcode')).toBe('x.gcode');
  });
});

// ─── Camera ──────────────────────────────────────────────────────────────────

describe('camera', () => {
  test('stopCapture, pause, startCapture; S1 default URL on the entered host', async () => {
    const p = await connected(printer());
    report('info', { state: 'free' });
    const run = anycubic.startCamera(p);
    await new Promise(r => setTimeout(r, 1100));
    handlers.message(`${REPORT}/video/report`, Buffer.from(JSON.stringify({ type: 'video', action: 'startCapture', data: null })));
    await expect(run).resolves.toBe('http://192.168.1.36:18088/flv');
    const video = published.filter(m => m.topic === `${CMD}/video`).map(m => m.body.action);
    expect(video).toEqual(['stopCapture', 'startCapture']);
  });

  test('a reported URL keeps its path and port, host replaced; non-http falls back', () => {
    const p = { ip: '10.0.0.9' };
    expect(_internal.streamUrlFor(p, 'http://192.168.1.36:18088/live/abc')).toBe('http://10.0.0.9:18088/live/abc');
    expect(_internal.streamUrlFor(p, 'rtsp://x/y')).toBe('http://10.0.0.9:18088/flv');
  });
});

// ─── Controls ────────────────────────────────────────────────────────────────

describe('cancelJob and sendControl', () => {
  test('stop carries the running task id', async () => {
    const p = await connected(printer());
    report('info', { state: 'busy', project: { state: 'printing', task_id: 555 } });
    await anycubic.cancelJob(p);
    const stop = published.find(m => m.body.action === 'stop');
    expect(stop.topic).toBe(`${CMD}/print`);
    expect(stop.body.data).toEqual({ taskid: '555' });
  });

  test('sendControl without a connection throws NOT_CONNECTED', () => {
    expect(() => anycubic.sendControl({ id: -9, name: 'x' }, 'pause')).toThrow(expect.objectContaining({ code: 'NOT_CONNECTED' }));
  });
});
