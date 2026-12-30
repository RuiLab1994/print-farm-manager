import { useState, useEffect, useCallback, useRef } from 'react';
import { Link } from 'react-router-dom';
import { useToast } from '../useToast';
import EmptyState from '../components/EmptyState';
import { SCHEDULE_DIRTY_EVENT } from '../scheduleDirty';

// Every open part of every active project, in the order the scheduler considers them, with
// the printers that can run each one. A part with no matching printer says why, so an
// operator can fix the targeting or the loaded filament instead of wondering why it sits.
//
// Freshness follows Schedule.jsx rather than the 15 s poll used on Fleet: the queue is
// built from the same inputs as the forward schedule, so it shares the schedule's
// fingerprint. A cheap version poll (and the same-tab dirty event) flips the page into a
// visible recalculating state the moment the farm changes, instead of leaving an old
// list on screen looking current. The slow full refresh only catches display-name edits,
// which the fingerprint deliberately does not hash.

const VERSION_POLL_MS = 5000;  // cheap staleness check
const FALLBACK_MS     = 60000; // picks up renames, which do not move the fingerprint

// Printer match states from GET /api/parts/queue, same meaning as on the Projects page
// dispatch diagnostic. Fallback covers any state a newer server adds.
const MATCH_STATE = {
  ready:   { bg: '#14532d', border: '#166534', text: '#86efac', label: 'Ready' },
  busy:    { bg: '#1e3a5f', border: '#1e40af', text: '#93c5fd', label: 'Busy' },
  held:    { bg: '#78350f', border: '#92400e', text: '#fcd34d', label: 'Awaiting sign-off' },
  unknown: { bg: '#1f2937', border: '#2d3748', text: '#94a3b8', label: 'Unknown' },
};

function tagTitle(m) {
  const st = MATCH_STATE[m.state] || MATCH_STATE.unknown;
  const loaded = [m.loaded_material, m.loaded_color].filter(Boolean).join(' / ') || 'no filament set';
  const lines = [`${m.name} (${m.model})`, `${st.label}, printer reports ${m.status}`, `Loaded: ${loaded}`, `G-code: ${m.filename}`];
  if (m.group_name) lines.splice(1, 0, `Group: ${m.group_name}`);
  if (m.state === 'ready' && m.next_up) {
    lines.push(m.next_up.is_this_part
      ? 'Next up on this printer'
      : `Next up on this printer: ${m.next_up.part_name} (${m.next_up.project_name})`);
  }
  return lines.join('\n');
}

function PrinterTag({ match }) {
  const st = MATCH_STATE[match.state] || MATCH_STATE.unknown;
  const isNext = match.state === 'ready' && match.next_up?.is_this_part;
  return (
    <Link
      to={`/printers/${match.id}`}
      title={tagTitle(match)}
      style={{
        display: 'inline-flex', alignItems: 'center', gap: 5,
        background: st.bg, border: `1px solid ${isNext ? st.text : st.border}`,
        color: st.text, borderRadius: 999, padding: '3px 10px',
        fontSize: 12, fontWeight: 600, textDecoration: 'none', whiteSpace: 'nowrap',
      }}
    >
      <span style={{ width: 7, height: 7, borderRadius: '50%', background: st.text, flexShrink: 0 }} />
      {match.name}
      {isNext && <span style={{ fontSize: 10, fontWeight: 800, letterSpacing: 0.4 }}>NEXT</span>}
    </Link>
  );
}

const arrowBtn = (disabled) => ({
  background: 'none', border: 'none', color: disabled ? '#2d3748' : '#64748b', cursor: disabled ? 'default' : 'pointer',
  fontSize: 11, lineHeight: 1, padding: '2px 4px',
});

