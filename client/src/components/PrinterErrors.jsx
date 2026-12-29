import { useEffect, useState } from 'react';

// Errors a printer is reporting now (fork feature, see docs/printer-errors.md): Bambu
// HMS codes and print_error, with the explanation from Bambu's own error database.
// `errors` is the `errors` field of GET /api/printers or GET /api/printers/:id/errors.

const LEVEL_STYLE = {
  fatal:   { bg: '#450a0a', border: '#7f1d1d', text: '#fca5a5', label: 'FATAL' },
  serious: { bg: '#450a0a', border: '#7f1d1d', text: '#fca5a5', label: 'ERROR' },
  common:  { bg: '#422006', border: '#78350f', text: '#fcd34d', label: 'WARNING' },
  info:    { bg: '#0c1a2e', border: '#1e3a5f', text: '#93c5fd', label: 'INFO' },
  unknown: { bg: '#1e2433', border: '#2d3748', text: '#e2e8f0', label: 'ERROR' },
};

export default function PrinterErrors({ errors, compact = false }) {
  if (!errors || errors.length === 0) return null;
  const shown = compact ? errors.slice(0, 1) : errors;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: compact ? 4 : 8 }}>
      {shown.map(e => {
        const st = LEVEL_STYLE[e.level] || LEVEL_STYLE.unknown;
        return (
          <div key={e.kind + e.key} style={{
            background: st.bg, border: `1px solid ${st.border}`, borderRadius: 6,
            padding: compact ? '5px 8px' : '10px 12px', color: st.text, fontSize: compact ? 11 : 13, lineHeight: 1.4,
          }}>
            <div style={{ display: 'flex', gap: 8, alignItems: 'baseline', flexWrap: 'wrap' }}>
              <span style={{ fontWeight: 800, fontSize: compact ? 10 : 11, letterSpacing: '0.04em' }}>{st.label}</span>
              <span style={{ fontFamily: 'monospace', fontSize: compact ? 10 : 12, opacity: 0.85 }}>{e.code}</span>
            </div>
            <div style={{ marginTop: 3, color: '#f1f5f9', ...(compact && { display: '-webkit-box', WebkitLineClamp: 3, WebkitBoxOrient: 'vertical', overflow: 'hidden' }) }}>
              {e.message || e.message_en || 'Unknown code: look it up on the printer screen or in Bambu Studio.'}
            </div>
            {!compact && e.url && (
              <a href={e.url} target="_blank" rel="noreferrer" style={{ display: 'inline-block', marginTop: 6, color: '#93c5fd', fontSize: 12 }}>
                Bambu guide for this error ↗
              </a>
            )}
          </div>
        );
      })}
      {compact && errors.length > 1 && (
        <div style={{ fontSize: 10, color: '#fca5a5' }}>+{errors.length - 1} more: open the printer</div>
      )}
    </div>
  );
}

// Self-refreshing panel for the printer page; polls every 10 s, errors swallowed.
export function PrinterErrorsPanel({ printerId }) {
  const [data, setData] = useState(null);
  useEffect(() => {
    let stopped = false;
    const load = () => fetch(`/api/printers/${printerId}/errors`)
      .then(r => (r.ok ? r.json() : null))
      .then(d => { if (!stopped && d) setData(d); })
      .catch(() => {});
    load();
    const id = setInterval(load, 10000);
    return () => { stopped = true; clearInterval(id); };
  }, [printerId]);
  if (!data || !data.supported) return null;
  return (
    <div style={{ background: '#131720', border: '1px solid #1e2433', borderRadius: 8, padding: '14px 18px', marginBottom: 24 }}>
      <div style={{ fontSize: 13, fontWeight: 600, color: '#94a3b8', marginBottom: 10 }}>Printer errors</div>
      {data.errors.length === 0
        ? <div style={{ fontSize: 13, color: '#64748b' }}>No errors reported by the printer.</div>
        : <PrinterErrors errors={data.errors} />}
    </div>
  );
}
