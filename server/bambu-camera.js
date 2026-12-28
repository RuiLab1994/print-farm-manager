// Bambu A1 / P1 built-in camera: JPEG frames over TLS on port 6000.
//
// Protocol reference: https://github.com/Doridian/OpenBambuAPI/blob/main/video.md
//   - TLS on {printer_ip}:6000 (self-signed Bambu certificate, same as MQTT/FTPS in
//     drivers/bambu.js, so certificate verification is off on purpose).
//   - On connect the client sends an 80-byte auth packet, integers little-endian:
//       0  u32 payload size 0x40 | 4  u32 type 0x3000 | 8  u32 flags 0 | 12 u32 0
//       16 32 bytes username "bblp", null padded | 48 32 bytes LAN access code, null padded
//   - The printer then sends frames: a 16-byte header (0 u32 payload size, 4 itrack,
//     8 flags, 12 zero) followed by `payload size` bytes of JPEG (FF D8 ... FF D9).
// X1 / H2 / P2S printers use RTSPS on port 322 instead; they are not handled here.
//
// Connection model: one shared connection per printer, opened on the first request
// and kept only while someone is looking. Every viewer reads the latest frame from
// the shared connection, so many open pages still cost the printer one session.
// No database access: callers pass the printer row.

const tls = require('tls');

const CAMERA_PORT = 6000;
// Close a camera nobody has asked for in this long. Must exceed the slowest client
// refresh interval (Fleet thumbnails refresh every 3 s) by a wide margin, so a
// page that is open never sees its camera torn down between two requests.
const IDLE_CLOSE_MS = 30000;
// How long a request waits for a frame before reporting the camera unavailable.
// The P1 series sends roughly one or two frames per second once connected.
const FRAME_WAIT_MS = 8000;
// A frame older than this is not served as "live"; the request waits for a new one.
const MAX_FRAME_AGE_MS = 5000;
// Wait before reconnecting after the printer drops the connection, so an offline
// printer is not hammered with TLS handshakes.
const RECONNECT_DELAY_MS = 5000;
// Sanity limit: a 1280x720 JPEG is around 100 KB; anything this large is a parse error.
const MAX_FRAME_BYTES = 4 * 1024 * 1024;
const SWEEP_INTERVAL_MS = 10000;

const cameras = new Map(); // printer.id -> camera state

function buildAuthPacket(accessCode) {
  const buf = Buffer.alloc(80);
  buf.writeUInt32LE(0x40, 0);
  buf.writeUInt32LE(0x3000, 4);
  buf.writeUInt32LE(0, 8);
  buf.writeUInt32LE(0, 12);
  buf.write('bblp', 16, 32, 'ascii');
  buf.write(String(accessCode || ''), 48, 32, 'ascii');
  return buf;
}

// Turns the byte stream into JPEG frames. Returns the frames completed by `chunk`.
function createFrameParser() {
  let pending = Buffer.alloc(0);
  return function push(chunk) {
    pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
    const frames = [];
    for (;;) {
      if (pending.length < 16) break;
      const size = pending.readUInt32LE(0);
      if (size === 0 || size > MAX_FRAME_BYTES) {
        const err = new Error(`invalid frame size ${size}`);
        err.code = 'BAD_FRAME';
        throw err;
      }
      if (pending.length < 16 + size) break;
      const jpeg = pending.subarray(16, 16 + size);
      pending = pending.subarray(16 + size);
      // Only complete JPEGs are kept (start FF D8, end FF D9).
      if (jpeg[0] === 0xff && jpeg[1] === 0xd8 && jpeg[size - 2] === 0xff && jpeg[size - 1] === 0xd9) {
        frames.push(Buffer.from(jpeg));
      }
    }
    return frames;
  };
}

function cameraKey(printer) {
  return `${printer.ip}|${printer.api_key}`;
}

