import { useEffect, useRef, useState } from 'react';
import { useToast } from '../useToast';
import { useConfirm } from '../useConfirm';

// Live telemetry, Pause / Resume / Stop / light, and free prints for one printer
// (fork feature, see docs/printer-control.md). Shown on the printer page only.
// Free prints are not counted: the farm sends no job to the printer until the operator
// confirms the plate is clear.

const FREE_STATES = ['IDLE', 'FINISHED', 'STOPPED', 'READY'];
const SPEED_LABELS = { silent: 'Silent', standard: 'Standard', sport: 'Sport', ludicrous: 'Ludicrous' };
// Printers without a chamber temperature sensor report a meaningless value.
const HAS_CHAMBER_SENSOR = model => /^(x1|h2|p2s)/i.test(model || '');

function wifiLabel(dbm) {
  if (dbm == null) return null;
  if (dbm >= -60) return 'good';
  if (dbm >= -70) return 'fair';
  return 'weak';
}

function Stat({ label, value, sub }) {
  return (
    <div style={{ background: '#0a0f1a', border: '1px solid #1e2433', borderRadius: 6, padding: '8px 12px', minWidth: 110 }}>
      <div style={{ fontSize: 11, color: '#64748b', fontWeight: 600, letterSpacing: '0.04em', textTransform: 'uppercase' }}>{label}</div>
      <div style={{ fontSize: 17, color: '#e2e8f0', fontWeight: 700, marginTop: 2 }}>{value}</div>
      {sub && <div style={{ fontSize: 11, color: '#94a3b8', marginTop: 1 }}>{sub}</div>}
    </div>
  );
}

const btn = (bg, color = '#fff', disabled = false) => ({
  background: disabled ? '#1e2433' : bg, color: disabled ? '#475569' : color,
  border: 'none', borderRadius: 5, padding: '7px 16px', fontSize: 13, fontWeight: 600,
  cursor: disabled ? 'not-allowed' : 'pointer',
});

