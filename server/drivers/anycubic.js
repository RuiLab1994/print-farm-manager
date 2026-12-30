// Anycubic printer driver (fork): local LAN mode, HTTP handshake + MQTT over TLS + HTTP upload
// Implements the shared driver interface: getStatus, uploadAndPrint, cancelJob, checkIfPrinting
//
// Implemented from a community reverse-engineered protocol, NOT from official docs:
// Anycubic publishes no local API. Source: github.com/chrisfore/anycubic_ha_local
// (research/PROTOCOL-VALIDATED.md and anycubic_local/*.py), validated by its author on a
// Kobra S1 Max (firmware 2.6.9.6). Not yet validated on hardware in this farm.
//
// Prerequisites on the printer:
//   Settings > Network > LAN mode: ON. LAN mode disconnects the Anycubic cloud app and turns
//   off the printer's AI spaghetti detection. In cloud mode /info says ctrlType "cloud" and
//   this driver stays OFFLINE.
//
// Credentials stored in DB:
//   printer.ip only. No access code: the printer hands out its MQTT login in the handshake.
//
// Connection model (persistent, like bambu.js):
//   1. GET  http://IP:18910/info            -> token, ctrlInfoUrl, modelId, fileUploadurl
//   2. POST ctrlInfoUrl (same host), signed: sign = md5(md5(token[0..16]) + ts + nonce)
//      -> data.info, AES-128-CBC, key token[16..32], IV data.token (16 bytes), PKCS7
//      -> { broker "mqtts://host:port", username, password, deviceId }
//   3. MQTT over TLS (self-signed, so rejectUnauthorized false), subscribe to
//      anycubic/anycubicCloud/v1/printer/public/{modelId}/{deviceId}/#
//      and publish queries/commands to .../v1/web/printer/{modelId}/{deviceId}/{type}.
//   Status is served from the cached reports. OFFLINE until the first `info` report after
//   each (re)connect, so a reconnect never replays a stale FINISHED from cache.
//
// Status sources: `info` carries the lifecycle (state free/busy, project.state) but can
// arrive only every 30 s or slower, so it is queried on every poll. `print` pushes progress
// during a job, and in its envelope the code of a pause or stop (10601 = stopped by user).
//
// Protocol reference: https://github.com/chrisfore/anycubic_ha_local

const mqtt     = require('mqtt');
const axios    = require('axios');
const FormData = require('form-data');
const crypto   = require('crypto');
const fs       = require('fs');
const path     = require('path');
const zip      = require('../zip-reader');

const INFO_PORT   = 18910;
const PREFIX      = 'anycubic/anycubicCloud/v1';
const HTTP_TIMEOUT_MS = 8000;
const UPLOAD_TIMEOUT_MS = 10 * 60 * 1000;

// Queries sent on each poll. `info` is the only lifecycle source and is pushed slowly
// (minutes apart when no slicer is connected), so it is asked for at most this often.
// Must stay below the poller's 15 s interval so every poll sees a fresh answer.
const QUERY_EVERY_MS = 10000;

// After this long without a connection the cached MQTT login is thrown away and the
// handshake runs again: the printer may hand out a new login after a reboot. Must exceed
// mqtt.js reconnectPeriod (5 s) several times over so a short Wi-Fi blip just reconnects.
const REHANDSHAKE_AFTER_MS = 60000;

// Waiting for the printer's answer to print/start (community: START_REPLY_TIMEOUT 10 s).
const START_REPLY_MS = 10000;
// A start the printer took (code 200) but whose job info does not show yet: a large 3MF
// takes a while to unpack. Until a busy `info` shows the job, the printer is reported
// PRINTING, never the previous job's latched FINISHED. Past this, UNKNOWN (held for the
// operator) instead of guessing.
const START_SETTLE_MS = 10 * 60 * 1000;

const START_ACCEPTED = 200;
const START_BUSY     = 10101;
const STOPPED_BY_USER = 10601;
const NO_TASK_ID = '-1';

const JOB_RUNNING = new Set(['preheating', 'auto_leveling', 'vibrating', 'flow_calibrating',
  'printing', 'resuming', 'resumed', 'updated']);
const JOB_PAUSED  = new Set(['pausing', 'paused']);
const JOB_STOPPED = new Set(['stopping', 'stoped', 'stopped']);