function closeCamera(cam) {
  clearTimeout(cam.reconnectTimer);
  cam.closed = true;
  if (cam.socket) {
    cam.socket.removeAllListeners();
    cam.socket.on('error', () => {});
    cam.socket.destroy();
    cam.socket = null;
  }
  for (const w of cam.waiters) w.reject(new Error('camera closed'));
  cam.waiters.clear();
}

function connect(cam) {
  if (cam.closed) return;
  const [host, portPart] = cam.ip.split(':');
  const socket = tls.connect({
    host,
    port: Number(portPart) || CAMERA_PORT,
    rejectUnauthorized: false, // Bambu printers use a self-signed certificate (see drivers/bambu.js)
    timeout: FRAME_WAIT_MS,
  });
  cam.socket = socket;
  const parse = createFrameParser();

  socket.on('secureConnect', () => {
    socket.write(buildAuthPacket(cam.accessCode));
  });
  socket.on('data', chunk => {
    let frames;
    try {
      frames = parse(chunk);
    } catch (err) {
      cam.lastError = err.message;
      socket.destroy();
      return;
    }
    for (const jpeg of frames) {
      cam.latest = { jpeg, at: Date.now() };
      cam.lastError = null;
      for (const w of cam.waiters) w.resolve(jpeg);
      cam.waiters.clear();
    }
  });
  socket.on('timeout', () => {
    cam.lastError = 'no data from the camera';
    socket.destroy();
  });
  socket.on('error', err => {
    cam.lastError = err.code || err.message;
  });
  socket.on('close', () => {
    if (cam.socket === socket) cam.socket = null;
    if (cam.closed) return;
    for (const w of cam.waiters) w.reject(new Error(cam.lastError || 'connection closed'));
    cam.waiters.clear();
    cam.reconnectTimer = setTimeout(() => connect(cam), RECONNECT_DELAY_MS);
  });
}

function getCamera(printer) {
  let cam = cameras.get(printer.id);
  if (cam && cam.key !== cameraKey(printer)) {
    // IP or access code changed: drop the old session and start over.
    closeCamera(cam);
    cameras.delete(printer.id);
    cam = null;
  }
  if (!cam) {
    cam = {
      key: cameraKey(printer), ip: printer.ip, accessCode: printer.api_key,
      socket: null, latest: null, lastError: null, lastUse: Date.now(),
      waiters: new Set(), reconnectTimer: null, closed: false,
    };
    cameras.set(printer.id, cam);
    connect(cam);
  }
  cam.lastUse = Date.now();
  return cam;
}

// Resolves with the newest JPEG (a Buffer), or rejects with an Error whose message
// says why the camera is unavailable.
function getFrame(printer, { maxAgeMs = MAX_FRAME_AGE_MS, waitMs = FRAME_WAIT_MS } = {}) {
  const cam = getCamera(printer);
  if (cam.latest && Date.now() - cam.latest.at <= maxAgeMs) return Promise.resolve(cam.latest.jpeg);
  return new Promise((resolve, reject) => {
    const waiter = {
      resolve: jpeg => { clearTimeout(timer); resolve(jpeg); },
      reject: err => { clearTimeout(timer); reject(err); },
    };
    const timer = setTimeout(() => {
      cam.waiters.delete(waiter);
      reject(new Error(cam.lastError || 'no frame received'));
    }, waitMs);
    cam.waiters.add(waiter);
  });
}

function sweepIdle(now = Date.now()) {
  for (const [id, cam] of cameras) {
    if (cam.waiters.size === 0 && now - cam.lastUse > IDLE_CLOSE_MS) {
      closeCamera(cam);
      cameras.delete(id);
      console.log(`[camera] Closed idle camera for printer ${id}`);
    }
  }
}

const sweeper = setInterval(sweepIdle, SWEEP_INTERVAL_MS);
if (sweeper.unref) sweeper.unref();

function closeAll() {
  for (const cam of cameras.values()) closeCamera(cam);
  cameras.clear();
}

module.exports = {
  getFrame, sweepIdle, closeAll, buildAuthPacket, createFrameParser,
  _cameras: cameras, IDLE_CLOSE_MS,
};
