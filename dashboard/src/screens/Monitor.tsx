/**
 * The monitor screen: GPU sensors (rocm-smi), vLLM queue and KV-cache metrics from the running
 * servers, host-measured chat totals and the recent request log. The same "server numbers win,
 * host sensors fill gaps" merge Strata's dashboard uses.
 */
import { Gauge, Sparkline } from '../components/charts';
import { Badge, Empty, Icon, Notice } from '../components/ui';
import { useStore } from '../lib/store';
import type { MonitorSnapshot, ServerProjection } from '../lib/types';
import { humanDuration, humanNumber, timeOfDay } from './format';

function StatCard({ label, value, unit }: { label: string; value: string; unit?: string }) {
  return (
    <div className="card stat-card">
      <span className="stat-label">{label}</span>
      <span className="stat-value">{value}{unit ? <span className="stat-unit"> {unit}</span> : null}</span>
    </div>
  );
}

function GpuCard({ gpu }: { gpu: MonitorSnapshot['hardware']['gpus'][number] }) {
  const vramPct = gpu.vramUsedGb !== null && gpu.vramTotalGb
    ? (gpu.vramUsedGb / gpu.vramTotalGb) * 100 : null;
  return (
    <div className="card gauge-card">
      <Gauge value={gpu.utilizationPct} label={gpu.name ?? `GPU ${gpu.index}`} unit="% use" />
      <div className="col" style={{ gap: 6, flex: 1 }}>
        <div className="row" style={{ gap: 6 }}>
          <Icon name="memory" size={14} />
          <span className="small num">
            {gpu.vramUsedGb !== null ? gpu.vramUsedGb.toFixed(1) : '—'}
            {gpu.vramTotalGb !== null ? ` / ${gpu.vramTotalGb.toFixed(0)} GB` : ''}
          </span>
          {vramPct !== null ? <Badge tone={vramPct > 90 ? 'danger' : vramPct > 70 ? 'warn' : undefined}>{vramPct.toFixed(0)}% VRAM</Badge> : null}
        </div>
        <div className="row" style={{ gap: 6 }}>
          <Icon name="temperature" size={14} />
          <span className="small num">{gpu.tempC !== null ? `${gpu.tempC.toFixed(0)} °C` : '—'}</span>
          <Icon name="power" size={14} />
          <span className="small num">{gpu.powerW !== null ? `${gpu.powerW.toFixed(0)} W` : '—'}</span>
        </div>
      </div>
    </div>
  );
}

function ServerCard({ projection }: { projection: ServerProjection }) {
  const phaseTone = projection.phase === 'generating' ? 'accent' : projection.phase === 'idle' ? 'ok' : 'info';
  return (
    <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div className="row" style={{ gap: 8 }}>
        <span style={{ fontWeight: 650, flex: 1 }}>{projection.name}</span>
        <Badge tone={phaseTone as 'accent' | 'ok' | 'info'}>{projection.phase}</Badge>
        {projection.health === 'unhealthy' ? <Badge tone="warn">API not answering</Badge> : null}
      </div>
      <div className="row wrap" style={{ gap: 12 }} >
        <span className="small muted">queue</span>
        <span className="small num">{projection.running ?? '—'} running · {projection.waiting ?? '—'} waiting</span>
      </div>
      <div className="row wrap" style={{ gap: 12 }}>
        <span className="small muted">KV cache</span>
        <span className="small num">{projection.kvCachePct !== null ? `${projection.kvCachePct.toFixed(1)}%` : '—'}</span>
        <span className="spacer" />
        <span className="small muted">{projection.uptimeS !== null ? `up ${humanDuration(projection.uptimeS)}` : ''}</span>
      </div>
      <div className="mono small muted">{projection.container} · {projection.bind}:{projection.port} · {projection.model}</div>
    </div>
  );
}