// Fork (docs/web-app.md, Print Queue): drag handle and up/down arrows set the print
// order, the only thing that decides priority. `dragging` lifts the row being moved.
function QueueRow({ part, position, canReorder, dragging, isNew, onHandleDown, onMove, isFirst, isLast }) {
  const hasMatches = part.matches.length > 0;
  return (
    <div className="pq-row pq-item" data-id={part.part_id} style={{
      background: dragging ? '#18223a' : '#131720',
      border: `1px solid ${dragging ? '#3b82f6' : hasMatches ? '#1e2433' : '#7f1d1d'}`,
      boxShadow: dragging ? '0 10px 30px rgba(0,0,0,.5), 0 0 0 3px rgba(59,130,246,.2)' : 'none',
      borderRadius: 8,
      padding: '12px 14px',
      position: 'relative', zIndex: dragging ? 2 : 'auto',
    }}>
      {/* Part */}
      <div style={{ display: 'flex', gap: 10, minWidth: 0 }}>
        {canReorder && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 2, flexShrink: 0 }}>
            <span
              onPointerDown={e => onHandleDown(e, part.part_id)}
              title="Drag to change the print order"
              style={{ cursor: dragging ? 'grabbing' : 'grab', touchAction: 'none', color: dragging ? '#93c5fd' : '#64748b',
                fontSize: 20, lineHeight: 1, padding: '6px 4px', userSelect: 'none' }}
            >⠿</span>
            <span style={{ display: 'flex', flexDirection: 'column' }}>
              <button type="button" aria-label="Move up" title="Move up" disabled={isFirst} onClick={() => onMove(part.part_id, -1)} style={arrowBtn(isFirst)}>▲</button>
              <button type="button" aria-label="Move down" title="Move down" disabled={isLast} onClick={() => onMove(part.part_id, 1)} style={arrowBtn(isLast)}>▼</button>
            </span>
          </div>
        )}
        <div style={{
          color: dragging ? '#fff' : '#94a3b8', background: dragging ? '#2563eb' : '#1e2433',
          fontSize: 13, fontWeight: 700, width: 28, height: 28, borderRadius: '50%', flexShrink: 0,
          display: 'grid', placeItems: 'center', fontVariantNumeric: 'tabular-nums',
        }}>{position}</div>
        <div style={{ minWidth: 0 }}>
          <div style={{ color: '#e2e8f0', fontWeight: 600, fontSize: 14, overflowWrap: 'anywhere' }}>
            {part.part_name}
            {isNew && <span title="Not placed yet: it comes after the parts you have ordered. Drag it where you want it." style={{ marginLeft: 8, fontSize: 10, fontWeight: 800, color: '#a78bfa', background: '#2b1f4d', borderRadius: 4, padding: '1px 6px', verticalAlign: 'middle' }}>NEW</span>}
          </div>
          <div style={{ color: '#94a3b8', fontSize: 12, marginTop: 2, overflowWrap: 'anywhere' }}>{part.project_name}</div>
          <div style={{ color: '#64748b', fontSize: 12, marginTop: 4 }}>
            {part.completed_qty} / {part.target_qty} done
            {part.active_qty > 0 && <span style={{ color: '#60a5fa' }}>, {part.active_qty} printing</span>}
          </div>
          {part.blockers.map((b) => (
            <div key={b} style={{ color: '#fbbf24', fontSize: 12, marginTop: 4 }}>{b}</div>
          ))}
        </div>
      </div>

      {/* Matching printers, or why there are none */}
      <div style={{ minWidth: 0 }}>
        {hasMatches ? (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {part.matches.map((m) => <PrinterTag key={`${m.gcode_id}-${m.id}`} match={m} />)}
          </div>
        ) : (
          <div>
            <div style={{ color: '#f87171', fontSize: 12, fontWeight: 700, marginBottom: 4 }}>No matching printer</div>
            <ul style={{ margin: 0, paddingLeft: 18, color: '#fca5a5', fontSize: 12.5, lineHeight: 1.6 }}>
              {part.no_match_reasons.map((r) => <li key={r} style={{ overflowWrap: 'anywhere' }}>{r}</li>)}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}

export default function PrintQueue() {
  const [showToast, toastEl] = useToast();

  const [data, setData]           = useState(null);
  const [loading, setLoading]     = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [dirty, setDirty]         = useState(false);
  const [onlyUnmatched, setOnlyUnmatched] = useState(false);
  // Fork: print order set by the operator. `order` is the local list of part ids while a
  // drag is in progress or being saved (optimistic, so the row stays where it was
  // dropped; replaced by the server's order on the next load). `dragId` is the row moving.
  const [order, setOrder]   = useState(null);
  const [dragId, setDragId] = useState(null);
  const [saving, setSaving] = useState(false);
  const orderRef = useRef(null);

  // Read inside the polling callbacks so they keep a stable identity across payloads.
  const versionRef = useRef(null);
  const hasDataRef = useRef(false);

  const fetchQueue = useCallback(async ({ surfaceErrors = false } = {}) => {
    try {
      const res = await fetch('/api/parts/queue');
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || `HTTP ${res.status}`);
      }
      const payload = await res.json();
      versionRef.current = payload.version;
      hasDataRef.current = true;
      setData(payload);
      setOrder(null);
      setDirty(false);
      setLoadError(null);
    } catch (err) {
      // Background refreshes keep the last good list on screen; only the Retry button,
      // which the operator pressed, reports through the toast channel.
      if (surfaceErrors) showToast('Could not load print queue: ' + err.message, 'error');
      if (!hasDataRef.current) setLoadError(err.message);
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    fetchQueue();
    const interval = setInterval(() => fetchQueue(), FALLBACK_MS);
    return () => clearInterval(interval);
  }, [fetchQueue]);

  // Staleness check against the shared schedule fingerprint.
  useEffect(() => {
    const check = async () => {
      try {
        const res = await fetch('/api/schedule/version');
        if (!res.ok) return;
        const { version } = await res.json();
        if (versionRef.current && version !== versionRef.current) {
          setDirty(true);
          fetchQueue();
        }
      } catch (_) {
        // Not worth reporting: the next check or the fallback refresh covers it.
      }
    };
    const interval = setInterval(check, VERSION_POLL_MS);
    return () => clearInterval(interval);
  }, [fetchQueue]);

  // Same-tab signal from the Projects page that queue inputs just changed.
  useEffect(() => {
    const onDirty = () => { setDirty(true); fetchQueue(); };
    window.addEventListener(SCHEDULE_DIRTY_EVENT, onDirty);
    return () => window.removeEventListener(SCHEDULE_DIRTY_EVENT, onDirty);
  }, [fetchQueue]);

  async function saveOrder(ids) {
    setSaving(true);
    try {
      const res = await fetch('/api/parts/queue/order', {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ part_ids: ids }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        showToast('Saving the order failed: ' + (body.error || res.status), 'error');
      } else {
        showToast('Order saved: the farm follows it from now');
      }
    } catch (err) {
      showToast('Saving the order failed: ' + err.message, 'error');
    } finally {
      setSaving(false);
      fetchQueue();
    }
  }

  function currentIds() {
    return orderRef.current || order || (data ? data.parts.map(p => p.part_id) : []);
  }

  function moveBy(id, delta) {
    const ids = [...currentIds()];
    const i = ids.indexOf(id);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    setOrder(ids);
    saveOrder(ids);
  }

  // Drag with pointer events, so mouse and touch work the same. The row follows the
  // pointer by swapping places with the row it passes the middle of.
  function onHandleDown(e, id) {
    e.preventDefault();
    const start = currentIds();
    orderRef.current = [...start];
    setOrder(orderRef.current);
    setDragId(id);
    const handle = e.currentTarget;
    try { handle.setPointerCapture(e.pointerId); } catch (_) {}

    const onMovePointer = (ev) => {
      if (ev.clientY < 70) window.scrollBy(0, -14);
      else if (ev.clientY > window.innerHeight - 70) window.scrollBy(0, 14);
      const rows = [...document.querySelectorAll('.pq-item')];
      const ids = orderRef.current;
      const from = ids.indexOf(id);
      for (const row of rows) {
        const rid = Number(row.dataset.id);
        if (rid === id) continue;
        const rect = row.getBoundingClientRect();
        const to = ids.indexOf(rid);
        const mid = rect.top + rect.height / 2;
        const passed = to > from ? ev.clientY > mid : ev.clientY < mid;
        const inside = ev.clientY >= rect.top && ev.clientY <= rect.bottom;
        if (inside && passed) {
          const next = ids.filter(x => x !== id);
          next.splice(to, 0, id);
          orderRef.current = next;
          setOrder(next);
          break;
        }
      }
    };
    const onUp = () => {
      handle.removeEventListener('pointermove', onMovePointer);
      handle.removeEventListener('pointerup', onUp);
      handle.removeEventListener('pointercancel', onUp);
      const finalIds = orderRef.current;
      orderRef.current = null;
      setDragId(null);
      if (finalIds && finalIds.join(',') !== start.join(',')) saveOrder(finalIds);
      else setOrder(null);
    };
    handle.addEventListener('pointermove', onMovePointer);
    handle.addEventListener('pointerup', onUp);
    handle.addEventListener('pointercancel', onUp);
  }

  const heading = <h1 style={{ fontSize: 22, fontWeight: 700, margin: 0 }}>Print Queue</h1>;

  if (loading) {
    return <div>{heading}<p style={{ color: '#64748b', marginTop: 16 }}>Loading…</p></div>;
  }

  if (!data && loadError) {
    return (
      <div>
        {toastEl}
        {heading}
        <div style={{
          background: '#1a1f2e', border: '1px solid #7f1d1d', borderRadius: 8, marginTop: 16,
          padding: '12px 16px', color: '#f87171', fontSize: 13,
        }}>
          Could not load the print queue: {loadError}
          <button
            onClick={() => fetchQueue({ surfaceErrors: true })}
            style={{
              marginLeft: 12, background: '#1d4ed8', color: '#fff', border: 'none',
              borderRadius: 4, padding: '4px 12px', fontSize: 12, fontWeight: 600, cursor: 'pointer',
            }}
          >Retry</button>
        </div>
      </div>
    );
  }

  const byId = new Map(data.parts.map(p => [p.part_id, p]));
  const parts = order ? order.map(id => byId.get(id)).filter(Boolean) : data.parts;
  const anyRanked = data.parts.some(p => p.queue_rank != null);
  const unmatchedCount = parts.filter(p => p.matches.length === 0).length;
  const shown = onlyUnmatched ? parts.filter(p => p.matches.length === 0) : parts;

  return (
    <div>
      {toastEl}

      <style>{`
        .pq-row { display: grid; grid-template-columns: minmax(220px, 2fr) 3fr; gap: 14px; align-items: start; }
        @media (max-width: 600px) {
          .pq-row { grid-template-columns: 1fr; gap: 10px; }
        }
        @keyframes pqPulse { 0%,100% { opacity: 1 } 50% { opacity: 0.25 } }
      `}</style>

      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 6 }}>
        {heading}
        {dirty && (
          <span
            title="The farm changed, so this queue is being recalculated"
            style={{
              display: 'inline-flex', alignItems: 'center', gap: 6,
              background: '#3b2c69', color: '#a78bfa', border: '1px solid #4c1d95',
              borderRadius: 999, padding: '3px 10px', fontSize: 11, fontWeight: 700,
            }}
          >
            <span style={{
              width: 8, height: 8, borderRadius: '50%', background: '#a78bfa',
              animation: 'pqPulse 1s ease-in-out infinite',
            }} />
            Recalculating queue…
          </span>
        )}
      </div>

      <p style={{ color: '#94a3b8', fontSize: 13, margin: '0 0 14px', maxWidth: 780, lineHeight: 1.6 }}>
        The order in which the farm prints the parts: the first one goes to the next free printer
        that can print it. <b style={{ color: '#e2e8f0' }}>Drag a part by the handle ⠿</b> (or use the arrows) to change its
        priority; the order is saved at once. New parts go to the bottom. Tags are the printers
        whose model, group and loaded filament match the part; NEXT marks a free printer that
        would print this part on its next dispatch.
      </p>

      {parts.length > 0 && (
        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'center', marginBottom: 12, fontSize: 13 }}>
          <span style={{ color: '#94a3b8' }}>
            {parts.length} part{parts.length === 1 ? '' : 's'} queued
            {unmatchedCount > 0 && <span style={{ color: '#f87171' }}>, {unmatchedCount} with no matching printer</span>}
          </span>
          {unmatchedCount > 0 && (
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, color: '#94a3b8', cursor: 'pointer' }}>
              <input type="checkbox" checked={onlyUnmatched} onChange={(e) => setOnlyUnmatched(e.target.checked)} />
              Only show parts with no match
            </label>
          )}
          <span style={{ display: 'inline-flex', gap: 10, flexWrap: 'wrap', marginLeft: 'auto' }}>
            {['ready', 'busy', 'held'].map((k) => (
              <span key={k} style={{ display: 'inline-flex', alignItems: 'center', gap: 5, color: '#64748b', fontSize: 12 }}>
                <span style={{ width: 8, height: 8, borderRadius: '50%', background: MATCH_STATE[k].text }} />
                {MATCH_STATE[k].label}
              </span>
            ))}
          </span>
        </div>
      )}

      {parts.length === 0 ? (
        <EmptyState
          title="Nothing queued"
          hint="Parts show up here once their project is Active and they still need printing."
          actionLabel="Go to Projects"
          actionTo="/projects"
        />
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {shown.map((p, i) => (
            <QueueRow
              key={p.part_id}
              part={p}
              position={parts.indexOf(p) + 1}
              canReorder={!onlyUnmatched && !saving}
              dragging={dragId === p.part_id}
              isNew={anyRanked && p.queue_rank == null}
              onHandleDown={onHandleDown}
              onMove={moveBy}
              isFirst={i === 0}
              isLast={i === shown.length - 1}
            />
          ))}
        </div>
      )}
    </div>
  );
}
