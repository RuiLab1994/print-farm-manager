import { useState, useEffect } from 'react';
import { BrowserRouter, Routes, Route, NavLink } from 'react-router-dom';
import Dashboard from './pages/Dashboard';
import Fleet from './pages/Fleet';
import Printers from './pages/Printers';
import PrinterDetail from './pages/PrinterDetail';
import Projects from './pages/Projects';
import PartAudit from './pages/PartAudit';
import Jobs from './pages/Jobs';
import Schedule from './pages/Schedule';
import PrintQueue from './pages/PrintQueue';
import Settings from './pages/Settings';
import Decommissioned from './pages/Decommissioned';
import AwaitingBadge, { useAwaitingCount } from './components/AwaitingBadge';
import NavIcon from './components/NavIcons';

// icon: components/NavIcons.jsx (fork)
const NAV_ITEMS = [
  { to: '/',               label: 'Dashboard',      icon: 'dashboard' },
  { to: '/fleet',          label: 'Fleet',          icon: 'fleet', end: true },
  // Sub-page of Fleet: indented under it in the sidebar.
  { to: '/fleet/queue',    label: 'Print Queue',    icon: 'queue', child: true },
  // badge: red count of printers awaiting sign-off (fork feature)
  { to: '/printers',       label: 'Printers',       icon: 'printers', end: true, badge: 'awaiting' },
  { to: '/projects',       label: 'Projects',       icon: 'projects' },
  { to: '/jobs',           label: 'Jobs',           icon: 'jobs' },
  { to: '/schedule',       label: 'Schedule',       icon: 'schedule' },
  { to: '/decommissioned', label: 'Decommissioned', icon: 'decommissioned' },
  { to: '/settings',       label: 'Settings',       icon: 'settings' },
];

// Fork (docs/web-app.md): sidebar collapsed to icons, and light/dark theme, both kept
// per browser in localStorage (wrapped in try/catch: storage can be blocked).
function stored(key, fallback) {
  try { return localStorage.getItem(key) ?? fallback; } catch (_) { return fallback; }
}
function store(key, value) {
  try { localStorage.setItem(key, value); } catch (_) { /* not kept */ }
}

const navLinkStyle = ({ isActive }) => ({
  display: 'flex',
  alignItems: 'center',
  gap: 10,
  padding: '8px 12px',
  borderRadius: 6,
  color: isActive ? '#fff' : '#94a3b8',
  background: isActive ? '#1e40af' : 'transparent',
  textDecoration: 'none',
  fontWeight: isActive ? 700 : 400,
  fontSize: 14,
  transition: 'background 0.15s',
  whiteSpace: 'nowrap',
});

// Sidebar / topbar label. Items with `badge: 'awaiting'` get the red count; the count
// hook lives in its own component because it needs the router context and should run
// only for that one item.
function NavLabel({ item, collapsed = false }) {
  if (item.badge !== 'awaiting') return collapsed ? null : <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{item.label}</span>;
  return <AwaitingLabel label={item.label} collapsed={collapsed} />;
}

function AwaitingLabel({ label, collapsed }) {
  const awaiting = useAwaitingCount();
  if (collapsed) {
    // Icon-only sidebar: the count sits on the icon's corner.
    return awaiting > 0 ? (
      <span style={{ position: 'absolute', top: 2, right: 4, background: '#dc2626', color: '#fff', borderRadius: 999,
        fontSize: 10, fontWeight: 700, minWidth: 16, height: 16, display: 'grid', placeItems: 'center', padding: '0 4px' }}>
        {awaiting}
      </span>
    ) : null;
  }
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, justifyContent: 'space-between', width: '100%' }}>
      <span>{label}</span>
      <AwaitingBadge count={awaiting} />
    </span>
  );
}

