import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useToast } from '../useToast';
import { useConfirm } from '../useConfirm';

// Single prints (fork, docs/quick-prints.md): one-off files queued from the Dashboard,
// outside projects and never counted. Each goes to the first free printer of its model
// with its material loaded, ahead of production work. When it is done the operator
// removes it and presses "Plate clear" (here or on the printer page).

const COMMON_MATERIALS = ['PLA', 'PETG', 'ABS', 'ASA', 'TPU', 'PLA-CF', 'PETG-CF', 'PA', 'PC'];

const STATUS = {
  queued:    { label: 'Waiting for a free printer', color: '#fbbf24' },
  sending:   { label: 'Sending',                    color: '#60a5fa' },
  printing:  { label: 'On the printer',             color: '#4ade80' },
  done:      { label: 'Done',                       color: '#64748b' },
  cancelled: { label: 'Cancelled',                  color: '#64748b' },
  failed:    { label: 'Failed',                     color: '#f87171' },
  _:         { label: '',                           color: '#94a3b8' },
};

const inputSx = {
  background: '#0d1117', border: '1px solid #2d3748', borderRadius: 6,
  color: '#e2e8f0', padding: '7px 10px', fontSize: 13,
};
const btn = (bg, disabled = false) => ({
  background: disabled ? '#1e2433' : bg, color: disabled ? '#64748b' : '#fff',
  border: 'none', borderRadius: 6, padding: '7px 14px', fontSize: 13, fontWeight: 600,
  cursor: disabled ? 'default' : 'pointer', whiteSpace: 'nowrap',
});

function fmtTime(ms) {
  if (!ms) return '';
  return new Date(ms).toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' });
}

