// Tests for server/bambu-camera.js (Bambu A1/P1 JPEG camera on port 6000).
// The TLS transport is mocked; the wire format follows OpenBambuAPI video.md.

const { EventEmitter } = require('events');

jest.mock('tls', () => ({ connect: jest.fn() }));
const tls = require('tls');
const camera = require('../bambu-camera');

function jpeg(len = 20, fill = 0x11) {
  const b = Buffer.alloc(len, fill);
  b[0] = 0xff; b[1] = 0xd8; b[len - 2] = 0xff; b[len - 1] = 0xd9;
  return b;
}
function frame(payload) {
  const h = Buffer.alloc(16);
  h.writeUInt32LE(payload.length, 0);
  h.writeUInt32LE(0, 4);
  h.writeUInt32LE(1, 8);
  return Buffer.concat([h, payload]);
}
function fakeSocket() {
  const s = new EventEmitter();
  s.write = jest.fn();
  s.destroy = jest.fn(() => s.emit('close'));
  return s;
}

afterEach(() => { camera.closeAll(); tls.connect.mockReset(); });

describe('buildAuthPacket', () => {
  test('matches the documented 80-byte layout', () => {
    const p = camera.buildAuthPacket('12345678');
    expect(p.length).toBe(80);
    expect(p.readUInt32LE(0)).toBe(0x40);
    expect(p.readUInt32LE(4)).toBe(0x3000);
    expect(p.readUInt32LE(8)).toBe(0);
    expect(p.readUInt32LE(12)).toBe(0);
    expect(p.subarray(16, 48).toString('ascii').replace(/\0+$/, '')).toBe('bblp');
    expect(p.subarray(48, 80).toString('ascii').replace(/\0+$/, '')).toBe('12345678');
    expect(p[20]).toBe(0); // null padding after the username
  });
});

describe('createFrameParser', () => {
  test('reassembles a frame split across chunks', () => {
    const push = camera.createFrameParser();
    const f = frame(jpeg(100));
    expect(push(f.subarray(0, 10))).toEqual([]);
    expect(push(f.subarray(10, 60))).toEqual([]);
    const out = push(f.subarray(60));
    expect(out).toHaveLength(1);
    expect(out[0].equals(jpeg(100))).toBe(true);
  });

  test('returns several frames from one chunk and skips incomplete JPEGs', () => {
    const push = camera.createFrameParser();
    const bad = Buffer.alloc(20, 0x22); // no FF D8 / FF D9 markers
    const out = push(Buffer.concat([frame(jpeg(30)), frame(bad), frame(jpeg(40, 0x33))]));
    expect(out).toHaveLength(2);
    expect(out[1].length).toBe(40);
  });

  test('throws on an impossible frame size', () => {
    const push = camera.createFrameParser();
    const h = Buffer.alloc(16);
    h.writeUInt32LE(0xffffffff, 0);
    expect(() => push(h)).toThrow(/invalid frame size/);
  });
});

describe('getFrame', () => {
  const printer = { id: 7, ip: '192.168.1.50', api_key: 'abcd1234' };

  test('connects with TLS to port 6000, authenticates, and resolves with the first frame', async () => {
    const sock = fakeSocket();
    tls.connect.mockReturnValue(sock);
    const p = camera.getFrame(printer);
    expect(tls.connect).toHaveBeenCalledWith(expect.objectContaining({ host: '192.168.1.50', port: 6000, rejectUnauthorized: false }));
    sock.emit('secureConnect');
    expect(sock.write.mock.calls[0][0].equals(camera.buildAuthPacket('abcd1234'))).toBe(true);
    sock.emit('data', frame(jpeg(50)));
    await expect(p).resolves.toEqual(jpeg(50));
  });

  test('shares one connection between viewers and serves the cached frame', async () => {
    const sock = fakeSocket();
    tls.connect.mockReturnValue(sock);
    const a = camera.getFrame(printer);
    sock.emit('secureConnect');
    sock.emit('data', frame(jpeg(60)));
    await a;
    await expect(camera.getFrame(printer)).resolves.toEqual(jpeg(60));
    expect(tls.connect).toHaveBeenCalledTimes(1);
  });

  test('rejects with the reason when no frame arrives in time', async () => {
    const sock = fakeSocket();
    tls.connect.mockReturnValue(sock);
    const p = camera.getFrame(printer, { waitMs: 20 });
    sock.emit('error', Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }));
    await expect(p).rejects.toThrow('ECONNREFUSED');
  });

  test('reconnects when the access code changes', async () => {
    const s1 = fakeSocket(), s2 = fakeSocket();
    tls.connect.mockReturnValueOnce(s1).mockReturnValueOnce(s2);
    camera.getFrame(printer, { waitMs: 10 }).catch(() => {});
    camera.getFrame({ ...printer, api_key: 'newcode1' }, { waitMs: 10 }).catch(() => {});
    expect(tls.connect).toHaveBeenCalledTimes(2);
    expect(s1.destroy).toHaveBeenCalled();
  });

  test('sweepIdle closes cameras nobody asked for recently', async () => {
    const sock = fakeSocket();
    tls.connect.mockReturnValue(sock);
    const p = camera.getFrame(printer);
    sock.emit('secureConnect');
    sock.emit('data', frame(jpeg(30)));
    await p;
    camera.sweepIdle(Date.now() + camera.IDLE_CLOSE_MS + 1);
    expect(sock.destroy).toHaveBeenCalled();
    expect(camera._cameras.size).toBe(0);
  });
});