const UPLOAD_ERRORS = {
  19001: 'the printer refused the upload', 19002: 'the printer refused the upload',
  19003: 'the printer refused the upload', 19004: 'the printer refused the upload',
  19005: 'the printer did not understand the upload', 19006: 'the printer did not understand the upload',
  19007: 'the printer refused the file name or type', 19008: 'the printer could not save the file',
  19009: 'the printer could not save the file', 19010: 'not enough free space on the printer',
  19011: 'the printer rejected the 3MF file',
};

// printer.id -> connection state
const connections = new Map();

// ─── Handshake (pure helpers exported for tests) ──────────────────────────────

function md5hex(s) { return crypto.createHash('md5').update(s).digest('hex'); }

function sign(token, ts, nonce) {
  return md5hex(md5hex(token.slice(0, 16)) + String(ts) + nonce);
}

function randomChars(n, alphabet) {
  let out = '';
  for (let i = 0; i < n; i++) out += alphabet[crypto.randomInt(alphabet.length)];
  return out;
}

function decryptCtrl(infoB64, token, localToken) {
  const key = Buffer.from(token.slice(16, 32), 'utf8');
  const iv = Buffer.alloc(16);
  Buffer.from(localToken, 'utf8').copy(iv, 0, 0, 16);
  const decipher = crypto.createDecipheriv('aes-128-cbc', key, iv);
  const plain = Buffer.concat([decipher.update(Buffer.from(infoB64, 'base64')), decipher.final()]);
  return JSON.parse(plain.toString('utf8'));
}

// A URL the printer supplied, moved onto the host the operator entered (the printer gives
// its own address, and this keeps any other device from steering us elsewhere). No port in
// the supplied URL means port 18910, not 80: port 80 on these printers is another service.
function onHost(ip, supplied) {
  const u = new URL(supplied);
  const port = u.port || String(INFO_PORT);
  return `http://${ip}:${port}${u.pathname}${u.search}`;
}

async function fetchInfo(ip) {
  const res = await axios.get(`http://${ip}:${INFO_PORT}/info`, { timeout: HTTP_TIMEOUT_MS, maxRedirects: 0 });
  const info = res.data;
  if (!info || typeof info !== 'object' || typeof info.token !== 'string') {
    throw new Error('the device did not answer /info like an Anycubic printer');
  }
  if (info.ctrlType === 'cloud') {
    const err = new Error('printer is in cloud mode: turn on LAN mode on the printer');
    err.code = 'CLOUD_MODE';
    throw err;
  }
  return info;
}

