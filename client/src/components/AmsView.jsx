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

function Swatch({ label, t, compact, onEdit }) {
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
  const Tag = onEdit ? 'button' : 'div';
  return (
    <Tag
      type={onEdit ? 'button' : undefined}
      onClick={onEdit ? () => onEdit(label, t) : undefined}
      title={onEdit ? `${describe(label, t)} (click to change)` : describe(label, t)}
      style={{
        display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4, width: 74,
        background: 'none', border: 'none', padding: 0, font: 'inherit', cursor: onEdit ? 'pointer' : 'default',
      }}
    >
      <div style={box}>{t.loaded ? t.type : ''}</div>
      <div style={{ fontSize: 11, color: '#64748b', fontWeight: 600 }}>{label}</div>
      <div style={{ fontSize: 11, color: t.loaded ? '#94a3b8' : '#475569', textAlign: 'center', lineHeight: 1.25, minHeight: 28 }}>
        {t.loaded ? (t.name || t.type) : 'Empty'}
        {t.remain != null && <div style={{ color: '#7dd3fc' }}>{t.remain}%</div>}
      </div>
      {t.active && <div style={{ fontSize: 10, color: '#60a5fa', fontWeight: 700 }}>IN USE</div>}
    </Tag>
  );
}

// Fork (docs/ams.md): the external spool's material as readable text, because the farm
// matches jobs against it (docs/material-check.md) and a colour square alone hides it.
function ExternalChip({ ext }) {
  if (!ext || !ext.loaded) {
    return (
      <span title="The farm sends this printer no job that needs a material until the spool type is set on the printer"
        style={{ fontSize: 11, color: '#fbbf24', background: '#2a1f05', border: '1px solid #78350f', borderRadius: 4, padding: '1px 6px' }}>
        External spool: not set
      </span>
    );
  }
  return (
    <span title={describe('External spool', ext)}
      style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11, color: '#e2e8f0', background: '#1e2433', border: '1px solid #2d3748', borderRadius: 4, padding: '1px 6px' }}>
      <span style={{ width: 10, height: 10, borderRadius: 2, background: ext.color || '#334155', border: '1px solid #2d3748' }} />
      <span style={{ color: '#94a3b8' }}>External spool</span>
      <strong>{ext.type}</strong>
    </span>
  );
}