export function MonitorScreen() {
  const monitor = useStore((store) => store.monitor);
  const connection = useStore((store) => store.connection);

  if (!monitor) {
    return (
      <div className="page page-wide">
        <div className="card"><Empty icon="monitor" title={connection === 'offline' ? 'The dashboard host is offline' : 'Waiting for the first snapshot…'}>
          Metrics arrive over the event channel once per second.
        </Empty></div>
      </div>
    );
  }

  const gpus = monitor.hardware.gpus ?? [];
  const history = monitor.history;

  return (
    <div className="page page-wide">
      {monitor.hardware.source === null ? (
        <div style={{ marginBottom: 14 }}>
          <Notice>
            No GPU sensors: {monitor.hardware.error ?? 'rocm-smi is not available on this host'}.
            vLLM numbers below still come from the running servers.
          </Notice>
        </div>
      ) : null}

      <div className="section-head">
        <span className="section-title">GPUs</span>
        <span className="section-sub">rocm-smi, sampled every 5 s</span>
      </div>
      {gpus.length === 0 ? (
        <div className="card"><Empty icon="cpu" title="No AMD GPU detected">The dashboard runs on the machine that hosts the launchers; rocm-smi reports its cards.</Empty></div>
      ) : (
        <div className="gauge-row">
          {gpus.map((gpu) => <GpuCard key={gpu.index} gpu={gpu} />)}
        </div>
      )}

      <div className="section-head">
        <span className="section-title">Servers</span>
        <span className="section-sub">phase, queue and KV cache from each vLLM server's /metrics</span>
      </div>
      {monitor.servers.length === 0 ? (
        <div className="card"><Empty icon="servers" title="Nothing is serving">Start a model from the library.</Empty></div>
      ) : (
        <div className="grid cols-2">
          {monitor.servers.map((projection) => <ServerCard key={projection.id} projection={projection} />)}
        </div>
      )}

      <div className="section-head">
        <span className="section-title">Throughput</span>
        <span className="section-sub">last {history.length} seconds</span>
      </div>
      <div className="grid cols-4">
        <div className="card stat-card">
          <span className="stat-label">Requests in queue</span>
          <div className="row" style={{ gap: 10 }}>
            <Sparkline values={history.map((point) => point.running)} color="var(--pd-accent)" />
            <span className="stat-value">{history.length ? history[history.length - 1].running : 0}</span>
          </div>
        </div>
        <div className="card stat-card">
          <span className="stat-label">Waiting</span>
          <div className="row" style={{ gap: 10 }}>
            <Sparkline values={history.map((point) => point.waiting)} color="var(--pd-info)" />
            <span className="stat-value">{history.length ? history[history.length - 1].waiting : 0}</span>
          </div>
        </div>
        <div className="card stat-card">
          <span className="stat-label">KV cache</span>
          <div className="row" style={{ gap: 10 }}>
            <Sparkline values={history.map((point) => point.kvCachePct)} max={100} color="var(--pd-warn)" />
            <span className="stat-value">
              {history.length && history[history.length - 1].kvCachePct !== null
                ? `${history[history.length - 1].kvCachePct?.toFixed(0)}%` : '—'}
            </span>
          </div>
        </div>
        <div className="card stat-card">
          <span className="stat-label">Docker</span>
          <span className="stat-value" style={{ fontSize: 15 }}>
            {monitor.docker.available ? <Badge tone="ok">available</Badge> : <Badge tone="danger">not available</Badge>}
          </span>
          {!monitor.docker.available && monitor.docker.error ? (
            <span className="muted small">{monitor.docker.error}</span>
          ) : null}
        </div>
      </div>

      <div className="section-head">
        <span className="section-title">Session totals</span>
        <span className="section-sub">measured by the dashboard host across chat turns</span>
      </div>
      <div className="grid cols-4">
        <StatCard label="Requests" value={humanNumber(monitor.totals.requests)} />
        <StatCard label="Tokens in" value={humanNumber(monitor.totals.tokensIn)} />
        <StatCard label="Tokens out" value={humanNumber(monitor.totals.tokensOut)} />
        <StatCard label="Avg decode" value={monitor.totals.avgTps !== null ? String(monitor.totals.avgTps) : '—'} unit="tok/s" />
        <StatCard label="Avg first token" value={monitor.totals.avgTtftMs !== null ? String(monitor.totals.avgTtftMs) : '—'} unit="ms" />
      </div>

      <div className="section-head">
        <span className="section-title">Recent requests</span>
        <span className="section-sub">newest first</span>
      </div>
      <div className="card" style={{ padding: 0, overflow: 'auto' }}>
        {monitor.requests.length === 0 ? (
          <Empty icon="spark" title="No chat turns yet">Send a message in the chat and the numbers land here.</Empty>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Finished</th>
                <th>Server</th>
                <th>Status</th>
                <th>Tokens in / out</th>
                <th>tok/s</th>
                <th>First token</th>
                <th>Duration</th>
              </tr>
            </thead>
            <tbody>
              {monitor.requests.map((request) => (
                <tr key={request.requestId}>
                  <td className="small num">{timeOfDay(request.finishedAt)}</td>
                  <td className="small">{request.serverId}</td>
                  <td>
                    {request.status === 'done' ? <Badge tone="ok">done</Badge>
                      : request.status === 'stopped' ? <Badge tone="warn">stopped</Badge>
                      : <Badge tone="danger">error</Badge>}
                  </td>
                  <td className="small num">{humanNumber(request.tokensIn)} / {humanNumber(request.tokensOut)}</td>
                  <td className="small num">{request.outputTps !== null ? request.outputTps.toFixed(1) : '—'}</td>
                  <td className="small num">{request.ttftMs !== null ? `${Math.round(request.ttftMs)} ms` : '—'}</td>
                  <td className="small num">{(request.durationMs / 1000).toFixed(1)} s</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}