function fmtDuration(secs) {
  if (secs == null || secs < 0) return null;
  const h = Math.floor(secs / 3600), m = Math.round((secs % 3600) / 60);
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

// What is on the printer now: file, farm job (part, project) or free print, progress,
// time left and expected finish. Hidden when the printer is not printing.
function CurrentPrint({ current, status, manual, layer, totalLayers }) {
  const active = status === 'PRINTING' || status === 'PAUSED' || current?.job?.status === 'uploading';
  if (!current || !active) return null;
  const pct = current.progress != null ? Math.round(current.progress) : null;
  const left = fmtDuration(current.remaining_secs);
  const endsAt = current.remaining_secs != null
    ? new Date(Date.now() + current.remaining_secs * 1000).toLocaleTimeString('it-IT', { weekday: 'short', hour: '2-digit', minute: '2-digit' })
    : null;
  const job = current.job;
  return (
    <div style={{ background: '#0a0f1a', border: '1px solid #1e2433', borderRadius: 6, padding: '10px 12px', marginBottom: 12 }}>
      <div style={{ fontSize: 11, color: '#64748b', fontWeight: 600, letterSpacing: '0.04em', textTransform: 'uppercase' }}>
        {status === 'PAUSED' ? 'Paused' : job?.status === 'uploading' ? 'Sending file' : 'Now printing'}
      </div>
      <div style={{ fontFamily: 'monospace', fontSize: 14, color: '#e2e8f0', marginTop: 4, wordBreak: 'break-all' }}>
        {current.file || '-'}
      </div>
      <div style={{ fontSize: 12, color: '#94a3b8', marginTop: 3 }}>
        {job
          ? <>{job.part_name} · {job.project_name} · <span style={{ color: '#64748b' }}>job #{job.id}, {job.parts_per_plate} per plate</span></>
          : manual ? 'Free print (not counted)' : 'Not started by the farm (not counted)'}
      </div>
      {pct != null && (
        <div style={{ marginTop: 8 }}>
          <div style={{ height: 6, background: '#1e2433', borderRadius: 3, overflow: 'hidden' }}>
            <div style={{ width: `${pct}%`, height: '100%', background: status === 'PAUSED' ? '#b45309' : '#2563eb' }} />
          </div>
          <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', fontSize: 12, color: '#94a3b8', marginTop: 5 }}>
            <span style={{ color: '#e2e8f0', fontWeight: 600 }}>{pct}%</span>
            {left && <span>{left} left</span>}
            {endsAt && <span>ends {endsAt}</span>}
            {totalLayers ? <span>layer {layer ?? 0} / {totalLayers}</span> : null}
          </div>
        </div>
      )}
    </div>
  );
}

export default function PrinterLivePanel({ printer, onChanged }) {
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(null);
  const [file, setFile] = useState(null);
  const [amsSlot, setAmsSlot] = useState('-1');
  const [slots, setSlots] = useState([]);
  const fileRef = useRef(null);
  const [showToast, toastEl] = useToast();
  const [confirm, confirmModal] = useConfirm();

  const load = () => fetch(`/api/printers/${printer.id}/telemetry`)
    .then(r => (r.ok ? r.json() : null))
    .then(d => { if (d) setData(d); })
    .catch(() => {});

  useEffect(() => {
    load();
    const id = setInterval(load, 5000);
    // Loaded AMS slots for the free-print slot picker.
    if (printer.has_ams !== 0) {
      fetch(`/api/printers/${printer.id}/ams`).then(r => (r.ok ? r.json() : null)).then(d => {
        const trays = d?.ams?.units?.flatMap(u => u.trays.map(t => ({ ...t, unit: u.id }))).filter(t => t.loaded) || [];
        setSlots(trays);
        if (trays.length) setAmsSlot(String((trays.find(t => t.active) || trays[0]).slot));
      }).catch(() => {});
    }
    return () => clearInterval(id);
  }, [printer.id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!data || !data.supported) return null;
  const t = data.telemetry;
  // Status and hold from the telemetry poll, so the buttons follow the printer live.
  const status = data.status ?? printer.status;
  const printing = status === 'PRINTING';
  const paused = status === 'PAUSED';
  const manual = data.manual_print === 1;
  const canFreePrint = data.can_free_print && !manual && (data.is_held ?? printer.is_held) !== 1 && FREE_STATES.includes(status);

  async function control(action) {
    if (action === 'stop') {
      const ok = await confirm({
        title: `Stop ${printer.name}`,
        message: 'The current print will be stopped and cannot be resumed. If it is a farm job, the printer will then wait for sign-off.',
        confirmLabel: 'Stop print',
        danger: true,
      });
      if (!ok) return;
    }
    setBusy(action);
    try {
      const res = await fetch(`/api/printers/${printer.id}/control`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        showToast('Command failed: ' + (body.error || res.status), 'error');
      } else {
        showToast('Command sent to the printer');
        setTimeout(load, 2500);
      }
    } catch (_) {
      showToast('Command failed: Network error', 'error');
    } finally {
      setBusy(null);
    }
  }

  async function startFreePrint() {
    if (!file) return;
    const where = amsSlot === '-1' ? 'external spool' : `AMS slot ${slots.find(s => String(s.slot) === amsSlot)?.slot ?? amsSlot}`;
    const ok = await confirm({
      title: `Free print on ${printer.name}`,
      message: `${file.name} will be sent to the printer and started now (${where}). It is not counted in any project. When it is done, remove the part and press "Plate clear" so the farm can use the printer again.`,
      confirmLabel: 'Start print',
    });
    if (!ok) return;
    setBusy('free');
    try {
      const form = new FormData();
      form.append('file', file);
      form.append('ams_slot', amsSlot);
      const res = await fetch(`/api/printers/${printer.id}/free-print`, { method: 'POST', body: form });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        showToast('Free print failed: ' + (body.error || res.status), 'error');
      } else {
        showToast('Print started');
        setFile(null);
        if (fileRef.current) fileRef.current.value = '';
        load();
        onChanged && onChanged();
      }
    } catch (_) {
      showToast('Free print failed: Network error', 'error');
    } finally {
      setBusy(null);
    }
  }

  async function plateClear() {
    setBusy('plate');
    try {
      const res = await fetch(`/api/printers/${printer.id}/plate-clear`, { method: 'POST' });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        showToast('Plate clear failed: ' + (body.error || res.status), 'error');
      } else {
        showToast('Printer back to the farm');
        load();
        onChanged && onChanged();
      }
    } catch (_) {
      showToast('Plate clear failed: Network error', 'error');
    } finally {
      setBusy(null);
    }
  }

  const temp = (o) => (o && o.temp != null ? `${Math.round(o.temp)}°C` : '-');
  const target = (o) => (o && o.target ? `target ${Math.round(o.target)}°C` : 'off');
  const pct = v => (v == null ? '-' : `${v}%`);

  return (
    <div style={{ background: '#131720', border: '1px solid #1e2433', borderRadius: 8, padding: '14px 18px', marginBottom: 24 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12, flexWrap: 'wrap' }}>
        <div style={{ fontSize: 13, fontWeight: 600, color: '#94a3b8' }}>Printer live</div>
        {t && !t.connected && <span style={{ fontSize: 11, color: '#fca5a5' }}>not connected: values may be old</span>}
      </div>

      <CurrentPrint current={data.current} status={status} manual={manual} layer={t?.layer} totalLayers={t?.totalLayers} />

      {!t ? (
        <div style={{ fontSize: 13, color: '#64748b' }}>Waiting for the printer to report…</div>
      ) : (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <Stat label="Nozzle" value={temp(t.nozzle)} sub={target(t.nozzle)} />
          <Stat label="Bed" value={temp(t.bed)} sub={target(t.bed)} />
          {HAS_CHAMBER_SENSOR(printer.model) && t.chamber != null && <Stat label="Chamber" value={`${Math.round(t.chamber)}°C`} />}
          <Stat label="Layer" value={t.totalLayers ? `${t.layer ?? 0} / ${t.totalLayers}` : '-'} />
          <Stat label="Speed" value={SPEED_LABELS[t.speedLevel] || '-'} sub={t.speedPercent != null ? `${t.speedPercent}%` : null} />
          <Stat label="Part fan" value={pct(t.fans?.part)} />
          <Stat label="Aux fan" value={pct(t.fans?.aux)} />
          <Stat label="Chamber fan" value={pct(t.fans?.chamber)} />
          <Stat label="Wi-Fi" value={t.wifiDbm != null ? `${t.wifiDbm} dBm` : '-'} sub={wifiLabel(t.wifiDbm)} />
          <Stat label="Light" value={t.light === 'on' ? 'On' : t.light === 'off' ? 'Off' : '-'} />
        </div>
      )}

      {/* Controls */}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 14 }}>
        {printing && <button type="button" onClick={() => control('pause')} disabled={!!busy} style={btn('#b45309', '#fff', !!busy)}>Pause</button>}
        {paused && <button type="button" onClick={() => control('resume')} disabled={!!busy} style={btn('#15803d', '#fff', !!busy)}>Resume</button>}
        {(printing || paused) && <button type="button" onClick={() => control('stop')} disabled={!!busy} style={btn('#b91c1c', '#fff', !!busy)}>Stop</button>}
        {t && (
          <button type="button" onClick={() => control(t.light === 'on' ? 'light_off' : 'light_on')} disabled={!!busy}
            style={btn('#1e2433', '#94a3b8', !!busy)}>
            {t.light === 'on' ? 'Light off' : 'Light on'}
          </button>
        )}
      </div>

      {/* Free print on the plate */}
      {manual && (
        <div style={{ marginTop: 14, background: '#1e1b4b', border: '1px solid #3730a3', borderRadius: 6, padding: '10px 12px', fontSize: 13, color: '#c7d2fe' }}>
          A free print (not counted) is on this printer: the farm sends it no jobs.
          {!(printing || paused) && (
            <div style={{ marginTop: 8 }}>
              <span style={{ color: '#e0e7ff' }}>Remove the part from the plate, then: </span>
              <button type="button" onClick={plateClear} disabled={!!busy} style={{ ...btn('#4f46e5', '#fff', !!busy), marginLeft: 6 }}>
                {busy === 'plate' ? 'Saving…' : 'Plate clear'}
              </button>
            </div>
          )}
        </div>
      )}

      {/* Start a free print */}
      {canFreePrint && (
        <div style={{ marginTop: 14, borderTop: '1px solid #1e2433', paddingTop: 12 }}>
          <div style={{ fontSize: 13, fontWeight: 600, color: '#e2e8f0' }}>Free print</div>
          <div style={{ fontSize: 12, color: '#64748b', margin: '2px 0 10px' }}>
            Send a .3mf file and start it now. Not counted in any project.
          </div>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
            <input ref={fileRef} type="file" accept=".3mf" onChange={e => setFile(e.target.files[0] || null)} disabled={!!busy}
              style={{ fontSize: 13, color: '#94a3b8' }} />
            <select value={amsSlot} onChange={e => setAmsSlot(e.target.value)} disabled={!!busy}
              style={{ background: '#0a0f1a', border: '1px solid #2d3748', borderRadius: 5, color: '#e2e8f0', padding: '6px 8px', fontSize: 13 }}>
              {printer.has_ams !== 0 && slots.map(s => (
                <option key={s.slot} value={String(s.slot)}>
                  {`AMS ${'ABCD'[s.unit] || s.unit + 1}${s.tray + 1}: ${s.name || s.type}`}
                </option>
              ))}
              <option value="-1">External spool</option>
            </select>
            <button type="button" onClick={startFreePrint} disabled={!file || !!busy} style={btn('#2563eb', '#fff', !file || !!busy)}>
              {busy === 'free' ? 'Sending…' : 'Start print'}
            </button>
          </div>
        </div>
      )}
      {toastEl}
      {confirmModal}
    </div>
  );
}
