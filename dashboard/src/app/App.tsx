/**
 * The app shell: sidebar navigation, top bar and route switching — the same layout shape as
 * Strata's app/App.tsx, without the Tauri/desktop couplings.
 */
import { useEffect, type ReactNode } from 'react';
import { BrandLockup } from '../components/Brand';
import { Icon, Toasts } from '../components/ui';
import { href, useRoute, type RouteName } from '../lib/router';
import { bootstrap, useStore } from '../lib/store';
import { ChatScreen } from '../screens/Chat';
import { ModelsScreen } from '../screens/Models';
import { ServersScreen } from '../screens/Servers';
import { MonitorScreen } from '../screens/Monitor';
import { SettingsScreen } from '../screens/Settings';
import { AboutScreen } from '../screens/About';

const NAV: { route: RouteName; label: string; icon: string }[] = [
  { route: 'chat', label: 'Chat', icon: 'chat' },
  { route: 'models', label: 'Models', icon: 'models' },
  { route: 'servers', label: 'Servers', icon: 'servers' },
  { route: 'monitor', label: 'Monitor', icon: 'monitor' },
  { route: 'settings', label: 'Settings', icon: 'settings' },
  { route: 'about', label: 'About', icon: 'info' },
];

const TITLES: Record<RouteName, { title: string; sub: string }> = {
  chat: { title: 'Chat', sub: 'talk to a running Paiton model' },
  models: { title: 'Models', sub: 'the library, with launch controls' },
  servers: { title: 'Servers', sub: 'containers, logs and API keys' },
  monitor: { title: 'Monitor', sub: 'GPUs, queue and throughput' },
  settings: { title: 'Settings', sub: 'appearance and launch defaults' },
  about: { title: 'About', sub: 'what this dashboard is (read-only)' },
};

function Screen({ route }: { route: RouteName }): ReactNode {
  switch (route) {
    case 'chat': return <ChatScreen />;
    case 'models': return <ModelsScreen />;
    case 'servers': return <ServersScreen />;
    case 'monitor': return <MonitorScreen />;
    case 'settings': return <SettingsScreen />;
    case 'about': return <AboutScreen />;
    default: return null;
  }
}

export function App() {
  const route = useRoute();
  const connection = useStore((store) => store.connection);
  const servers = useStore((store) => store.servers);
  const docker = useStore((store) => store.docker);
  const runningCount = Object.values(servers).filter((server) => server.state === 'running').length;

  useEffect(() => {
    void bootstrap();
  }, []);

  const meta = TITLES[route];

  return (
    <div className="shell">
      <aside className="sidebar">
        <BrandLockup />
        <nav className="nav">
          {NAV.map((entry) => (
            <a key={entry.route} className={`nav-item${route === entry.route ? ' active' : ''}`} href={href(entry.route)}>
              <Icon name={entry.icon} />
              {entry.label}
              {entry.route === 'servers' && runningCount > 0 ? (
                <span className="nav-badge">{runningCount}</span>
              ) : null}
            </a>
          ))}
        </nav>
        <div className="sidebar-foot">
          <div className="conn">
            <span className={`conn-dot ${connection}`} />
            <span>{connection === 'online' ? 'host connected' : connection === 'connecting' ? 'connecting…' : 'host offline'}</span>
          </div>
          <div>Paiton · R9700</div>
        </div>
      </aside>

      <div className="main">
        <header className="topbar">
          <div>
            <div className="topbar-title">{meta.title}</div>
            <div className="topbar-sub">{meta.sub}</div>
          </div>
          <div className="topbar-spacer" />
          {runningCount > 0 ? (
            <span className="badge accent">{runningCount} server{runningCount === 1 ? '' : 's'} running</span>
          ) : null}
          <span
            className={`badge ${docker.available ? 'ok' : 'warn'}`}
            title={docker.available ? 'docker is available on this host' : docker.error ?? 'docker is not available on this host'}
          >
            docker {docker.available ? 'ok' : 'unavailable'}
          </span>
        </header>
        <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
          <Screen route={route} />
        </div>
      </div>

      <Toasts />
    </div>
  );
}