export default function AmsView({ ams, compact = false, onEdit = null, editor = null, externalOnly = false, editUnits = true }) {
  if (!ams) {
    return compact ? null : (
      <div style={{ fontSize: 13, color: '#64748b' }}>Waiting for the printer to report the AMS…</div>
    );
  }
  const units = ams.units || [];
  const ext = ams.external;
  // The external spool as an editable swatch, shown even when nothing is set on it, so
  // the operator can set it from here (slot -1, docs/ams.md).
  const extTray = ext || { slot: -1, loaded: false };
  const extBlock = (
    <div>
      <div style={{ fontSize: 12, color: '#94a3b8', fontWeight: 600, marginBottom: 6 }}>External spool</div>
      <Swatch label="Ext" t={{ ...extTray, slot: -1 }} onEdit={onEdit} />
      {extTray.loaded && extTray.manual && (
        <div style={{ fontSize: 12, color: '#64748b', marginTop: 6 }}>Set in the farm: the printer has not reported this spool yet. What the printer reports replaces it.</div>
      )}
      {!extTray.loaded && (
        <div style={{ fontSize: 13, color: '#fbbf24', marginTop: 6 }}>No material set for the external spool. Set it here, on the printer screen or in Bambu Studio: until then the farm sends this printer no job that needs a material.</div>
      )}
      {editor && editor.unitId === 'ext' && editor.node}
    </div>
  );

  // A printer set to no AMS always shows its external spool, set or not.
  if (externalOnly) {
    return compact ? <div><ExternalChip ext={ext} /></div> : extBlock;
  }
  if (units.length === 0 && !(ext && ext.loaded)) {
    return compact ? null : extBlock;
  }

  if (compact) {
    return (
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        {units.map(u => (
          <div key={u.id} style={{ display: 'flex', gap: 3 }}>
            {u.trays.map(t => <Swatch key={t.slot} label={slotLabel(u.id, t.tray)} t={t} compact />)}
          </div>
        ))}
        {ext && ext.loaded && <ExternalChip ext={ext} />}
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {units.map(u => (
        <div key={u.id}>
          <div style={{ fontSize: 12, color: '#94a3b8', fontWeight: 600, marginBottom: 6 }}>AMS {UNIT_LETTERS[u.id] || u.id + 1}</div>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            {u.trays.map(t => <Swatch key={t.slot} label={slotLabel(u.id, t.tray)} t={t} onEdit={editUnits ? onEdit : null} />)}
          </div>
          {editor && editor.unitId === u.id && editor.node}
        </div>
      ))}
      {extBlock}
    </div>
  );
}

// Editor for one AMS slot: material preset (Bambu Studio "Generic" profiles) and colour.
// Sends PUT /api/printers/:id/ams/slots/:slot; the printer stores the setting and reports it.
function SlotEditor({ printerId, label, tray, options, libraryColors, onClose, onSent }) {
  const initialPreset = options.find(o => o.id === tray.preset)
    || options.find(o => o.type === tray.type && o.name.startsWith('Generic ' + tray.type))
    || options.find(o => o.id === 'GFL99');
  const [presetId, setPresetId] = useState(initialPreset ? initialPreset.id : '');
  const [color, setColor] = useState(tray.color || '#FFFFFF');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);

  async function save() {
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(`/api/printers/${printerId}/ams/slots/${tray.slot}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filament_id: presetId, color }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        setError(body.error || `Save failed (${res.status})`);
        return;
      }
      onSent();
    } catch (_) {
      setError('Network error');
    } finally {
      setSaving(false);
    }
  }

  const field = { background: '#0a0f1a', border: '1px solid #2d3748', borderRadius: 5, color: '#e2e8f0', padding: '6px 8px', fontSize: 13 };
  return (
    <div style={{ marginTop: 10, background: '#0a0f1a', border: '1px solid #2d3748', borderRadius: 6, padding: 12 }}>
      <div style={{ fontSize: 13, fontWeight: 600, color: '#e2e8f0', marginBottom: 10 }}>{tray.slot === -1 ? 'External spool' : `Slot ${label}`}</div>
      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, color: '#94a3b8' }}>
          Material
          <select value={presetId} onChange={e => setPresetId(e.target.value)} disabled={saving} style={{ ...field, cursor: 'pointer' }}>
            {options.map(o => <option key={o.id} value={o.id}>{o.name} ({o.tempMin}-{o.tempMax} °C)</option>)}
          </select>
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, color: '#94a3b8' }}>
          Color
          <input type="color" value={color} onChange={e => setColor(e.target.value.toUpperCase())} disabled={saving}
            style={{ width: 54, height: 32, padding: 0, border: '1px solid #2d3748', borderRadius: 5, background: 'none', cursor: 'pointer' }} />
        </label>
      </div>
      {libraryColors.length > 0 && (
        <div style={{ marginTop: 10 }}>
          <div style={{ fontSize: 11, color: '#64748b', marginBottom: 4 }}>From the filament library</div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {libraryColors.map(c => (
              <button key={c.id} type="button" onClick={() => setColor(c.hex_color.toUpperCase())} disabled={saving}
                title={`${c.type_name} ${c.name}`}
                style={{ width: 22, height: 22, borderRadius: 4, background: c.hex_color, cursor: 'pointer',
                  border: color.toUpperCase() === c.hex_color.toUpperCase() ? '2px solid #60a5fa' : '1px solid #2d3748' }} />
            ))}
          </div>
        </div>
      )}
      {error && <div style={{ marginTop: 10, fontSize: 12, color: '#fca5a5' }}>{error}</div>}
      <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
        <button type="button" onClick={save} disabled={saving || !presetId}
          style={{ background: saving ? '#1e2433' : '#2563eb', color: saving ? '#475569' : '#fff', border: 'none', borderRadius: 5, padding: '6px 16px', fontSize: 13, fontWeight: 600, cursor: saving ? 'not-allowed' : 'pointer' }}>
          {saving ? 'Sending…' : 'Send to printer'}
        </button>
        <button type="button" onClick={onClose} disabled={saving}
          style={{ background: '#1e2433', color: '#94a3b8', border: 'none', borderRadius: 5, padding: '6px 14px', fontSize: 13, fontWeight: 600, cursor: 'pointer' }}>
          Cancel
        </button>
      </div>
    </div>
  );
}

// Self-refreshing panel for one printer (PrinterDetail). Polls every 10 s; poll errors
// are swallowed like every background poll in this app. Click a slot to change it.
export function AmsPanel({ printerId }) {
  const [data, setData] = useState(null);
  const [editing, setEditing] = useState(null); // { label, tray }
  const [notice, setNotice] = useState(null);
  const [libraryColors, setLibraryColors] = useState([]);

  const load = () => fetch(`/api/printers/${printerId}/ams`)
    .then(r => (r.ok ? r.json() : null))
    .then(d => { if (d) setData(d); })
    .catch(() => {});

  useEffect(() => {
    load();
    const id = setInterval(load, 10000);
    fetch('/api/filaments/colors').then(r => (r.ok ? r.json() : [])).then(list => {
      if (Array.isArray(list)) setLibraryColors(list.filter(c => /^#[0-9a-fA-F]{6}$/.test(c.hex_color || '')));
    }).catch(() => {});
    return () => clearInterval(id);
  }, [printerId]);

  if (!data) return <div style={{ fontSize: 13, color: '#64748b' }}>Loading…</div>;

  const unitOf = slot => (slot === -1 ? 'ext' : Math.floor(slot / 4));
  const editor = editing && {
    unitId: unitOf(editing.tray.slot),
    node: (
      <SlotEditor
        key={editing.tray.slot}
        printerId={printerId}
        label={editing.label}
        tray={editing.tray}
        options={data.filament_options || []}
        libraryColors={libraryColors}
        onClose={() => setEditing(null)}
        onSent={() => {
          setEditing(null);
          setNotice(data.editable === 'external' ? 'Saved in the farm.' : 'Sent to the printer: it updates in a few seconds.');
          setTimeout(() => { load(); setNotice(null); }, 4000);
        }}
      />
    ),
  };

  const onEdit = data.connected ? (label, tray) => setEditing({ label, tray }) : null;
  return (
    <div>
      {data.has_ams === 0 && (
        <div style={{ fontSize: 13, color: '#64748b', marginBottom: 10 }}>
          AMS turned off for this printer: jobs print from the external spool. Change it with Edit above.
        </div>
      )}
      {data.ams
        ? <AmsView ams={data.ams} externalOnly={data.has_ams === 0} onEdit={onEdit} editor={editor} editUnits={data.editable !== 'external'} />
        : <div style={{ fontSize: 13, color: '#64748b' }}>Waiting for the printer to report the AMS…</div>}
      {notice && <div style={{ marginTop: 10, fontSize: 12, color: '#86efac' }}>{notice}</div>}
      {data.connected && !editing && (
        <div style={{ marginTop: 10, fontSize: 11, color: '#475569' }}>
          {data.editable === 'external'
            ? <>Click the external spool to set material and color. The farm keeps it (this printer cannot be told) and uses it to choose the jobs. ACE slots show what the printer reports.</>
            : <>Click a slot or the external spool to change material and color. The printer stores it and the farm uses it to choose the jobs.</>}
        </div>
      )}
    </div>
  );
}
