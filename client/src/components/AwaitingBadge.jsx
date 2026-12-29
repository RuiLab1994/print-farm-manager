import { useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';

// Red badge on the "Printers" sidebar entry with the number of printers that need the
// operator: waiting to confirm the last print (Set Ready) before the next job can start,
// or stopped on a printer error (fork feature, see docs/web-app.md).
//
// SYNC PAIR: the "awaiting sign-off" rule below must stay identical to the copies in
// Dashboard.jsx, Fleet.jsx (needsConfirmation) and Printers.jsx.
export function isAwaitingSignoff(p) {
  return p.is_held === 1 && (p.status === 'FINISHED' || p.status === 'IDLE' || p.status === 'STOPPED');
}

// A printer reporting an error that needs a person (anything but informational
// messages), see docs/printer-errors.md.
export function hasPrinterError(p) {
  return Array.isArray(p.errors) && p.errors.some(e => e.level !== 'info');
}

// A free print finished on the printer and its part is still on the plate
// (docs/printer-control.md): the farm waits for "Plate clear".
export function hasFreePrintToClear(p) {
  return p.manual_print === 1 && p.status !== 'PRINTING' && p.status !== 'PAUSED';
}

// Live count of printers that need the operator: awaiting sign-off, or stopped on a
// printer error. Polled every 15 s like the other live pages, and refreshed on every
// navigation so the badge drops right after an operator signs off on Fleet.
export function useAwaitingCount() {
  const [count, setCount] = useState(0);
  const location = useLocation();
  useEffect(() => {
    let stopped = false;
    const load = () => fetch('/api/printers')
      .then(r => (r.ok ? r.json() : null))
      .then(list => { if (!stopped && Array.isArray(list)) setCount(list.filter(p => isAwaitingSignoff(p) || hasPrinterError(p) || hasFreePrintToClear(p)).length); })
      .catch(() => {});
    load();
    const id = setInterval(load, 15000);
    return () => { stopped = true; clearInterval(id); };
  }, [location.pathname]);
  return count;
}

export default function AwaitingBadge({ count }) {
  if (!count) return null;
  return (
    <span
      title={`${count} printers need attention (sign-off, error or plate to clear)`}
      style={{
        minWidth: 18, height: 18, padding: '0 5px', borderRadius: 9, boxSizing: 'border-box',
        background: '#dc2626', color: '#fff', fontSize: 11, fontWeight: 700, lineHeight: '18px',
        textAlign: 'center', flexShrink: 0, boxShadow: '0 0 0 2px #131720',
      }}
    >
      {count > 99 ? '99+' : count}
    </span>
  );
}
