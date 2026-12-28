import { useEffect, useState } from 'react';

// AMS contents of a Bambu printer (fork feature, see docs/ams.md).
// `ams` is the object from GET /api/printers (field `ams`) or GET /api/printers/:id/ams:
//   { units: [{ id, trays: [{ slot, tray, loaded, type, name, color, remain, active }] }], external }
// Spools from other brands report only what was set on the printer or in Bambu Studio,
// and no remaining percentage (that comes from the Bambu RFID chip).

const UNIT_LETTERS = 'ABCDEFGH';

function slotLabel(unitId, tray) {
  return `${UNIT_LETTERS[unitId] || unitId + 1}${tray + 1}`;
}

// Black or white text, whichever reads better on the spool colour.
function textOn(hex) {
  if (!hex) return '#e2e8f0';
  const n = parseInt(hex.slice(1), 16);
  const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  return (0.299 * r + 0.587 * g + 0.114 * b) > 150 ? '#0a0f1a' : '#f8fafc';
}

function describe(label, t) {
  if (!t.loaded) return `${label}: empty`;
  const parts = [t.name || t.type];
  if (t.remain != null) parts.push(`${t.remain}%`);
  if (t.active) parts.push('▶');
  return `${label}: ${parts.join(', ')}`;
}

function Swatch({ label, t, compact }) {
  const size = compact ? 18 : 54;
  const box = {
    width: size, height: size, borderRadius: compact ? 3 : 6, flex: '0 0 auto',
    background: t.loaded ? (t.color || '#334155') : 'transparent',
    border: t.active ? '2px solid #60a5fa' : t.loaded ? '1px solid #2d3748' : '1px dashed #2d3748',
    boxShadow: t.active ? '0 0 0 2px rgba(96,165,250,0.25)' : 'none',
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    color: textOn(t.color), fontSize: compact ? 8 : 12, fontWeight: 700,
  };
  if (compact) {
    return <span title={describe(label, t)} style={box}>{t.active ? '▶' : ''}</span>;
  }
  return (
    <div title={describe(label, t)} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4, width: 74 }}>
      <div style={box}>{t.loaded ? t.type : ''}</div>
      <div style={{ fontSize: 11, color: '#64748b', fontWeight: 600 }}>{label}</div>
      <div style={{ fontSize: 11, color: t.loaded ? '#94a3b8' : '#475569', textAlign: 'center', lineHeight: 1.25, minHeight: 28 }}>
        {t.loaded ? (t.name || t.type) : 'Empty'}
        {t.remain != null && <div style={{ color: '#7dd3fc' }}>{t.remain}%</div>}
      </div>
      {t.active && <div style={{ fontSize: 10, color: '#60a5fa', fontWeight: 700 }}>IN USE</div>}
    </div>
  );
}

export default function AmsView({ ams, compact = false }) {
  if (!ams) {
    return compact ? null : (
      <div style={{ fontSize: 13, color: '#64748b' }}>Waiting for the printer to report the AMS…</div>
    );
  }
  const units = ams.units || [];
  const ext = ams.external;
  if (units.length === 0 && !(ext && ext.loaded)) {
    return compact ? null : <div style={{ fontSize: 13, color: '#64748b' }}>No AMS connected.</div>;
  }

  if (compact) {
    return (
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        {units.map(u => (
          <div key={u.id} style={{ display: 'flex', gap: 3 }}>
            {u.trays.map(t => <Swatch key={t.slot} label={slotLabel(u.id, t.tray)} t={t} compact />)}
          </div>
        ))}
        {ext && ext.loaded && <Swatch label="Ext" t={ext} compact />}
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {units.map(u => (
        <div key={u.id}>
          <div style={{ fontSize: 12, color: '#94a3b8', fontWeight: 600, marginBottom: 6 }}>AMS {UNIT_LETTERS[u.id] || u.id + 1}</div>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            {u.trays.map(t => <Swatch key={t.slot} label={slotLabel(u.id, t.tray)} t={t} />)}
          </div>
        </div>
      ))}
      {ext && ext.loaded && (
        <div>
          <div style={{ fontSize: 12, color: '#94a3b8', fontWeight: 600, marginBottom: 6 }}>External spool</div>
          <Swatch label="Ext" t={ext} />
        </div>
      )}
    </div>
  );
}

// Self-refreshing panel for one printer (PrinterDetail). Polls every 10 s; errors
// are swallowed like every background poll in this app.
export function AmsPanel({ printerId }) {
  const [data, setData] = useState(null);
  useEffect(() => {
    let stopped = false;
    const load = () => fetch(`/api/printers/${printerId}/ams`)
      .then(r => (r.ok ? r.json() : null))
      .then(d => { if (!stopped && d) setData(d); })
      .catch(() => {});
    load();
    const id = setInterval(load, 10000);
    return () => { stopped = true; clearInterval(id); };
  }, [printerId]);
  if (!data) return <div style={{ fontSize: 13, color: '#64748b' }}>Loading…</div>;
  return <AmsView ams={data.ams} />;
}
