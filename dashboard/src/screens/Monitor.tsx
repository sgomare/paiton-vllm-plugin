/**
 * The monitor screen: a hero row with live decode/prefill speed on the left and the
 * server cards on the right, then Strata-style metric tiles for the GPUs (load, VRAM,
 * temp, power) and the host (PCIe, CPU, disk, RAM), then the queue/cache cards,
 * host-measured chat totals and the recent request log. The same "server numbers win,
 * host sensors fill gaps" merge Strata's dashboard uses.
 */
import { Sparkline } from '../components/charts';
import { Badge, Empty, Icon, Notice } from '../components/ui';
import { useStore } from '../lib/store';
import type { GpuReading, ServerProjection } from '../lib/types';
import { humanDuration, humanNumber, timeOfDay } from './format';

function StatCard({ label, value, unit }: { label: string; value: string; unit?: string }) {
  return (
    <div className="card stat-card">
      <span className="stat-label">{label}</span>
      <span className="stat-value">{value}{unit ? <span className="stat-unit"> {unit}</span> : null}</span>
    </div>
  );
}

/** One Strata-style metric tile: icon + label, big value, and a per-reading sub line. */
function Tile({ icon, label, value, unit, sub }: { icon: string; label: string; value: string; unit?: string | null; sub?: string | null }) {
  return (
    <div className="card tile">
      <div className="tile-head">
        <Icon name={icon} size={14} />
        <span className="tile-label">{label}</span>
      </div>
      <div className="tile-value">
        {value}
        {unit ? <span className="tile-unit"> {unit}</span> : null}
      </div>
      {sub ? <div className="tile-sub">{sub}</div> : null}
    </div>
  );
}