async function handshake(ip) {
  const info = await fetchInfo(ip);
  const ts = Date.now();
  const nonce = randomChars(6, 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789');
  const did = randomChars(32, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789');
  const qs = new URLSearchParams({ ts: String(ts), nonce, sign: sign(info.token, ts, nonce), did }).toString();
  const base = onHost(ip, info.ctrlInfoUrl);
  const url = base + (base.includes('?') ? '&' : '?') + qs;
  const res = await axios.post(url, null, { timeout: HTTP_TIMEOUT_MS, maxRedirects: 0 });
  const ctrl = res.data;
  if (!ctrl || ctrl.code !== 200 || typeof ctrl.data?.info !== 'string' || typeof ctrl.data?.token !== 'string') {
    throw new Error(`the printer refused the LAN handshake (code ${ctrl?.code ?? 'none'})`);
  }
  const sealed = decryptCtrl(ctrl.data.info, info.token, ctrl.data.token);
  const m = /^mqtts?:\/\/([^:/]+):(\d+)/.exec(sealed?.broker || '');
  if (!m || !sealed.username || !sealed.password || !sealed.deviceId) {
    throw new Error('the LAN handshake answer has no MQTT login');
  }
  return {
    modelId: String(info.modelId), deviceId: String(sealed.deviceId),
    username: sealed.username, password: sealed.password,
    brokerPort: parseInt(m[2], 10), modelName: info.modelName || null,
  };
}

// ─── Connection ───────────────────────────────────────────────────────────────

function newConn() {
  return {
    client: null, hs: null, connecting: null, connected: false, lastSeen: 0, downSince: null,
    info: null,          // last `info` report data since the current connect
    progress: null,      // last `print` progress push { progress, remain_time, filename, taskid }
    reason: null,        // last pause/stop envelope { code, state }
    boxes: null,         // last multiColorBox data
    extSpool: null,      // last extfilbox data
    lastQuery: 0,
    pendingStart: null,  // { filename, at, accepted } after a start was sent
    startWaiter: null,
    videoWaiter: null,
    videoUrl: null,
  };
}

function getConn(printer) {
  let conn = connections.get(printer.id);
  if (!conn) { conn = newConn(); connections.set(printer.id, conn); }
  return conn;
}

function queryTopic(conn, type) {
  return `${PREFIX}/web/printer/${conn.hs.modelId}/${conn.hs.deviceId}/${type}`;
}

function publish(conn, type, action, data = null) {
  const body = { type, action, timestamp: Date.now(), msgid: crypto.randomUUID(), data };
  conn.client.publish(queryTopic(conn, type), JSON.stringify(body));
  return body;
}

function sendQueries(conn) {
  if (!conn.connected) return;
  conn.lastQuery = Date.now();
  publish(conn, 'info', 'query');
  publish(conn, 'multiColorBox', 'getInfo');
}

function onMessage(conn, printer, topic, raw) {
  let obj;
  try { obj = JSON.parse(raw.toString()); } catch (_) { return; }
  if (!obj || typeof obj !== 'object') return;
  conn.lastSeen = Date.now();
  const type = obj.type || String(topic).split('/').pop();
  const data = obj.data && typeof obj.data === 'object' ? obj.data : {};

  if (type === 'info') {
    conn.info = data;
    if (data.state !== 'free' && data.project) conn.pendingStart = null; // the new job shows
  } else if (type === 'print') {
    if (obj.action === 'start' && typeof obj.code === 'number' && conn.startWaiter) {
      conn.startWaiter(obj);
    }
    if ('progress' in data) conn.progress = { ...data, at: Date.now() };
    const phase = obj.state;
    if (typeof obj.code === 'number' && obj.code !== 200 && (JOB_PAUSED.has(phase) || JOB_STOPPED.has(phase))) {
      conn.reason = { code: obj.code, state: phase };
    }
  } else if (type === 'video') {
    if (obj.action === 'startCapture') {
      // S1-family firmware answers with data null; newer firmware gives a tokenized URL.
      if (typeof data.url === 'string') conn.videoUrl = data.url;
      if (conn.videoWaiter) conn.videoWaiter();
    }
  } else if (type === 'multiColorBox') {
    if (Array.isArray(data.multi_color_box)) conn.boxes = data.multi_color_box;
  } else if (type === 'extfilbox') {
    // A query answer is partial (-1 statuses, loaded 0): keep the material, not "empty".
    const partial = data.status_type === -1 && data.current_status === -1;
    if (partial && !data.type) return; // says nothing: keep what we had (or the manual setting)
    conn.extSpool = { type: data.type || null, color: data.color || null,
      loaded: partial ? (conn.extSpool?.loaded ?? null) : !!data.loaded };
  }
}

function connect(printer, conn) {
  if (conn.connecting || conn.client) return;
  conn.connecting = (async () => {
    try {
      conn.hs = await handshake(printer.ip);
    } catch (err) {
      console.warn(`[anycubic] ${printer.name}: handshake failed (${err.message})`);
      conn.hs = null;
      return;
    } finally {
      conn.connecting = null;
    }
    if (connections.get(printer.id) !== conn) return; // dropped while handshaking
    const client = mqtt.connect(`mqtts://${printer.ip}:${conn.hs.brokerPort}`, {
      username: conn.hs.username,
      password: conn.hs.password,
      clientId: 'pfm_' + crypto.randomBytes(6).toString('hex'),
      clean: true,
      rejectUnauthorized: false, // the printer's broker uses a self-signed certificate
      reconnectPeriod: 5000,
      connectTimeout: 10000,
    });
    conn.client = client;
    client.on('connect', () => {
      conn.connected = true;
      conn.downSince = null;
      conn.info = null; // never serve a report from before this connect
      client.subscribe(`${PREFIX}/printer/public/${conn.hs.modelId}/${conn.hs.deviceId}/#`);
      sendQueries(conn);
      publish(conn, 'extfilbox', 'reportInfo');
      console.log(`[anycubic] ${printer.name}: connected (${conn.hs.modelName || conn.hs.modelId})`);
    });
    client.on('message', (topic, msg) => onMessage(conn, printer, topic, msg));
    const down = () => {
      if (conn.connected) console.warn(`[anycubic] ${printer.name}: disconnected`);
      conn.connected = false;
      conn.info = null;
      if (conn.downSince == null) conn.downSince = Date.now();
    };
    client.on('close', down);
    client.on('offline', down);
    client.on('error', err => console.warn(`[anycubic] ${printer.name}: MQTT error ${err.message}`));
  })();
}

function dropConnection(printerId) {
  const conn = connections.get(printerId);
  if (!conn) return;
  connections.delete(printerId);
  try { conn.client?.end(true); } catch (_) {}
}

function ensureConnection(printer) {
  let conn = getConn(printer);
  if (conn.client && !conn.connected && conn.downSince && Date.now() - conn.downSince > REHANDSHAKE_AFTER_MS) {
    // Long outage: the login may be stale after a printer reboot. Start over.
    dropConnection(printer.id);
    conn = getConn(printer);
  }
  if (!conn.client && !conn.connecting) connect(printer, conn);
  return conn;
}

// ─── Status ───────────────────────────────────────────────────────────────────

const OFFLINE = { status: 'OFFLINE', progress: null, timeRemaining: null, currentFile: null };

function baseName(name) {
  return name ? String(name).split(/[\\/]/).pop() : null;
}

// Maps the cached reports to a canonical status. Pure, exported for tests.
function mapState(conn, now = Date.now()) {
  const info = conn.info;
  if (!info) return 'OFFLINE';
  const busy = info.state !== 'free';
  const proj = info.project || null;

  if (conn.pendingStart?.accepted && !(busy && proj)) {
    return now - conn.pendingStart.at < START_SETTLE_MS ? 'PRINTING' : 'UNKNOWN';
  }

  if (busy && proj) {
    const s = proj.state;
    if (JOB_PAUSED.has(s)) return 'PAUSED';
    if (JOB_RUNNING.has(s)) return proj.pause === 1 ? 'PAUSED' : 'PRINTING';
    if (JOB_STOPPED.has(s)) return stopKind(conn);
    if (s === 'finished') return 'FINISHED';
    return 'UNKNOWN';
  }
  if (busy) return 'UNKNOWN'; // busy with no job: drying, loading filament

  // Free. The last job's outcome stays latched until the next job, like Bambu's FINISH.
  const last = info.last_project || null;
  const s = last?.state;
  if (s === 'finished') return 'FINISHED';
  if (JOB_STOPPED.has(s)) return stopKind(conn);
  return 'IDLE';
}

// A stop the printer made for a fault is ERROR; one asked for by a person, or one whose
// reason we did not see (cold start), is STOPPED: the operator decides either way.
function stopKind(conn) {
  const r = conn.reason;
  if (r && JOB_STOPPED.has(r.state) && r.code !== STOPPED_BY_USER) return 'ERROR';
  return 'STOPPED';
}

async function getStatus(printer) {
  try {
    if (!printer.ip) return OFFLINE;
    const conn = ensureConnection(printer);
    if (conn.connected && Date.now() - conn.lastQuery >= QUERY_EVERY_MS) sendQueries(conn);
    if (!conn.connected) return OFFLINE;
    const status = mapState(conn);
    if (status === 'OFFLINE') return OFFLINE;
    if (status === 'UNKNOWN') {
      console.warn(`[anycubic] ${printer.name}: unmapped state ${conn.info?.state}/${conn.info?.project?.state}`);
    }
    const active = status === 'PRINTING' || status === 'PAUSED';
    const proj = conn.info?.project || {};
    const push = conn.progress;
    const fresh = push && proj.filename && push.filename === proj.filename ? push : null;
    const progress = active ? (fresh?.progress ?? proj.progress ?? null) : null;
    // Anycubic reports remain_time in minutes.
    const remain = active ? (fresh?.remain_time ?? proj.remain_time ?? null) : null;
    const name = active ? baseName(proj.filename || conn.pendingStart?.filename) : null;
    return {
      status,
      progress,
      timeRemaining: remain != null ? remain * 60 : null,
      currentFile: name ? name.replace(/^\d+_/, '') : null,
    };
  } catch (err) {
    console.warn(`[anycubic] ${printer.name}: getStatus error ${err.message}`);
    return OFFLINE;
  }
}

async function checkIfPrinting(printer) {
  try {
    const conn = connections.get(printer.id);
    if (!conn?.connected || !conn.info) return false;
    const s = conn.info.project?.state;
    return conn.info.state !== 'free' && !!conn.info.project && (JOB_RUNNING.has(s) || JOB_PAUSED.has(s));
  } catch (_) {
    return false;
  }
}

// ─── Spools ───────────────────────────────────────────────────────────────────

function rgbHex(c) {
  if (!Array.isArray(c) || c.length < 3) return null;
  return '#' + c.slice(0, 3).map(v => Number(v).toString(16).padStart(2, '0')).join('').toUpperCase();
}

// Same shape as bambu.getAmsDetails: ACE slots are units[0].trays (slot 0-3), the
// external spool is slot -1. Only the printer's primary ACE unit is used.
// The external spool is reported only on its own `extfilbox` topic, often only when it
// changes. Until the printer has said anything about it, the spool shows what the
// operator set on the printer row (loaded_material / loaded_color), marked manual, so
// the material check can still match jobs. A report from the printer always wins.
function getAmsDetails(printer) {
  const conn = connections.get(printer.id);
  if (!conn?.connected || !conn.info) return null;
  const units = [];
  const box = (conn.boxes || []).find(b => Number(b.id) >= 0) || (conn.boxes || [])[0];
  if (box) {
    const trays = [];
    for (let i = 0; i < 4; i++) {
      const s = (box.slots || []).find(x => Number(x.index) === i) || {};
      const loaded = s.status === 5 && !!s.type; // 5 = ready, 4 = no spool
      trays.push({
        slot: i, tray: i, loaded,
        type: loaded ? s.type : null, name: null, preset: null,
        color: loaded ? rgbHex(s.color) : null,
        remain: loaded && Number.isFinite(s.consumables_percent) ? s.consumables_percent : null,
        active: Number(box.loaded_slot) === i,
      });
    }
    units.push({ id: Number(box.id) || 0, humidity: box.humidity ?? null, trays });
  }
  const ext = conn.extSpool;
  let external;
  if (ext) {
    const loaded = !!ext.type && ext.loaded !== false;
    external = { slot: -1, loaded, type: loaded ? ext.type : null, name: null,
      color: loaded ? rgbHex(ext.color) : null, remain: null, active: false, manual: false };
  } else {
    const type = printer.loaded_material ? String(printer.loaded_material).trim().toUpperCase() : null;
    const color = /^#[0-9a-f]{6}$/i.test(printer.loaded_color || '') ? printer.loaded_color.toUpperCase() : null;
    external = { slot: -1, loaded: !!type, type, name: null, color, remain: null, active: false, manual: true };
  }
  return { units, external };
}

function rgba(hex) {
  const m = /^#?([0-9a-f]{6})/i.exec(hex || '');
  const v = m ? m[1] : 'FFFFFF';
  return [0, 2, 4].map(i => parseInt(v.slice(i, i + 2), 16)).concat(255);
}

// ams_settings for a single-filament file: the external spool, or file filament 1 fed
// from the chosen ACE slot (paint_index 0 -> ams_index slot).
function amsSettings(details, amsSlot) {
  if (amsSlot == null || amsSlot < 0) return { use_ams: false, ams_box_mapping: [] };
  const tray = details?.units?.[0]?.trays?.find(t => t.slot === amsSlot);
  if (!tray?.loaded) throw new Error(`ACE slot ${amsSlot + 1} reports no spool`);
  const color = rgba(tray.color);
  return {
    use_ams: true,
    ams_box_mapping: [{ paint_index: 0, ams_index: amsSlot, paint_color: color, ams_color: color, material_type: tray.type }],
  };
}

// ─── Upload & print ───────────────────────────────────────────────────────────

// Printer-side names: plain ASCII without quotes or spaces (community: names are sent
// as they are, not percent-encoded).
function safeName(filename) {
  const ext = path.extname(filename).toLowerCase();
  const stem = path.basename(filename, path.extname(filename)).replace(/^\d+_/, '')
    .normalize('NFKD').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^[._]+/, '').slice(0, 80) || 'print';
  return stem + (ext === '.3mf' ? '.3mf' : '.gcode');
}

// What the printer keeps: a 3MF is unpacked and its plate kept as "<stem>.gcode".
// The start names that file with its size and md5 (the printer does not check the md5).
function plateFacts(fullPath, sentName) {
  const buf = fs.readFileSync(fullPath);
  if (sentName.endsWith('.3mf')) {
    let plate = null;
    try { plate = zip.readEntry(buf, 'Metadata/plate_1.gcode', 1024 * 1024 * 1024); } catch (_) { plate = null; }
    const stored = sentName.slice(0, -4) + '.gcode';
    const body = plate || buf;
    return { stored, size: body.length, md5: md5hex(body), total: buf.length };
  }
  return { stored: sentName, size: buf.length, md5: md5hex(buf), total: buf.length };
}

function waitForStartReply(conn) {
  return new Promise(resolve => {
    const timer = setTimeout(() => { conn.startWaiter = null; resolve(null); }, START_REPLY_MS);
    conn.startWaiter = (env) => { clearTimeout(timer); conn.startWaiter = null; resolve(env); };
  });
}

async function uploadAndPrint(printer, gcodeFullPath, filename, options = {}) {
  const conn = connections.get(printer.id);
  if (!conn?.connected || !conn.info) throw new Error('printer not connected');

  // A start already sent and not yet settled is never sent again: a second start on this
  // firmware overwrites the record of the job that is running (community finding).
  if (conn.pendingStart && Date.now() - conn.pendingStart.at < START_SETTLE_MS) {
    const err = new Error('a print start is already pending on this printer');
    err.code = 'UPLOAD_CONFLICT';
    throw err;
  }
  if (conn.info.state !== 'free') {
    const err = new Error('printer is busy');
    err.code = 'UPLOAD_CONFLICT';
    throw err;
  }

  const ams_settings = amsSettings(getAmsDetails(printer), options.amsSlot);
  const name = safeName(filename || path.basename(gcodeFullPath));
  const facts = plateFacts(gcodeFullPath, name);

  // Upload. The URL comes fresh from /info each time and is moved onto printer.ip.
  const info = await fetchInfo(printer.ip);
  if (!info.fileUploadurl) throw new Error('printer did not give an upload address');
  const form = new FormData();
  form.append('filename', name);
  form.append('gcode', fs.createReadStream(gcodeFullPath), { filename: name, contentType: 'application/octet-stream', knownLength: facts.total });
  const res = await axios.post(onHost(printer.ip, info.fileUploadurl), form, {
    headers: { ...form.getHeaders(), 'X-File-Length': String(facts.total) },
    maxBodyLength: Infinity, maxContentLength: Infinity, maxRedirects: 0, timeout: UPLOAD_TIMEOUT_MS,
  });
  const code = res.data?.code;
  if (UPLOAD_ERRORS[code]) throw new Error(`upload failed: ${UPLOAD_ERRORS[code]} (${code})`);
  const kept = typeof res.data?.data?.gcode === 'string' ? res.data.data.gcode : null;
  const stored = kept && kept.toLowerCase().endsWith('.gcode') ? baseName(kept) : facts.stored;

  // Start, sent once.
  const taskid = String(100000000 + crypto.randomInt(900000000));
  const reply = waitForStartReply(conn);
  conn.pendingStart = { filename: stored, at: Date.now(), accepted: false };
  publish(conn, 'print', 'start', {
    taskid, filename: stored, filepath: '/', filetype: 1, filesize: facts.size, md5: facts.md5,
    ams_settings,
    task_settings: { auto_leveling: 0, vibration_compensation: 0, flow_calibration: 0,
      timelapse: { status: 0 }, ai_settings: { status: 0 } },
  });
  const answer = await reply;
  if (answer && answer.code === START_ACCEPTED) {
    if (conn.pendingStart) conn.pendingStart.accepted = true;
    console.log(`[anycubic] ${printer.name}: started ${stored}`);
    return;
  }
  if (answer && answer.code === START_BUSY) {
    conn.pendingStart = null;
    const err = new Error('printer says a previous task is still active (10101)');
    err.code = 'UPLOAD_CONFLICT';
    throw err;
  }
  if (answer) {
    conn.pendingStart = null;
    throw new Error(`printer refused the print start (code ${answer.code})`);
  }
  // No answer: pendingStart stays, so no retry sends a second start. checkIfPrinting
  // recovers the job if it appears; otherwise the scheduler holds the printer.
  throw new Error('printer did not answer the print start');
}

async function cancelJob(printer) {
  try {
    const conn = connections.get(printer.id);
    if (!conn?.connected) { console.warn(`[anycubic] ${printer.name}: cancel skipped, not connected`); return; }
    const task = conn.info?.project?.task_id;
    publish(conn, 'print', 'stop', { taskid: task != null && String(task) !== '' ? String(task) : NO_TASK_ID });
    console.log(`[anycubic] ${printer.name}: stop sent`);
  } catch (err) {
    console.warn(`[anycubic] ${printer.name}: cancel failed ${err.message}`);
  }
}

// ─── Camera ───────────────────────────────────────────────────────────────────

// Starts the printer's camera the way the Anycubic slicer does (community: stopCapture,
// 1 s pause, startCapture, wait up to 4 s for the video answer) and returns the HTTP-FLV
// stream URL on printer.ip: the URL from the answer if the firmware gave one, else the
// info report's urls.rtspUrl if it is http(s), else the S1-family default :18088/flv.
// Note: starting capture also turns the chamber light on (community finding).
const VIDEO_KICK_DELAY_MS = 1000;
const VIDEO_REPLY_MS = 4000;

function streamUrlFor(printer, reported) {
  try {
    const u = new URL(reported);
    if (u.protocol === 'http:' || u.protocol === 'https:') {
      return `http://${printer.ip}${u.port ? ':' + u.port : ''}${u.pathname}${u.search}`;
    }
  } catch (_) {}
  return `http://${printer.ip}:18088/flv`;
}

async function startCamera(printer) {
  const conn = connections.get(printer.id);
  if (!conn?.connected) {
    const err = new Error('printer not connected');
    err.code = 'NOT_CONNECTED';
    throw err;
  }
  conn.videoUrl = null;
  publish(conn, 'video', 'stopCapture');
  await new Promise(r => setTimeout(r, VIDEO_KICK_DELAY_MS));
  const answered = new Promise(resolve => {
    const timer = setTimeout(() => { conn.videoWaiter = null; resolve(); }, VIDEO_REPLY_MS);
    conn.videoWaiter = () => { clearTimeout(timer); conn.videoWaiter = null; resolve(); };
  });
  publish(conn, 'video', 'startCapture');
  await answered;
  return streamUrlFor(printer, conn.videoUrl || conn.info?.urls?.rtspUrl || '');
}

function stopCamera(printer) {
  const conn = connections.get(printer.id);
  if (!conn?.connected) return;
  try { publish(conn, 'video', 'stopCapture'); } catch (_) {}
}

// ─── Live controls (same contract as bambu.js) ────────────────────────────────

function num(v) { const n = Number(v); return v == null || Number.isNaN(n) ? null : n; }

function getTelemetry(printer) {
  const conn = connections.get(printer.id);
  const info = conn?.info;
  if (!info) return null;
  const t = info.temp || {};
  const proj = info.project || {};
  return {
    connected: !!conn.connected,
    nozzle: { temp: num(t.curr_nozzle_temp), target: num(t.target_nozzle_temp) },
    bed:    { temp: num(t.curr_hotbed_temp), target: num(t.target_hotbed_temp) },
    chamber: num(t.curr_chamber_temp),
    fans: { part: num(info.fan_speed_pct), aux: num(info.aux_fan_speed_pct), chamber: null },
    layer: num(proj.curr_layer), totalLayers: num(proj.total_layers),
    speedLevel: null, speedPercent: null, wifiDbm: null, light: null,
    gcodeState: proj.state || info.state || null,
  };
}

function sendControl(printer, action) {
  const conn = connections.get(printer.id);
  if (!conn?.connected) {
    const err = new Error('printer not connected');
    err.code = 'NOT_CONNECTED';
    throw err;
  }
  const task = conn.info?.project?.task_id;
  const taskid = task != null && String(task) !== '' ? String(task) : NO_TASK_ID;
  if (action === 'pause' || action === 'resume' || action === 'stop') {
    publish(conn, 'print', action, { taskid });
  } else if (action === 'light_on' || action === 'light_off') {
    publish(conn, 'light', 'control', { type: 2, status: action === 'light_on' ? 1 : 0, brightness: action === 'light_on' ? 100 : 0 });
  } else {
    throw new Error(`unknown action ${action}`);
  }
  console.log(`[anycubic] ${printer.name}: ${action} sent`);
}

module.exports = {
  getStatus, uploadAndPrint, cancelJob, checkIfPrinting, getAmsDetails, getTelemetry, sendControl, dropConnection,
  startCamera, stopCamera,
  // for tests
  _internal: { streamUrlFor, sign, decryptCtrl, onHost, mapState, amsSettings, safeName, handshake, connections, newConn, onMessage },
};
