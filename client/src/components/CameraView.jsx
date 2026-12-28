import { useEffect, useRef, useState } from 'react';

// Live view of a Bambu A1/P1 built-in camera (fork feature, see docs/camera.md).
// Polls GET /api/printers/:id/camera/snapshot and swaps the image when a new frame
// arrives. The printer sends about one frame per second, so polling is as live as a
// stream would be, and the server shares one camera session between every viewer.
// Errors are shown passively in the frame, never as toasts (it is a background poll).
export default function CameraView({ printerId, intervalMs = 1000, compact = false }) {
  const [src, setSrc]     = useState(null);
  const [error, setError] = useState(null);
  const urlRef = useRef(null);

  useEffect(() => {
    let stopped = false;
    let timer = null;

    async function tick() {
      if (stopped) return;
      if (document.hidden) { timer = setTimeout(tick, intervalMs); return; }
      try {
        const res = await fetch(`/api/printers/${printerId}/camera/snapshot`, { cache: 'no-store' });
        if (!res.ok) {
          const body = await res.json().catch(() => ({}));
          if (!stopped) setError(body.error || `HTTP ${res.status}`);
        } else {
          const url = URL.createObjectURL(await res.blob());
          if (stopped) { URL.revokeObjectURL(url); return; }
          if (urlRef.current) URL.revokeObjectURL(urlRef.current);
          urlRef.current = url;
          setSrc(url);
          setError(null);
        }
      } catch (_) {
        if (!stopped) setError('Network error');
      }
      if (!stopped) timer = setTimeout(tick, intervalMs);
    }
    tick();

    return () => {
      stopped = true;
      clearTimeout(timer);
      if (urlRef.current) { URL.revokeObjectURL(urlRef.current); urlRef.current = null; }
    };
  }, [printerId, intervalMs]);

  return (
    <div style={{
      position: 'relative', width: '100%', aspectRatio: '16 / 9',
      background: '#0a0f1a', border: '1px solid #1e2433', borderRadius: compact ? 4 : 6,
      overflow: 'hidden',
    }}>
      {src && (
        <img
          src={src}
          alt="Printer camera"
          style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block', opacity: error ? 0.35 : 1 }}
        />
      )}
      {(!src || error) && (
        <div style={{
          position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center',
          padding: 8, textAlign: 'center', color: error ? '#fca5a5' : '#64748b', fontSize: compact ? 10 : 13,
        }}>
          {error || 'Connecting to camera…'}
        </div>
      )}
      {src && !error && !compact && (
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
