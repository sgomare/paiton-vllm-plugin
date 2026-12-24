/**
 * The monitor: one snapshot per second, pushed as a replaceable SSE event (Strata's pattern).
 * Numbers come from three sources, merged with "the server's own numbers win":
 *  1. the vLLM server: GET /health and GET /metrics (Prometheus text)
 *  2. the host: rocm-smi for GPU sensors (best effort; null when the tool is missing)
 *  3. chat turns recorded by the proxy (tokens, TTFT, tok/s)
 */
import { run } from './util.mjs';
import { probeServer } from './proxy.mjs';

const HISTORY_MAX = 60;
const REQUESTS_MAX = 60;
const HARDWARE_MS = 5000;

function parsePrometheus(text) {
  const values = {};
  for (const line of text.split('\n')) {
    if (!line || line.startsWith('#')) continue;
    const match = /^(vllm:[a-z_]+)(?:\{[^}]*\})?\s+([-\d.eE+]+)/.exec(line);
    if (match) values[match[1]] = Number(match[2]);
  }
  return values;
}

function parseRocmSmi(text) {
  const gpus = new Map();
  const gpu = (index) => {
    if (!gpus.has(index)) gpus.set(index, { index, name: null, utilizationPct: null, vramUsedGb: null, vramTotalGb: null, tempC: null, powerW: null });
    return gpus.get(index);
  };
  let match;
  const reUse = /GPU\[(\d+)\]\s*:\s*GPU use \(%\):\s*([\d.]+)/g;
  while ((match = reUse.exec(text))) gpu(Number(match[1])).utilizationPct = Number(match[2]);
  const reVramUsed = /GPU\[(\d+)\]\s*:\s*VRAM Total Used Memory \(B\):\s*(\d+)/g;
  while ((match = reVramUsed.exec(text))) gpu(Number(match[1])).vramUsedGb = Number(match[2]) / 1024 ** 3;
  const reVramTotal = /GPU\[(\d+)\]\s*:\s*VRAM Total Memory \(B\):\s*(\d+)/g;
  while ((match = reVramTotal.exec(text))) gpu(Number(match[1])).vramTotalGb = Number(match[2]) / 1024 ** 3;
  const reTemp = /GPU\[(\d+)\]\s*:\s*Temperature \(Sensor edge\) \(C\):\s*([\d.]+)/g;
  while ((match = reTemp.exec(text))) gpu(Number(match[1])).tempC = Number(match[2]);
  const rePower = /GPU\[(\d+)\]\s*:\s*Average Graphics Package Power \(W\):\s*([\d.]+)/g;
  while ((match = rePower.exec(text))) gpu(Number(match[1])).powerW = Number(match[2]);
  const reName = /Card (?:series|model):\s*(.+)/;
  const nameMatch = reName.exec(text);
  if (nameMatch) for (const entry of gpus.values()) entry.name = entry.name ?? nameMatch[1].trim();
  return [...gpus.values()];
}

export function createMonitor({ catalog, supervisor, hub, turns }) {
  const requests = [];
  const history = [];
  const totals = { tokensIn: 0, tokensOut: 0, requests: 0, ttftMs: 0, ttftCount: 0 };
  let hardware = null;
  let hardwareAt = 0;
  let hardwareError = null;
  let timer = null;

  async function probeHardware() {
    const now = Date.now();
    if (now - hardwareAt < HARDWARE_MS) return;
    hardwareAt = now;
    const result = run('rocm-smi', ['--showuse', '--showmeminfo', 'vram', '--showtemp', '--showpower', '--showproductname'], { timeoutMs: 6000 });
    if (result.code !== 0 || !result.stdout) {
      hardware = null;
      hardwareError = result.error ?? 'rocm-smi is not available on this host';
      return;
    }
    hardwareError = null;
    hardware = { source: 'rocm-smi', probedAt: now, gpus: parseRocmSmi(result.stdout) };
  }

  async function probeServerMetrics(server, apiKey) {
    const metrics = await probeServer(server, apiKey, '/metrics');
    if (!metrics.ok) return null;
    return parsePrometheus(metrics.body);
  }

  function recordDone(entry) {
    const at = Date.now();
    requests.unshift({ ...entry, finishedAt: at });
    if (requests.length > REQUESTS_MAX) requests.length = REQUESTS_MAX;
    totals.requests += 1;
    totals.tokensIn += entry.tokensIn ?? 0;
    totals.tokensOut += entry.tokensOut ?? 0;
    if (entry.ttftMs !== null && entry.ttftMs !== undefined) {
      totals.ttftMs += entry.ttftMs;
      totals.ttftCount += 1;
    }
  }

  async function snapshot() {
    await probeHardware();
    const servers = supervisor.list();
    const activeByServer = new Map();
    for (const turn of turns.active()) {
      activeByServer.set(turn.serverId, (activeByServer.get(turn.serverId) ?? 0) + 1);
    }

    const projections = [];
    await Promise.all(servers.filter((server) => server.state === 'running' || server.state === 'starting').map(async (server) => {
      const apiKey = supervisor.apiKeyFor(server.id);
      const model = catalog.models.find((entry) => entry.id === server.id);
      const metrics = server.state === 'running' ? await probeServerMetrics(server, apiKey) : null;
      projections.push({
        id: server.id,
        name: server.name,
        state: server.state,
        origin: server.origin,
        health: server.health,
        container: server.container,
        port: server.port,
        bind: server.bind,
        image: server.image,
        model: model?.api?.model ?? null,
        uptimeS: server.startedAt ? (Date.now() - server.startedAt) / 1000 : null,
        phase: (activeByServer.get(server.id) ?? 0) > 0 ? 'generating' : server.state === 'running' ? 'idle' : 'starting',
        running: metrics?.['vllm:num_requests_running'] ?? null,
        waiting: metrics?.['vllm:num_requests_waiting'] ?? null,
        kvCachePct: metrics?.['vllm:gpu_cache_usage_perc'] !== undefined
          ? Math.round((metrics['vllm:gpu_cache_usage_perc'] ?? 0) * 1000) / 10
          : null,
        error: server.error,
      });
    }));

    const point = {
      at: Date.now(),
      running: projections.reduce((sum, entry) => sum + (entry.running ?? 0), 0),
      waiting: projections.reduce((sum, entry) => sum + (entry.waiting ?? 0), 0),
      kvCachePct: projections.find((entry) => entry.kvCachePct !== null)?.kvCachePct ?? null,
    };
    history.push(point);
    if (history.length > HISTORY_MAX) history.shift();

    return {
      at: Date.now(),
      docker: { available: supervisor.dockerAvailable().available, error: supervisor.dockerAvailable().error },
      servers: projections,
      hardware: hardwareError ? { source: null, error: hardwareError, gpus: [] } : (hardware ?? { source: null, gpus: [] }),
      totals: {
        ...totals,
        avgTps: totals.requests > 0 ? Number((totals.tokensOut / Math.max(1, requests.reduce((sum, entry) => sum + (entry.durationMs ?? 0) / 1000, 0))).toFixed(1)) : null,
        avgTtftMs: totals.ttftCount > 0 ? Math.round(totals.ttftMs / totals.ttftCount) : null,
      },
      requests,
      history,
    };
  }

  function startLoops() {
    timer = setInterval(async () => {
      try {
        const frame = await snapshot();
        hub.send('monitor', frame);
      } catch { /* the next tick tries again */ }
    }, 1000);
    timer.unref?.();
  }

  function stopLoops() {
    if (timer) clearInterval(timer);
  }

  return { snapshot, recordDone, startLoops, stopLoops };
}