export default function App() {
  // Operator-configurable farm name (Settings → Farm Name)
  const [farmName, setFarmName] = useState('Print Farm');
  useEffect(() => {
    fetch('/api/settings')
      .then(r => r.json())
      .then(data => { if (data.farm_name) setFarmName(data.farm_name); })
      .catch(() => {});

    // Settings page dispatches this on save so the sidebar/topbar update live,
    // without needing a full page refresh.
    const onFarmNameChanged = (e) => setFarmName(e.detail);
    window.addEventListener('farmNameChanged', onFarmNameChanged);
    return () => window.removeEventListener('farmNameChanged', onFarmNameChanged);
  }, []);

  // Fork: icon-only sidebar and theme (see stored/store above).
  const [collapsed, setCollapsed] = useState(() => stored('pfm.sidebar', 'open') === 'collapsed');
  const [theme, setTheme] = useState(() => stored('pfm.theme', 'dark'));
  useEffect(() => {
    if (theme === 'light') document.documentElement.dataset.theme = 'light';
    else delete document.documentElement.dataset.theme;
    store('pfm.theme', theme);
  }, [theme]);
  const toggleCollapsed = () => setCollapsed(c => { store('pfm.sidebar', c ? 'open' : 'collapsed'); return !c; });
  const toggleTheme = () => setTheme(t => (t === 'light' ? 'dark' : 'light'));

  return (
    <BrowserRouter>
      {/* Responsive layout: sidebar on desktop, top nav bar on mobile */}
      <style>{`
        #layout { display: flex; min-height: 100vh; }
        #sidebar { width: 196px; flex-shrink: 0; background: #131720; border-right: 1px solid #1e2433; display: flex; flex-direction: column; padding: 16px 8px; gap: 4px; position: sticky; top: 0; height: 100vh; overflow-y: auto; transition: width .15s; }
        #sidebar.collapsed { width: 60px; }
        #sidebar.collapsed .nav-link { justify-content: center; padding: 9px 0 !important; margin-left: 0 !important; position: relative; }
        .side-btn { display: flex; align-items: center; gap: 10px; width: 100%; background: none; border: none; color: #94a3b8; font: inherit; font-size: 13px; padding: 8px 12px; border-radius: 6px; cursor: pointer; white-space: nowrap; }
        .side-btn:hover { background: #1e2433; }
        #sidebar.collapsed .side-btn { justify-content: center; padding: 9px 0; }
        #topbar { display: none; background: #131720; border-bottom: 1px solid #1e2433; padding: 8px 12px; align-items: center; gap: 8px; flex-wrap: wrap; }
        #main { flex: 1; padding: 24px 28px; overflow-y: auto; min-width: 0; }
        @media (max-width: 600px) {
          #layout { flex-direction: column; }
          #sidebar { display: none; }
          #topbar { display: flex; }
          #main { padding: 16px 14px; }
        }
      `}</style>

      <div id="layout">
        {/* Sidebar (desktop) */}
        <nav id="sidebar" className={collapsed ? 'collapsed' : ''}>
          <div style={{ padding: collapsed ? '0 0 12px' : '0 6px 16px', borderBottom: '1px solid #1e2433', marginBottom: 8, display: 'flex', alignItems: 'center', justifyContent: collapsed ? 'center' : 'space-between', gap: 6 }}>
            {!collapsed && (
              <div style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 800, fontSize: 15, color: '#e2e8f0', lineHeight: 1.3, overflow: 'hidden', textOverflow: 'ellipsis' }}>{farmName}</div>
                <div style={{ fontWeight: 400, fontSize: 11, color: '#475569' }}>Print Farm Manager</div>
              </div>
            )}
            <button type="button" className="side-btn" onClick={toggleCollapsed}
              title={collapsed ? 'Expand menu' : 'Collapse menu'} aria-label={collapsed ? 'Expand menu' : 'Collapse menu'}
              style={{ width: 'auto', padding: 6 }}>
              <NavIcon name={collapsed ? 'expand' : 'collapse'} />
            </button>
          </div>
          {NAV_ITEMS.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.to === '/' || !!item.end}
              className="nav-link"
              title={collapsed ? item.label : undefined}
              style={(state) => ({
                ...navLinkStyle(state),
                ...(item.child && { marginLeft: 12, padding: '6px 12px', fontSize: 13 }),
              })}
            >
              <NavIcon name={item.icon} size={item.child ? 16 : 18} />
              <NavLabel item={item} collapsed={collapsed} />
            </NavLink>
          ))}
          <div style={{ marginTop: 'auto', paddingTop: 8, borderTop: '1px solid #1e2433' }}>
            {collapsed ? (
              <button type="button" className="side-btn" onClick={toggleTheme}
                title={theme === 'light' ? 'Dark theme' : 'Light theme'} aria-label={theme === 'light' ? 'Dark theme' : 'Light theme'}>
                <NavIcon name={theme === 'light' ? 'moon' : 'sun'} />
              </button>
            ) : (
              // Two-way switch, as in the approved mockup.
              <div className="theme-switch" style={{ display: 'flex', gap: 4, padding: 4, background: '#0f172a', borderRadius: 10 }}>
                {[['light', 'sun', 'Light mode'], ['dark', 'moon', 'Dark mode']].map(([value, icon, label]) => (
                  <button key={value} type="button" onClick={() => setTheme(value)} aria-pressed={theme === value}
                    className={theme === value ? 'neu-btn' : undefined}
                    style={{ flex: 1, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6,
                      border: 'none', borderRadius: 8, padding: '7px 6px', fontSize: 13, fontWeight: 700, cursor: 'pointer',
                      background: theme === value ? '#1e2433' : 'transparent', color: theme === value ? '#e2e8f0' : '#64748b' }}>
                    <NavIcon name={icon} size={15} />{label}
                  </button>
                ))}
              </div>
            )}
          </div>
        </nav>

        {/* Top nav bar (mobile) */}
        <nav id="topbar">
          <span style={{ fontWeight: 800, fontSize: 14, color: '#e2e8f0', marginRight: 8 }}>{farmName}</span>
          {NAV_ITEMS.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.to === '/' || !!item.end}
              style={({ isActive }) => ({
                display: 'inline-flex', alignItems: 'center', gap: 6,
                padding: '5px 10px',
                borderRadius: 6,
                color: isActive ? '#fff' : '#94a3b8',
                background: isActive ? '#1e40af' : '#1e2433',
                textDecoration: 'none',
                fontSize: 13,
                fontWeight: isActive ? 700 : 400,
              })}
            >
              <NavIcon name={item.icon} size={15} />
              <NavLabel item={item} />
            </NavLink>
          ))}
          <button type="button" onClick={toggleTheme} aria-label={theme === 'light' ? 'Dark theme' : 'Light theme'}
            title={theme === 'light' ? 'Dark theme' : 'Light theme'}
            style={{ display: 'inline-flex', alignItems: 'center', background: '#1e2433', color: '#94a3b8', border: 'none', borderRadius: 6, padding: '6px 8px', cursor: 'pointer' }}>
            <NavIcon name={theme === 'light' ? 'moon' : 'sun'} size={15} />
          </button>
        </nav>

        {/* Main content */}
        <main id="main">
          <Routes>
            <Route path="/"                element={<Dashboard />} />
            <Route path="/fleet"           element={<Fleet />} />
            <Route path="/fleet/queue"     element={<PrintQueue />} />
            <Route path="/printers"        element={<Printers />} />
            <Route path="/printers/:id"    element={<PrinterDetail />} />
            <Route path="/projects"        element={<Projects />} />
            <Route path="/parts/:id/audit" element={<PartAudit />} />
            <Route path="/jobs"            element={<Jobs />} />
            <Route path="/schedule"        element={<Schedule />} />
            <Route path="/decommissioned"  element={<Decommissioned />} />
            <Route path="/settings"        element={<Settings />} />
          </Routes>
        </main>
      </div>
    </BrowserRouter>
  );
}