function ServerCard({ projection }: { projection: ServerProjection }) {
  const phaseTone = projection.phase === 'generating' ? 'accent' : projection.phase === 'idle' ? 'ok' : 'info';
  return (
    <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 8, flex: 1 }}>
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
        <span className="small muted">speed</span>
        <span className="small num">
          {projection.decodeTps !== null ? `${projection.decodeTps.toFixed(1)} t/s decode` : '— t/s decode'}
          {` · ${projection.prefillTps !== null ? `${humanNumber(projection.prefillTps)} t/s prefill` : '— t/s prefill'}`}
        </span>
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
  const system = monitor.hardware.system ?? null;
  const history = monitor.history;
  const lastPoint = history.length ? history[history.length - 1] : null;

  // Strata's tile pattern: an aggregate value on top, the per-GPU reading under it.
  const picked = <T,>(pick: (gpu: GpuReading) => T | null): T[] =>
    gpus.map(pick).filter((value): value is T => value !== null);
  const sum = (pick: (gpu: GpuReading) => number | null) => {
    const values = picked(pick);
    return values.length ? values.reduce((a, b) => a + b, 0) : null;
  };
  const mean = (pick: (gpu: GpuReading) => number | null) => {
    const values = picked(pick);
    return values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
  };
  const hottest = (pick: (gpu: GpuReading) => number | null) => {
    const values = picked(pick);
    return values.length ? Math.max(...values) : null;
  };
  const perGpu = (render: (gpu: GpuReading) => string) =>
    gpus.map((gpu) => `GPU ${gpu.index} ${render(gpu)}`).join(' · ');
  const pct = (value: number | null) => (value === null ? '—' : `${Math.round(value)}%`);
  const vramUsed = sum((gpu) => gpu.vramUsedGb);
  const vramTotal = sum((gpu) => gpu.vramTotalGb);
  const gpuTemp = hottest((gpu) => gpu.tempC);
  const gpuPower = sum((gpu) => gpu.powerW);
  const pcieGpu = gpus.filter((gpu) => gpu.pcieGen !== null).sort((a, b) => (b.pcieGen ?? 0) - (a.pcieGen ?? 0))[0] ?? null;
  const cpuLoad = system?.cpuLoadPct ?? null;
  const diskRead = system?.diskReadMbs ?? null;
  const diskWrite = system?.diskWriteMbs ?? null;

  return (
    <div className="page page-wide">
      {monitor.hardware.source === null ? (
        <div style={{ marginBottom: 14 }}>
          <Notice>
            No GPU sensors: {monitor.hardware.error ?? 'neither rocm-smi nor amd-smi is available on this host'}.
            vLLM numbers below still come from the running servers.
          </Notice>
        </div>
      ) : null}

      <div className="grid cols-2">
        <div className="card stat-card" style={{ gap: 12 }}>
          <div>
            <span className="stat-label">Decode</span>
            <div className="row" style={{ gap: 10 }}>
              <Sparkline values={history.map((point) => point.decodeTps)} color="var(--pd-accent)" />
              <span className="stat-value">
                {lastPoint && lastPoint.decodeTps !== null ? lastPoint.decodeTps.toFixed(1) : '—'}
                <span className="stat-unit"> tok/s</span>
              </span>
            </div>
          </div>
          <div>
            <span className="stat-label">Prefill</span>
            <div className="row" style={{ gap: 10 }}>
              <Sparkline values={history.map((point) => point.prefillTps)} color="var(--pd-info)" />
              <span className="stat-value">
                {lastPoint && lastPoint.prefillTps !== null ? humanNumber(lastPoint.prefillTps) : '—'}
                <span className="stat-unit"> tok/s</span>
              </span>
            </div>
          </div>
        </div>
        <div className="col" style={{ gap: 14 }}>
          {monitor.servers.length === 0 ? (
            <div className="card"><Empty icon="servers" title="Nothing is serving">Start a model from the library.</Empty></div>
          ) : (
            monitor.servers.map((projection) => <ServerCard key={projection.id} projection={projection} />)
          )}
        </div>
      </div>

      <div className="section-head">
        <span className="section-title">GPUs</span>
        <span className="section-sub">{monitor.hardware.source ?? 'GPU sensors'}, sampled every 5 s</span>
      </div>
      {gpus.length === 0 ? (
        <div className="card"><Empty icon="cpu" title="No AMD GPU detected">The dashboard runs on the machine that hosts the launchers; rocm-smi or amd-smi reports its cards.</Empty></div>
      ) : (
        <div className="tile-grid">
          <Tile icon="spark" label="GPU load" value={pct(mean((gpu) => gpu.utilizationPct))} sub={perGpu((gpu) => pct(gpu.utilizationPct))} />
          <Tile
            icon="memory"
            label="VRAM"
            value={vramUsed === null ? '—' : vramUsed.toFixed(1)}
            unit={vramTotal === null ? 'GB' : `/ ${vramTotal.toFixed(0)} GB`}
            sub={perGpu((gpu) => (gpu.vramUsedGb === null ? '—' : `${gpu.vramUsedGb.toFixed(1)} GB`))}
          />
          <Tile icon="temperature" label="GPU temp" value={gpuTemp === null ? '—' : gpuTemp.toFixed(0)} unit={gpuTemp === null ? null : '°C'} sub={perGpu((gpu) => `${gpu.tempC === null ? '—' : gpu.tempC.toFixed(0)}°`)} />
          <Tile
            icon="power"
            label="Power"
            value={gpuPower === null ? '—' : gpuPower.toFixed(0)}
            unit={gpuPower === null ? null : 'W'}
            sub={perGpu((gpu) => (gpu.powerW === null ? '—' : `${gpu.powerW.toFixed(0)} W${gpu.powerLimitW !== null ? ` of ${gpu.powerLimitW.toFixed(0)} W limit` : ''}`))}
          />
        </div>
      )}

      <div className="section-head">
        <span className="section-title">Host</span>
        <span className="section-sub">this machine, sampled every second</span>
      </div>
      <div className="tile-grid">
        <Tile
          icon="link"
          label="PCIe"
          value={pcieGpu ? `Gen${pcieGpu.pcieGen}` : '—'}
          unit={pcieGpu ? `x${pcieGpu.pcieWidth}` : null}
          sub={gpus.length ? perGpu((gpu) => (gpu.pcieGen === null ? '—' : `Gen${gpu.pcieGen} x${gpu.pcieWidth}${gpu.pcieWidthMax !== null ? ` of x${gpu.pcieWidthMax}` : ''}`)) : null}
        />
        <Tile
          icon="cpu"
          label="CPU"
          value={cpuLoad === null ? '—' : `${cpuLoad}%`}
          unit={cpuLoad === null ? null : '%'}
          sub={system ? `${system.cpuCores ?? '?'} cores · ${system.cpuThreads} threads` : null}
        />
        <Tile
          icon="disk"
          label="Disk read"
          value={diskRead === null ? '—' : diskRead.toFixed(1)}
          unit={diskRead === null ? null : 'MB/s'}
          sub={diskWrite === null ? null : `write ${diskWrite.toFixed(1)} MB/s`}
        />
        <Tile
          icon="memory"
          label="System RAM"
          value={system ? `${system.ramUsedGb.toFixed(1)} / ${system.ramTotalGb.toFixed(0)} GB` : '—'}
          sub={system && system.ramTotalGb > 0 ? `${Math.round((system.ramUsedGb / system.ramTotalGb) * 100)}% used` : null}
        />
      </div>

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
        <StatCard label="Chat requests" value={humanNumber(monitor.totals.requests)} />
        <StatCard label="Server requests" value={humanNumber(monitor.totals.requestsServed)} />
        <StatCard label="Tokens in" value={humanNumber(monitor.totals.tokensIn)} />
        <StatCard label="Tokens out" value={humanNumber(monitor.totals.tokensOut)} />
        <StatCard label="Avg decode" value={monitor.totals.avgTps !== null ? String(monitor.totals.avgTps) : '—'} unit="tok/s" />
        <StatCard label="Avg first token" value={monitor.totals.avgTtftMs !== null ? String(monitor.totals.avgTtftMs) : '—'} unit="ms" />
        {monitor.totals.promptReusePct !== null ? <StatCard label="Prompt reused" value={`${monitor.totals.promptReusePct.toFixed(1)}%`} /> : null}
        {monitor.totals.specAcceptPct !== null ? <StatCard label="Draft accepted" value={`${monitor.totals.specAcceptPct.toFixed(1)}%`} /> : null}
      </div>

      <div className="section-head">
        <span className="section-title">Recent requests</span>
        <span className="section-sub">chat turns from this page · server-side completions count as Server requests above</span>
      </div>
      <div className="card" style={{ padding: 0, overflow: 'auto' }}>
        {monitor.requests.length === 0 ? (
          <Empty icon="spark" title="No chat turns yet">Send a message in the chat and the numbers land here. Requests from other clients never pass through this page — they show up in the Server requests total.</Empty>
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