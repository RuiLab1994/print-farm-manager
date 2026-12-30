import { useState, useEffect, useCallback, useRef } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import QuickPrintPanel from '../components/QuickPrintPanel';
import PollTimer from '../components/PollTimer';
import { useToast } from '../useToast';
import { useConfirm } from '../useConfirm';
import { isAwaitingSignoff, hasPrinterError, hasFreePrintToClear } from '../components/AwaitingBadge';

// Dashboard (fork redesign, see docs/web-app.md): KPI tiles, an "actions waiting for
// you" strip, one card per printer, active projects with their estimated finish, and
// single prints. Data: /api/dashboard (stats, projects) and /api/printers (live printer
// rows with AMS, errors and the sign-off pre-fill), both polled every 15 s.

const POLL_INTERVAL_MS = 15000;

// Palette of this page. Darker blue tint than the other pages, approved by the
// operators as the new look (2026-12-30); other pages keep the shared palette for now.
const C = {
  page: '#0b1020', card: '#121a33', cardBorder: '#1f2a4a', inner: '#0e1530', innerBorder: '#232f55',
  text: '#e6eaf2', soft: '#aab3cc', muted: '#7f8bad', faint: '#5c6788', track: '#1d2747',
  blue: '#60a5fa', green: '#4ade80', red: '#f87171', amber: '#fbbf24', violet: '#c4b5fd', orange: '#fb923c',
};

// Card status: label, accent colour and pill background.
const STATE = {
  awaiting: { label: 'To confirm',        c: C.green,  bg: '#123d29' },
  plate:    { label: 'Remove free print', c: C.amber,  bg: '#3a2a06' },
  uploading:{ label: 'Sending file',      c: C.blue,   bg: '#13305e' },
  free:     { label: 'Free print',        c: C.violet, bg: '#2b1f4d' },
  printing: { label: 'Printing',          c: C.blue,   bg: '#13305e' },
  paused:   { label: 'Paused',            c: C.amber,  bg: '#3a2a06' },
  error:    { label: 'Error',             c: C.red,    bg: '#3d1414' },
  stopped:  { label: 'Stopped',           c: C.orange, bg: '#3a1d08' },
  offline:  { label: 'Offline',           c: C.faint,  bg: '#1a2140' },
  idle:     { label: 'Free',              c: C.soft,   bg: '#1d2747' },
};

function cardState(p) {
  if (isAwaitingSignoff(p)) return STATE.awaiting;
  if (hasFreePrintToClear(p)) return STATE.plate;
  if (p.has_uploading_job === 1 && p.is_held === 0 && p.status !== 'PRINTING') return STATE.uploading;
  if (p.status === 'PRINTING') return p.manual_print === 1 ? STATE.free : STATE.printing;
  if (p.status === 'PAUSED') return STATE.paused;
  if (p.status === 'ERROR' || hasPrinterError(p)) return STATE.error;
  if (p.status === 'STOPPED') return STATE.stopped;
  if (p.status === 'OFFLINE') return STATE.offline;
  return STATE.idle;
}

function hhmm(d) {
  return d.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });
}

// "14:05", or "gio 07:40" when it ends on another day.
function finishAt(secs) {
  if (secs == null || secs < 0) return null;
  const d = new Date(Date.now() + secs * 1000);
  return d.toDateString() === new Date().toDateString()
    ? hhmm(d)
    : `${d.toLocaleDateString('it-IT', { weekday: 'short' })} ${hhmm(d)}`;
}

function shortFile(name) {
  return name ? name.replace(/\.gcode(\.3mf)?$|\.3mf$|\.gcode$/i, '') : null;
}

