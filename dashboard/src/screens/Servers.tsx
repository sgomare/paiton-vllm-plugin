/**
 * The servers screen: every chat model's container, with start/stop, logs and the API key the
 * dashboard uses when proxying chats. Containers started from a terminal show up here too
 * (origin "external").
 */
import { useEffect, useState } from 'react';
import { api } from '../lib/client';
import { navigate } from '../lib/router';
import { newChat, setServerKey, stopServer, useStore } from '../lib/store';
import type { ServerState } from '../lib/types';
import { humanDuration } from './format';
import { Badge, Btn, Dialog, Empty, Field, Icon, Notice, StateBadge } from '../components/ui';

function LogsDialog({ server, onClose }: { server: ServerState; onClose: () => void }) {
  const [lines, setLines] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let alive = true;
    const load = () => {
      void api.get(`/api/servers/${server.id}/logs?tail=300`).then((result) => {
        if (!alive) return;
        setLines(result.lines ?? []);
        setLoading(false);
      }).catch(() => { if (alive) setLoading(false); });
    };
    load();
    const timer = setInterval(load, 2500);
    return () => { alive = false; clearInterval(timer); };
  }, [server.id]);

  return (
    <Dialog title={`Logs — ${server.name}`} onClose={onClose} wide
      footer={<Btn onClick={onClose}>Close</Btn>}>
      <div className="row" style={{ gap: 8 }}>
        <Badge>{server.container ?? 'no container'}</Badge>
        <span className="muted small">refreshes every 2.5 s</span>
      </div>
      <pre className="log-view">{loading ? 'Loading…' : lines.length ? lines.join('\n') : 'No log lines captured yet.'}</pre>
    </Dialog>
  );
}

function KeyDialog({ server, onClose }: { server: ServerState; onClose: () => void }) {
  const [apiKey, setApiKey] = useState('');
  return (
    <Dialog title={`API key — ${server.name}`} onClose={onClose}
      footer={(
        <>
          <Btn onClick={() => { void setServerKey(server.id, '').then(() => onClose()); }}>Clear</Btn>
          <Btn variant="primary" onClick={() => { void setServerKey(server.id, apiKey).then((ok) => { if (ok) onClose(); }); }}>
            <Icon name="key" size={14} /> Save
          </Btn>
        </>
      )}
    >
      <Notice tone="info">
        The dashboard keeps this key in memory (never on disk) and sends it as a Bearer token when it proxies
        chats to the server. Set the same key when starting the server with an API key, or clear it here if the
        server runs without one.
      </Notice>
      <Field label="API key">
        <input className="input" type="password" value={apiKey} placeholder="leave empty to clear"
          onChange={(event) => setApiKey(event.target.value)} />
      </Field>
    </Dialog>
  );
}

export function ServersScreen() {
  const servers = useStore((store) => store.servers);
  const monitor = useStore((store) => store.monitor);
  const docker = useStore((store) => store.docker);
  const [logsFor, setLogsFor] = useState<ServerState | null>(null);
  const [keyFor, setKeyFor] = useState<ServerState | null>(null);

  const list = Object.values(servers);
  const running = list.filter((server) => server.state === 'running' || server.state === 'starting');

  return (
    <div className="page page-wide">
      {!docker.available ? (
        <div style={{ marginBottom: 14 }}>
          <Notice tone="warn">
            Docker is not available on this host{docker.error ? `: ${docker.error}` : ''}. Containers started elsewhere
            would still show up here if their names match the catalog.
          </Notice>
        </div>
      ) : null}

      <div className="section-head">
        <span className="section-title">Running now</span>
        <span className="section-sub">{running.length} server{running.length === 1 ? '' : 's'}</span>
      </div>

      {running.length === 0 ? (
        <div className="card">
          <Empty icon="servers" title="No model server is running">
            Start one from the <a href="#/models">model library</a>, or run a launcher in a terminal —
            the dashboard adopts containers it recognises.
          </Empty>
        </div>
      ) : (
        <div className="card" style={{ padding: 0, overflow: 'auto' }}>
          <table className="table">
            <thead>
              <tr>
                <th>Model</th>
                <th>State</th>
                <th>Container</th>
                <th>Address</th>
                <th>Uptime</th>
                <th>Queue</th>
                <th style={{ textAlign: 'right' }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {running.map((server) => {
                const projection = monitor?.servers.find((entry) => entry.id === server.id);
                return (
                  <tr key={server.id}>
                    <td>
                      <div style={{ fontWeight: 600 }}>{server.name}</div>
                      {server.origin === 'external' ? <span className="muted small">started outside the dashboard</span> : null}
                    </td>
                    <td><StateBadge state={server.state} health={server.health} /></td>
                    <td className="mono small">{server.container}</td>
                    <td className="mono small">{server.bind ?? '127.0.0.1'}:{server.port}</td>
                    <td className="num small">{projection?.uptimeS !== null && projection?.uptimeS !== undefined
                      ? humanDuration(projection.uptimeS) : '—'}</td>
                    <td className="num small">
                      {projection?.running !== null && projection?.running !== undefined
                        ? `${projection.running} running · ${projection.waiting ?? 0} waiting`
                        : '—'}
                    </td>
                    <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                      <Btn size="small" onClick={() => { void newChat(server.id).then((chat) => { if (chat) navigate('chat'); }); }}>
                        <Icon name="chat" size={13} /> Chat
                      </Btn>{' '}
                      <Btn size="small" onClick={() => setLogsFor(server)}><Icon name="logs" size={13} /> Logs</Btn>{' '}
                      <Btn size="small" onClick={() => setKeyFor(server)}><Icon name="key" size={13} /> Key</Btn>{' '}
                      <Btn size="small" variant="danger" onClick={() => { void stopServer(server.id); }}>
                        <Icon name="stop" size={13} /> Stop
                      </Btn>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <div className="section-head">
        <span className="section-title">All catalog servers</span>
        <span className="section-sub">ports and containers come from the launchers in models/</span>
      </div>
      <div className="card" style={{ padding: 0, overflow: 'auto' }}>
        <table className="table">
          <thead>
            <tr>
              <th>Model</th>
              <th>State</th>
              <th>Default port</th>
              <th>Container name</th>
              <th>API model name</th>
            </tr>
          </thead>
          <tbody>
            {list.map((server) => (
              <tr key={server.id} className="clickable" onClick={() => navigate('models')}>
                <td style={{ fontWeight: 550 }}>{server.name}</td>
                <td><StateBadge state={server.state} health={server.health} /></td>
                <td className="mono small num">{server.port}</td>
                <td className="mono small">{server.container}</td>
                <td className="mono small">{server.id}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {logsFor ? <LogsDialog server={logsFor} onClose={() => setLogsFor(null)} /> : null}
      {keyFor ? <KeyDialog server={keyFor} onClose={() => setKeyFor(null)} /> : null}
    </div>
  );
}