export default function QuickPrintPanel() {
  const [list, setList] = useState({ open: [], recent: [] });
  const [models, setModels] = useState([]);
  const [file, setFile] = useState(null);
  const [model, setModel] = useState('');
  const [material, setMaterial] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const fileRef = useRef(null);
  const [showToast, toastEl] = useToast();
  const [confirm, confirmModal] = useConfirm();

  const load = () => fetch('/api/quick-prints').then(r => r.json()).then(setList).catch(() => {});

  useEffect(() => {
    load();
    fetch('/api/models').then(r => r.json()).then(m => {
      setModels(m);
      if (m.length === 1) setModel(m[0].model_id);
    }).catch(() => {});
    const id = setInterval(load, 15000);
    return () => clearInterval(id);
  }, []);

  async function submit() {
    if (!file || !model) { showToast('Choose the file and the printer model', 'warning'); return; }
    setBusy(true);
    const fd = new FormData();
    fd.append('file', file);
    fd.append('printer_model', model);
    if (material) fd.append('required_material', material);
    if (note.trim()) fd.append('note', note.trim());
    try {
      const res = await fetch('/api/quick-prints', { method: 'POST', body: fd });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) { showToast('Single print failed: ' + (body.error || res.status), 'error'); return; }
      showToast(`Queued: ${body.filename}${body.required_material ? ` (${body.required_material})` : ''}`);
      setFile(null); setNote(''); setMaterial('');
      if (fileRef.current) fileRef.current.value = '';
      load();
    } catch (err) {
      showToast('Single print failed: ' + err.message, 'error');
    } finally {
      setBusy(false);
    }
  }

  async function cancel(qp) {
    const ok = await confirm({
      title: 'Cancel single print',
      message: `${qp.filename} will be removed from the queue.`,
      confirmLabel: 'Remove', danger: true,
    });
    if (!ok) return;
    const res = await fetch(`/api/quick-prints/${qp.id}/cancel`, { method: 'POST' });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) showToast('Cancel failed: ' + (body.error || res.status), 'error');
    load();
  }

  async function plateClear(qp) {
    const ok = await confirm({
      title: `Plate clear on ${qp.printer_name}`,
      message: 'Confirm that the print is finished and the plate is empty: the printer goes back to the farm.',
      confirmLabel: 'Plate clear',
    });
    if (!ok) return;
    const res = await fetch(`/api/printers/${qp.printer_id}/plate-clear`, { method: 'POST' });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) showToast('Plate clear failed: ' + (body.error || res.status), 'error');
    else showToast('Plate cleared');
    load();
  }

  return (
    <div style={{ background: '#111827', borderRadius: 10, padding: '16px 20px', userSelect: 'text' }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 12, flexWrap: 'wrap', marginBottom: 6 }}>
        <div style={{ fontSize: 11, color: '#374151', textTransform: 'uppercase', letterSpacing: '0.15em', fontWeight: 700 }}>
          Single prints
        </div>
        <div style={{ fontSize: 12, color: '#64748b' }}>
          Not counted in any project. They go before production, on the first free printer of that model with the right material.
        </div>
      </div>

      <div className="qp-form" style={{ display: 'flex', gap: 10, alignItems: 'flex-end', flexWrap: 'wrap', marginTop: 10 }}>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11, color: '#94a3b8' }}>
          File
          <input ref={fileRef} type="file" accept=".3mf,.gcode" onChange={e => setFile(e.target.files[0] || null)}
            style={{ ...inputSx, width: 240 }} />
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11, color: '#94a3b8' }}>
          Printer model
          <select value={model} onChange={e => setModel(e.target.value)} style={{ ...inputSx, width: 140 }}>
            <option value="">Select…</option>
            {models.map(m => <option key={m.model_id} value={m.model_id}>{m.label}</option>)}
          </select>
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11, color: '#94a3b8' }}>
          Material
          <select value={material} onChange={e => setMaterial(e.target.value)} style={{ ...inputSx, width: 130 }}>
            <option value="">From the file</option>
            {COMMON_MATERIALS.map(m => <option key={m} value={m}>{m}</option>)}
          </select>
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11, color: '#94a3b8', flex: '1 1 160px' }}>
          Note (optional)
          <input value={note} onChange={e => setNote(e.target.value)} maxLength={200} placeholder="e.g. sample for a customer"
            style={{ ...inputSx, minWidth: 140 }} />
        </label>
        <button onClick={submit} disabled={busy} style={btn('#2563eb', busy)}>
          {busy ? 'Uploading…' : 'Queue with priority'}
        </button>
      </div>

      {list.open.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 14 }}>
          {list.open.map(qp => {
            const st = STATUS[qp.status] || STATUS._;
            return (
              <div key={qp.id} style={{ background: '#1e2433', borderRadius: 8, padding: '9px 12px', display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                <span style={{ fontFamily: 'monospace', fontSize: 13, color: '#e2e8f0', flex: '1 1 200px', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {qp.filename}
                </span>
                <span style={{ fontSize: 12, color: '#94a3b8' }}>
                  {qp.printer_model}{qp.required_material ? ` · ${qp.required_material}` : ''}{qp.note ? ` · ${qp.note}` : ''}
                </span>
                <span style={{ fontSize: 12, fontWeight: 600, color: st.color }}>
                  {st.label}
                  {qp.printer_name && <> · <Link to={`/printers/${qp.printer_id}`} style={{ color: st.color }}>{qp.printer_name}</Link></>}
                </span>
                {qp.error && <span style={{ fontSize: 11, color: '#f87171' }}>{qp.error}</span>}
                {qp.status === 'queued' && (
                  <button onClick={() => cancel(qp)} style={btn('#7f1d1d')}>Remove</button>
                )}
                {qp.status === 'printing' && (
                  <button onClick={() => plateClear(qp)} style={btn('#166534')} title="When the print is done and removed from the plate">Plate clear</button>
                )}
              </div>
            );
          })}
        </div>
      )}

      {list.recent.length > 0 && (
        <div style={{ marginTop: 12, fontSize: 12, color: '#64748b', display: 'flex', flexDirection: 'column', gap: 3 }}>
          {list.recent.slice(0, 5).map(qp => {
            const st = STATUS[qp.status] || STATUS._;
            return (
              <div key={qp.id}>
                <span style={{ color: st.color }}>{st.label}</span>
                {' · '}{qp.filename}{qp.printer_name ? ` · ${qp.printer_name}` : ''}{' · '}{fmtTime(qp.finished_at || qp.created_at)}
                {qp.status === 'failed' && qp.error ? ` · ${qp.error}` : ''}
              </div>
            );
          })}
        </div>
      )}

      {toastEl}
      {confirmModal}
    </div>
  );
}