// What the printer is feeding from, for the card chip (docs/material-check.md).
function spoolOf(p) {
  if (p.ams) {
    const ext = p.ams.external;
    const trays = (p.ams.units || []).flatMap(u => u.trays.map(t => ({ ...t, unit: u.id })));
    if (p.has_ams !== 0) {
      const active = trays.find(t => t.active && t.loaded);
      if (active) return { where: `AMS ${'ABCDEFGH'[active.unit] || active.unit + 1}${active.tray + 1}`, type: active.type, color: active.color };
      const types = [...new Set(trays.filter(t => t.loaded && t.type).map(t => t.type))];
      if (types.length) return { where: 'AMS', type: types.join(', '), color: null };
    }
    if (ext && ext.loaded) return { where: 'ext', type: ext.type, color: ext.color };
    if (p.has_ams === 0) return { missing: true };
    return null;
  }
  return p.loaded_material ? { where: null, type: p.loaded_material, color: null } : null;
}

function errorText(p) {
  const e = (p.errors || []).find(x => x.level !== 'info');
  return e ? (e.message || e.message_en || e.code) : null;
}

// Estimated project finish (fork feature): from the Schedule projection, so it follows
// the same priorities, print times, changeovers and staffed hours.
function ProjectEta({ eta }) {
  if (!eta) return null;
  let text, color = C.soft, title;
  if (eta.status === 'scheduled') {
    const d = new Date(eta.at);
    const sameDay = d.toDateString() === new Date().toDateString();
    const when = sameDay
      ? hhmm(d)
      : d.toLocaleString('it-IT', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    text = eta.approximate ? `Ends about ${when}` : `Ends ${when}`;
    color = '#93c5fd';
    title = eta.approximate
      ? 'Some plates have no known print time and use the 2 h default: the date is approximate'
      : 'From the Schedule projection: priorities, print times, changeovers and staffed hours';
  } else if (eta.status === 'beyond_horizon') {
    text = 'Ends in more than 7 days'; color = '#fcd34d';
  } else if (eta.status === 'no_printer') {
    text = 'No finish date: a part has no matching printer'; color = '#fca5a5';
  } else {
    return null;
  }
  return <span title={title} style={{ fontSize: 13, fontWeight: 600, color, whiteSpace: 'nowrap' }}>{text}</span>;
}

function Kpi({ icon, value, label, sub, color, bg }) {
  return (
    <div style={{ background: C.card, border: `1px solid ${C.cardBorder}`, borderRadius: 14, padding: '16px 18px', display: 'flex', alignItems: 'center', gap: 14, minWidth: 0 }}>
      <div className="dash-kpi-ico neu-in neu-in-lg" style={{ width: 44, height: 44, borderRadius: 12, background: bg, color, display: 'grid', placeItems: 'center', fontSize: 20, flexShrink: 0 }}>{icon}</div>
      <div style={{ minWidth: 0 }}>
        <div style={{ fontSize: 38, fontWeight: 800, lineHeight: 1, color }}>{value}</div>
        <div style={{ color: C.soft, fontSize: 14, fontWeight: 600, marginTop: 2 }}>{label}</div>
        {sub && <div style={{ color: C.muted, fontSize: 12.5, marginTop: 2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{sub}</div>}
      </div>
    </div>
  );
}

const btn = (bg, color = '#fff') => ({
  background: bg, color, border: 'none', borderRadius: 8, padding: '7px 12px',
  fontWeight: 700, fontSize: 13, cursor: 'pointer', whiteSpace: 'nowrap', textDecoration: 'none',
});

// One sign-off in the actions strip. The count is pre-filled exactly like the Fleet
// card (server/confirmCount.js): the plate, or the count already credited for the
// job named by confirm_job_id, and 0 for a stopped print. The job id goes back with the
// count so the server applies it to that same job or answers 409.
function SignoffAction({ p, onConfirm }) {
  const plate = p.confirm_parts_per_plate ?? p.last_parts_per_plate;
  const prefill = p.status === 'STOPPED' ? 0 : (p.confirm_credited ?? plate);
  const [qty, setQty] = useState(prefill != null ? String(prefill) : '');
  useEffect(() => { setQty(prefill != null ? String(prefill) : ''); }, [prefill, p.confirm_job_id, p.status]);
  return (
    <ActionBox name={p.name} text={p.status === 'STOPPED' ? 'Print stopped: remove it and confirm' : `${shortFile(p.job_name) || 'Print'} finished`}>
      {plate != null && (
        <label style={{ display: 'flex', alignItems: 'center', gap: 6, color: '#f5c9a0', fontSize: 13 }}>
          Good:
          <input type="number" min="0" value={qty} onChange={e => setQty(e.target.value)}
            className="neu-in" style={{ width: 56, background: C.inner, border: '1px solid #6b3410', borderRadius: 6, color: C.text, padding: '4px 6px', fontSize: 14 }} />
        </label>
      )}
      <button style={btn('#16a34a')} onClick={() => onConfirm(p, plate != null ? qty : null)}>✓ Mark Ready</button>
      <Link to="/fleet" className="neu-btn" style={{ ...btn('#3a2412', '#f5c9a0'), fontWeight: 600 }} title="Bad print, link job and other options">Other options</Link>
    </ActionBox>
  );
}

function ActionBox({ name, text, children }) {
  return (
    <div className="neu-action-item" style={{ background: '#1a0f06', border: '1px solid #6b3410', borderRadius: 10, padding: '8px 12px', display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', fontSize: 14 }}>
      <b style={{ color: C.text }}>{name}</b>
      <span style={{ color: '#f5c9a0' }}>{text}</span>
      {children}
    </div>
  );
}

function PrinterTile({ p, onOpen }) {
  const st = cardState(p);
  const printing = p.status === 'PRINTING' || p.status === 'PAUSED';
  const pct = printing && p.job_progress != null ? Math.round(p.job_progress) : (st === STATE.awaiting ? 100 : 0);
  const end = printing ? finishAt(p.job_time_remaining) : null;
  const spool = spoolOf(p);
  const err = errorText(p);
  return (
    <button type="button" onClick={onOpen}
      style={{ textAlign: 'left', font: 'inherit', color: 'inherit', cursor: 'pointer', background: C.inner, border: `1px solid ${C.innerBorder}`,
        borderRadius: 12, padding: '13px 13px 13px 17px', position: 'relative', overflow: 'hidden', minWidth: 0 }}>
      <span style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: 4, background: st.c }} />
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
        <span style={{ fontWeight: 700, fontSize: 16, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{p.name}</span>
        <span className="neu-pill" style={{ '--pill': st.c, fontSize: 11.5, fontWeight: 700, padding: '3px 8px', borderRadius: 20, background: st.bg, color: st.c, whiteSpace: 'nowrap' }}>{st.label}</span>
      </div>
      <div style={{ color: C.soft, fontSize: 13, margin: '7px 0 6px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
        {(printing || st === STATE.awaiting || st === STATE.plate) && p.job_name
          ? shortFile(p.job_name)
          : st === STATE.awaiting ? <span style={{ color: C.green }}>Print finished: confirm it</span>
          : <span style={{ color: C.faint }}>No print</span>}
      </div>
      <div style={{ height: 8, background: C.track, borderRadius: 6, overflow: 'hidden' }}>
        <div style={{ height: '100%', width: `${pct}%`, background: st.c, borderRadius: 6, transition: 'width .5s' }} />
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between', color: C.muted, fontSize: 12.5, marginTop: 7, gap: 8 }}>
        <span>{printing && p.job_progress != null ? `${pct}%` : (p.model || '')}</span>
        {end && <span>ends {end}</span>}
      </div>
      {err && <div style={{ color: C.red, fontSize: 12, marginTop: 7, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={err}>{err}</div>}
      {spool && (spool.missing ? (
        <span style={{ display: 'inline-block', marginTop: 9, fontSize: 12, color: C.amber, background: '#2a1f05', borderRadius: 6, padding: '2px 7px' }}>External spool: not set</span>
      ) : (
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, marginTop: 9, fontSize: 12, color: '#cbd3e8', background: '#1a2342', borderRadius: 6, padding: '2px 7px', maxWidth: '100%' }}>
          {spool.color && <span style={{ width: 10, height: 10, borderRadius: 3, background: spool.color, border: '1px solid #3a4670', flexShrink: 0 }} />}
          <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
            {spool.where === 'ext' ? <>External spool</> : spool.where}{spool.where ? ' · ' : ''}{spool.type}
          </span>
        </span>
      ))}
    </button>
  );
}

function PartRow({ part }) {
  const activeQty = part.active_qty || 0;
  const scale = Math.max(part.target_qty, part.completed_qty + activeQty);
  const donePct = scale > 0 ? (part.completed_qty / scale) * 100 : 0;
  const activePct = scale > 0 ? (activeQty / scale) * 100 : 0;
  const isOver = part.completed_qty + activeQty > part.target_qty;
  const tickPct = isOver && scale > 0 ? (part.target_qty / scale) * 100 : null;
  return (
    <div className="dash-part" style={{ display: 'grid', gridTemplateColumns: 'minmax(90px, 140px) 1fr auto', alignItems: 'center', gap: 10, fontSize: 13, color: C.soft, margin: '7px 0' }}>
      <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={part.name}>{part.name}</span>
      <div style={{ position: 'relative', height: 10, background: C.track, borderRadius: 6, overflow: 'hidden' }}>
        <div style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: `${donePct}%`, background: 'linear-gradient(90deg,#22c55e,#4ade80)' }} />
        {activePct > 0 && <div style={{ position: 'absolute', left: `${donePct}%`, top: 0, bottom: 0, width: `${activePct}%`, background: '#3b82f6' }} title="In progress on the printers" />}
        {tickPct !== null && <div style={{ position: 'absolute', left: `${tickPct}%`, top: 0, bottom: 0, width: 2, background: C.amber }} />}
      </div>
      <span style={{ fontVariantNumeric: 'tabular-nums', textAlign: 'right', whiteSpace: 'nowrap' }}>
        <span style={{ color: C.text }}>{part.completed_qty}</span>
        {activeQty > 0 && <span style={{ color: C.blue }}> +{activeQty}</span>}
        <span style={{ color: C.faint }}> / {part.target_qty}</span>
        {part.status === 'closed' && <span style={{ color: C.green, marginLeft: 6 }}>✓</span>}
      </span>
    </div>
  );
}

export default function Dashboard() {
  const [data, setData] = useState(null);
  const [printers, setPrinters] = useState([]);
  const [clock, setClock] = useState(new Date());
  const [lastPolled, setLastPolled] = useState(null);
  const dashRef = useRef(null);
  const navigate = useNavigate();
  const [showToast, toastEl] = useToast();
  const [confirm, confirmModal] = useConfirm();

  useEffect(() => {
    const id = setInterval(() => setClock(new Date()), 1000);
    return () => clearInterval(id);
  }, []);

  // Background poll: errors are swallowed (CLAUDE.md, two error channels).
  const fetchData = useCallback(async () => {
    try {
      const [d, p] = await Promise.all([
        fetch('/api/dashboard').then(r => (r.ok ? r.json() : null)),
        fetch('/api/printers').then(r => (r.ok ? r.json() : null)),
      ]);
      if (d) setData(d);
      if (Array.isArray(p)) setPrinters(p.filter(x => x.is_active === 1));
      setLastPolled(Date.now());
    } catch (_) {}
  }, []);

  useEffect(() => {
    fetchData();
    const id = setInterval(fetchData, POLL_INTERVAL_MS);
    return () => clearInterval(id);
  }, [fetchData]);

  async function setReady(p, qty) {
    const body = qty != null && qty !== ''
      ? { confirmed_qty: qty, ...(p.confirm_job_id != null ? { job_id: p.confirm_job_id } : {}) }
      : {};
    const res = await fetch(`/api/printers/${p.id}/set-ready`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      showToast(`Set Ready failed: ${errBody.error || res.status}`, 'error');
    } else {
      showToast(`${p.name}: ready`);
    }
    fetchData();
  }

  async function plateClear(p) {
    const ok = await confirm({
      title: `Plate clear on ${p.name}`,
      message: 'Confirm that the print is finished and the plate is empty: the printer goes back to the farm.',
      confirmLabel: 'Plate clear',
    });
    if (!ok) return;
    const res = await fetch(`/api/printers/${p.id}/plate-clear`, { method: 'POST' });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) showToast('Plate clear failed: ' + (body.error || res.status), 'error');
    fetchData();
  }

  if (!data) {
    return (
      <div style={{ background: C.page, height: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', color: C.muted, fontSize: 18 }}>
        Loading…
      </div>
    );
  }

  const { stats, active_projects } = data;
  const sorted = [...printers].sort((a, b) => String(a.model).localeCompare(String(b.model)) || a.name.localeCompare(b.name, undefined, { numeric: true }));
  const awaiting = sorted.filter(isAwaitingSignoff);
  const toClear = sorted.filter(p => !isAwaitingSignoff(p) && hasFreePrintToClear(p));
  const withErrors = sorted.filter(hasPrinterError);
  const noSpool = sorted.filter(p => p.type === 'bambu' && p.has_ams === 0 && p.ams && !p.ams.external?.loaded && p.status !== 'OFFLINE');
  const printingNow = sorted.filter(p => p.status === 'PRINTING');
  const next = printingNow.filter(p => p.job_time_remaining != null).sort((a, b) => a.job_time_remaining - b.job_time_remaining)[0];
  const actionCount = awaiting.length + toClear.length + withErrors.length + noSpool.length;
  const utilPct = sorted.length ? Math.round((printingNow.length / sorted.length) * 100) : 0;
  const names = list => list.map(p => p.name).join(', ');

  return (
    <div ref={dashRef} className="dash-page" style={{ background: C.page, minHeight: '100vh', color: C.text, fontFamily: 'system-ui, -apple-system, sans-serif', padding: '24px 28px', display: 'flex', flexDirection: 'column', gap: 20 }}>
      <style>{`
        .dash-kpis { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 14px; }
        .dash-cols { display: grid; grid-template-columns: minmax(0, 1.55fr) minmax(0, 1fr); gap: 20px; align-items: start; }
        .dash-printers { display: grid; grid-template-columns: repeat(auto-fill, minmax(210px, 1fr)); gap: 12px; }
        @media (max-width: 1100px) { .dash-cols { grid-template-columns: 1fr; } .dash-kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
        @media (max-width: 600px) { .dash-page { padding: 14px 12px !important; gap: 14px !important; } .dash-kpis { grid-template-columns: 1fr 1fr; gap: 10px; } .dash-kpi-ico { display: none !important; } .dash-printers { grid-template-columns: 1fr 1fr; } .dash-head-right { display: none !important; } }
        @media (max-width: 420px) { .dash-printers { grid-template-columns: 1fr; } }
      `}</style>

      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16 }}>
        <div>
          <div style={{ fontSize: 28, fontWeight: 700, letterSpacing: '-0.3px' }}>Dashboard</div>
          <div style={{ color: C.muted, fontSize: 14, marginTop: 3 }}>
            {sorted.length} printers · {active_projects.length} active projects · fleet utilization {utilPct}%
          </div>
        </div>
        <div className="dash-head-right" style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
          <div style={{ textAlign: 'right' }}>
            <div style={{ fontSize: 30, fontWeight: 700, color: '#93c5fd', fontVariantNumeric: 'tabular-nums', lineHeight: 1.1 }}>{hhmm(clock)}</div>
            <div style={{ color: C.muted, fontSize: 13 }}>{clock.toLocaleDateString('it-IT', { weekday: 'long', day: 'numeric', month: 'long' })}</div>
          </div>
          <PollTimer lastPolled={lastPolled} intervalMs={POLL_INTERVAL_MS} />
          <button onClick={() => dashRef.current?.requestFullscreen?.()} title="Enter fullscreen TV mode" style={btn('#26304f', '#cbd3e8')}>⛶ TV Mode</button>
        </div>
      </div>

      {/* KPIs */}
      <div className="dash-kpis">
        <Kpi icon="▶" value={stats.printing} label="Printing" color={C.blue} bg="#13305e"
          sub={next ? `next finish ${finishAt(next.job_time_remaining)} (${next.name})` : null} />
        <Kpi icon="✓" value={awaiting.length} label="To confirm" color={C.green} bg="#123d29" sub={awaiting.length ? names(awaiting) : null} />
        <Kpi icon="!" value={withErrors.length} label="Errors" color={withErrors.length ? C.red : C.faint} bg={withErrors.length ? '#3d1414' : '#1a2140'} sub={withErrors.length ? names(withErrors) : null} />
        <Kpi icon="◆" value={stats.parts_today} label="Parts today" color={C.violet} bg="#2b1f4d" />
      </div>

      {/* Actions waiting for the operator */}
      {actionCount > 0 && (
        <div className="neu-action" style={{ background: 'linear-gradient(90deg,#3b1d0b,#2a1608)', border: '1px solid #7c3a10', borderRadius: 14, padding: '14px 18px' }}>
          <div style={{ fontSize: 15, fontWeight: 700, color: '#fdba74', marginBottom: 10 }}>
            ⚠ {actionCount === 1 ? '1 action is waiting for you' : `${actionCount} actions are waiting for you`}
          </div>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            {awaiting.map(p => <SignoffAction key={`s${p.id}`} p={p} onConfirm={setReady} />)}
            {toClear.map(p => (
              <ActionBox key={`c${p.id}`} name={p.name} text="Free print finished: remove it from the plate">
                <button style={btn('#16a34a')} onClick={() => plateClear(p)}>Plate clear</button>
              </ActionBox>
            ))}
            {withErrors.map(p => (
              <ActionBox key={`e${p.id}`} name={p.name} text={errorText(p)}>
                <Link to={`/printers/${p.id}`} style={btn('#b91c1c')}>Open</Link>
              </ActionBox>
            ))}
            {noSpool.map(p => (
              <ActionBox key={`n${p.id}`} name={p.name} text="External spool not set: it gets no jobs that need a material">
                <Link to={`/printers/${p.id}`} style={btn('#2563eb')}>Set spool</Link>
              </ActionBox>
            ))}
          </div>
        </div>
      )}

      <div className="dash-cols">
        {/* Printers */}
        <div style={{ background: C.card, border: `1px solid ${C.cardBorder}`, borderRadius: 14, padding: 18 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 14, gap: 10 }}>
            <span style={{ fontSize: 16, fontWeight: 700 }}>Printers</span>
            <span style={{ color: C.muted, fontSize: 13 }}>click a card to open it</span>
          </div>
          {sorted.length === 0
            ? <div style={{ color: C.muted, fontSize: 14 }}>No printers yet: add them in Settings.</div>
            : (
              <div className="dash-printers">
                {sorted.map(p => <PrinterTile key={p.id} p={p} onOpen={() => navigate(`/printers/${p.id}`)} />)}
              </div>
            )}
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 20, minWidth: 0 }}>
          {/* Projects */}
          <div style={{ background: C.card, border: `1px solid ${C.cardBorder}`, borderRadius: 14, padding: 18 }}>
            <div style={{ fontSize: 16, fontWeight: 700, marginBottom: 12 }}>Active Projects</div>
            {active_projects.length === 0 ? (
              <p style={{ color: C.muted, fontSize: 13, margin: 0 }}>
                No active projects. Create one on the Projects page and set it Active to track production here.
              </p>
            ) : active_projects.map((proj, i) => (
              <div key={proj.id} style={{ padding: '12px 0', borderTop: i ? `1px solid ${C.cardBorder}` : 'none', paddingTop: i ? 12 : 0 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 10, marginBottom: 6, flexWrap: 'wrap' }}>
                  <b style={{ fontSize: 16 }}>{proj.name}</b>
                  <ProjectEta eta={proj.eta} />
                </div>
                {proj.parts.map(part => <PartRow key={part.id} part={part} />)}
              </div>
            ))}
          </div>

          <QuickPrintPanel />
        </div>
      </div>

      {toastEl}
      {confirmModal}
    </div>
  );
}
