import { useEffect, useRef, useState } from 'react';

// Live view of an Anycubic camera (fork, docs/camera.md). The printer serves HTTP-FLV,
// which browsers do not play natively; the farm server relays it from
// GET /api/printers/:id/camera/stream (same origin, so it also works over Tailscale)
// and mpegts.js plays it through Media Source Extensions. mpegts.js is loaded only
// when this view mounts, so pages without an Anycubic camera do not download it.
// Errors are shown passively in the frame, never as toasts.
export default function FlvCameraView({ printerId, compact = false }) {
  const videoRef = useRef(null);
  const [error, setError] = useState(null);
  const [playing, setPlaying] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let player = null;
    let stopped = false;
    let retry = null;
    setError(null);
    setPlaying(false);

    import('mpegts.js').then(({ default: mpegts }) => {
      if (stopped) return;
      if (!mpegts.getFeatureList().mseLivePlayback) {
        setError('This browser cannot play the camera stream');
        return;
      }
      player = mpegts.createPlayer(
        { type: 'flv', isLive: true, hasAudio: false, url: `/api/printers/${printerId}/camera/stream` },
        { enableWorker: false, lazyLoad: false, liveBufferLatencyChasing: true, liveBufferLatencyMaxLatency: 3 },
      );
      player.on(mpegts.Events.ERROR, () => {
        if (stopped) return;
        setError('Camera not available');
        // The printer drops the stream from time to time: try again after a pause.
        retry = setTimeout(() => setAttempt(a => a + 1), 10000);
      });
      player.attachMediaElement(videoRef.current);
      player.load();
      const p = player.play();
      if (p && p.catch) p.catch(() => {});
    }).catch(() => { if (!stopped) setError('Camera player failed to load'); });

    return () => {
      stopped = true;
      clearTimeout(retry);
      if (player) { try { player.destroy(); } catch (_) {} }
    };
  }, [printerId, attempt]);

  return (
    <div style={{
      position: 'relative', width: '100%', aspectRatio: '16 / 9',
      background: '#0a0f1a', border: '1px solid #1e2433', borderRadius: compact ? 4 : 6,
      overflow: 'hidden',
    }}>
      <video
        ref={videoRef}
        muted
        playsInline
        autoPlay
        onPlaying={() => { setPlaying(true); setError(null); }}
        style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block', opacity: error ? 0.35 : 1 }}
      />
      {(!playing || error) && (
        <div style={{
          position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center',
          padding: 8, textAlign: 'center', color: error ? '#fca5a5' : '#64748b', fontSize: compact ? 10 : 13,
        }}>
          {error || 'Connecting to camera…'}
        </div>
      )}
      {playing && !error && !compact && (
        <span style={{
          position: 'absolute', top: 8, left: 8, background: '#7f1d1d', color: '#fca5a5',
          borderRadius: 4, padding: '1px 7px', fontSize: 11, fontWeight: 700, letterSpacing: '0.04em',
        }}>
          LIVE
        </span>
      )}
    </div>
  );
}
