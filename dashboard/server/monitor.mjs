/**
 * The monitor: one snapshot per second, pushed as a replaceable SSE event (Strata's pattern).
 * Numbers come from three sources, merged with "the server's own numbers win":
 *  1. the vLLM server: GET /health and GET /metrics (Prometheus text)
 *  2. the host: rocm-smi or amd-smi for GPU sensors, /proc for CPU/disk/RAM
 *     (best effort; null when the tool is missing)
 *  3. chat turns recorded by the proxy (tokens, TTFT, tok/s)
 */
import { run } from './util.mjs';
import { probeServer } from './proxy.mjs';
import { createSystemSampler, pcieLink } from './hardware.mjs';

const HISTORY_MAX = 60;
const REQUESTS_MAX = 60;
const HARDWARE_MS = 5000;

export function parsePrometheus(text) {
  const values = {};
  for (const line of text.split('\n')) {
    if (!line || line.startsWith('#')) continue;
    const match = /^(vllm:[a-z_]+)(?:\{[^}]*\})?\s+([-\d.eE+]+)/.exec(line);
    if (!match) continue;
    // The same metric can appear once per engine label; totals sum across engines.
    const value = Number(match[2]);
    values[match[1]] = (values[match[1]] ?? 0) + value;
  }
  return values;
}

/**
 * The first metric value whose name matches one of the patterns. vLLM has renamed its
 * metrics across releases, so each lookup accepts several spellings.
 */
export function pickMetric(values, ...patterns) {
  for (const pattern of patterns) {
    for (const [name, value] of Object.entries(values)) {
      if (pattern.test(name)) return value;
    }
  }
  return null;
}

/**
 * The canonical metric lookups for one /metrics dump. Exact *_total names first (the
 * dumps also carry _created gauges and histogram buckets/sums with similar names),
 * with anchored legacy fallbacks for older vLLM releases.
 */
export function pickServerMetrics(values) {
  return {
    prompt: pickMetric(values, /prompt_tokens_total/, /^vllm:prompt_tokens$/),
    generation: pickMetric(values, /generation_tokens_total/, /^vllm:generation_tokens$/, /completion_tokens_total/),
    hits: pickMetric(values, /^vllm:prefix_cache_hits_total$/, /^vllm:gpu_prefix_cache_hits_total$/),
    queries: pickMetric(values, /^vllm:prefix_cache_queries_total$/, /^vllm:gpu_prefix_cache_queries_total$/),
    draft: pickMetric(values, /spec_decode_num_draft_tokens_total/),
    accepted: pickMetric(values, /spec_decode_num_accepted_tokens_total/),
    // Recent vLLM renamed the KV-cache gauge from gpu_cache_usage_perc to kv_cache_usage_perc.
    cachePct: pickMetric(values, /^vllm:gpu_cache_usage_perc$/, /^vllm:kv_cache_usage_perc$/),
    // Completed requests, summed over the finished_reason labels.
    requests: pickMetric(values, /^vllm:request_success_total$/),
  };
}

/**
 * Token rates between two /metrics samples. Counters are cumulative; a negative delta
 * means the server restarted, not traffic, so it reports null instead.
 */
export function counterRates(prev, next) {
  if (!prev || next.prompt === null || next.generation === null) return { decodeTps: null, prefillTps: null, restart: false };
  const seconds = (next.at - prev.at) / 1000;
  const generationDelta = next.generation - prev.generation;
  const promptDelta = next.prompt - prev.prompt;
  // Counters that went backwards mean the server restarted, not traffic.
  const restart = generationDelta < 0 || promptDelta < 0;
  if (seconds <= 0.2) return { decodeTps: null, prefillTps: null, restart: false };
  return {
    decodeTps: !restart ? Number((generationDelta / seconds).toFixed(1)) : null,
    prefillTps: !restart ? Number((promptDelta / seconds).toFixed(1)) : null,
    restart,
  };
}

function parseRocmSmi(text) {
  const gpus = new Map();
  const gpu = (index) => {
    if (!gpus.has(index)) gpus.set(index, { index, name: null, utilizationPct: null, vramUsedGb: null, vramTotalGb: null, tempC: null, powerW: null });
    return gpus.get(index);
  };
  let match;
  // Classic rocm-smi layout ("GPU[0] : GPU use (%): 42"), tolerant about spacing/colons.
  const reUse = /GPU\[(\d+)\]\s*:?\s*GPU use[^:]*:\s*([\d.]+)/g;
  while ((match = reUse.exec(text))) gpu(Number(match[1])).utilizationPct = Number(match[2]);
  const reVramUsed = /GPU\[(\d+)\]\s*:?\s*VRAM Total Used Memory[^:]*\(B\):\s*(\d+)/g;
  while ((match = reVramUsed.exec(text))) gpu(Number(match[1])).vramUsedGb = Number(match[2]) / 1024 ** 3;
  const reVramTotal = /GPU\[(\d+)\]\s*:?\s*VRAM Total Memory[^:]*\(B\):\s*(\d+)/g;
  while ((match = reVramTotal.exec(text))) gpu(Number(match[1])).vramTotalGb = Number(match[2]) / 1024 ** 3;
  const reTemp = /GPU\[(\d+)\]\s*:?\s*Temperature[^:]*\(C\):\s*([\d.]+)/g;
  while ((match = reTemp.exec(text))) gpu(Number(match[1])).tempC = Number(match[2]);
  const rePower = /GPU\[(\d+)\]\s*:?\s*[^\n:]*Power[^\n:]*\(W\):\s*([\d.]+)/g;
  while ((match = rePower.exec(text))) gpu(Number(match[1])).powerW = Number(match[2]);
  const reName = /Card (?:series|model):\s*(.+)/;
  const nameMatch = reName.exec(text);
  if (nameMatch) for (const entry of gpus.values()) entry.name = entry.name ?? nameMatch[1].trim();
  return [...gpus.values()];
}

// Where rocm-smi might live. Services and non-login shells often miss /opt/rocm/bin,
// and PAITON_ROCM_SMI overrides everything for unusual installs.
const ROCM_SMI_CANDIDATES = [
  process.env.PAITON_ROCM_SMI,
  'rocm-smi',
  '/opt/rocm/bin/rocm-smi',
  '/usr/bin/rocm-smi',
  '/usr/local/bin/rocm-smi',
].filter((entry) => Boolean(entry));

// amd-smi is the ROCm 6.1+ replacement for rocm-smi; same candidate dance.
const AMD_SMI_CANDIDATES = [
  process.env.PAITON_AMD_SMI,
  'amd-smi',
  '/opt/rocm/bin/amd-smi',
  '/usr/bin/amd-smi',
  '/usr/local/bin/amd-smi',
].filter((entry) => Boolean(entry));

const UNIT_TOKEN = /^(W|°C|C|%|MHz|MB|GB|TB|B|ns|ms|s)$/;

/**
 * `amd-smi monitor` prints one row per GPU under a dynamic header, e.g.:
 *   GPU XCP POWER GPU_T MEM_T GFX_CLK GFX% MEM% ENC% DEC% VRAM_USAGE
 *   0 0 183 W 49 °C 48 °C 1427 MHz 0 % 0 % N/A 0 % 0.3/192.0 GB
 * APUs label the last column GTT_USAGE instead. Units may ride as separate tokens,
 * used/total pairs may split across tokens ("0.5/ 48.0 GB"), and N/A stays null.
 */
export function parseAmdSmiMonitor(text) {
  const gpus = new Map();
  let header = null;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    if (header === null) {
      if (/^GPU(\s|$)/.test(line) && /(VRAM_USAGE|GTT_USAGE|GFX%|POWER)/.test(line)) header = line.split(/\s+/);
      continue;
    }
    if (!/^\d+(\s|$)/.test(line)) continue;
    const tokens = line.split(/\s+/);
    const index = Number(tokens[0]);
    const entry = gpus.get(index) ?? {
      index, name: null, utilizationPct: null, vramUsedGb: null, vramTotalGb: null,
      tempC: null, powerW: null, powerLimitW: null, pcieGen: null, pcieWidth: null, pcieGenMax: null, pcieWidthMax: null,
    };
    // Walk the tokens after the index, pairing each value with a following unit token.
    const values = [];
    let i = 1;
    while (i < tokens.length) {
      const pair = /^(-?[\d.]+)\/\s*([\d.]+)?$/.exec(tokens[i]);
      if (pair) {
        // used/total: the total sits in this token or the next one, the unit after that
        let total = pair[2] !== undefined ? Number(pair[2]) : null;
        let unit = '';
        i += 1;
        if (total === null && i < tokens.length && /^[\d.]+$/.test(tokens[i])) { total = Number(tokens[i]); i += 1; }
        if (i < tokens.length && UNIT_TOKEN.test(tokens[i])) { unit = tokens[i]; i += 1; }
        values.push({ used: Number(pair[1]), total, unit });
        continue;
      }
      const match = /^(-?[\d.]+)([A-Za-z°%µ]*)$/.exec(tokens[i]);
      if (match) {
        let unit = match[2];
        i += 1;
        if (!unit && i < tokens.length && UNIT_TOKEN.test(tokens[i])) { unit = tokens[i]; i += 1; }
        values.push({ value: Number(match[1]), unit });
        continue;
      }
      values.push(null); // N/A or anything else: keep the column alignment
      i += 1;
    }
    const toGb = (value, unit) => (unit === 'GB' ? value : unit === 'TB' ? value * 1024 : unit === 'MB' ? value / 1024 : value);
    header.forEach((columnName, position) => {
      if (position === 0) return; // the GPU index column
      const value = values[position - 1];
      if (!value) return;
      switch (columnName) {
        case 'POWER': if (value.value !== undefined) entry.powerW = value.value; break;
        case 'GPU_T': case 'TEMP': if (value.value !== undefined) entry.tempC = value.value; break;
        case 'GFX%': case 'GPU%': if (value.value !== undefined) entry.utilizationPct = value.value; break;
        case 'VRAM_USAGE': case 'GTT_USAGE':
          entry.vramUsedGb = toGb(value.used, value.unit);
          if (value.total !== null) entry.vramTotalGb = toGb(value.total, value.unit);
          break;
        case 'VRAM_USED': if (value.value !== undefined) entry.vramUsedGb = toGb(value.value, value.unit); break;
        case 'VRAM_TOTAL': if (value.value !== undefined) entry.vramTotalGb = toGb(value.value, value.unit); break;
        default: break;
      }
    });
    gpus.set(index, entry);
  }
  return [...gpus.values()];
}

/**
 * `amd-smi static` has one block per GPU ("GPU: 0"): MARKET_NAME, the VRAM section's
 * SIZE, the power limit and the PCI address. Names and limits are cached by the caller
 * because the command is heavy; the PCI address feeds the sysfs PCIe link probe.
 */
export function parseAmdSmiStatic(text) {
  const names = new Map();
  let current = null;
  let inVram = false;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    const gpuHeader = /^GPU:\s*(\d+)$/.exec(line);
    if (gpuHeader) {
      current = Number(gpuHeader[1]);
      if (!names.has(current)) names.set(current, { name: null, vramTotalGb: null, powerLimitW: null, bdf: null });
      inVram = false;
      continue;
    }
    if (current === null) continue;
    if (/^VRAM:/.test(line)) { inVram = true; continue; }
    if (/^[A-Z][A-Z_0-9]*:$/.test(line)) inVram = false; // any other section ends VRAM
    const entry = names.get(current);
    const market = /^MARKET_NAME:\s*(.+)$/.exec(line);
    if (market) entry.name = market[1].trim();
    const power = /^MAX_POWER_LIMIT:\s*([\d.]+)\s*W$/.exec(line);
    if (power && entry.powerLimitW === null) entry.powerLimitW = Number(power[1]);
    const bdf = /^BDF:\s*([0-9a-fA-F]{4}:[0-9a-fA-F]{2}:[0-9a-fA-F]{2}\.\d)$/.exec(line);
    if (bdf && entry.bdf === null) entry.bdf = bdf[1];
    if (inVram) {
      const size = /^SIZE:\s*([\d.]+)\s*(MB|GB|TB)$/.exec(line);
      if (size) {
        entry.vramTotalGb = size[2] === 'GB' ? Number(size[1])
          : size[2] === 'TB' ? Number(size[1]) * 1024
          : Number(size[1]) / 1024;
      }
    }
  }
  return names;
}

export function createMonitor({ catalog, supervisor, hub, turns }) {
  const requests = [];
  const history = [];
  const totals = { tokensIn: 0, tokensOut: 0, requests: 0, ttftMs: 0, ttftCount: 0 };
  let hardware = null;
  let hardwareAt = 0;
  let hardwareError = null;
  let timer = null;
  const sampler = createSystemSampler();

  // `amd-smi static` is heavy, so names, limits and PCI addresses are probed at most
  // once a minute and cached; the PCIe link itself is read from sysfs every probe.
  const staticCache = { binary: null, at: 0, info: new Map() };

  function fillStatic(binary, gpus) {
    const apply = (info) => {
      for (const entry of gpus) {
        const facts = info.get(entry.index);
        if (!facts) continue;
        if (facts.name) entry.name = facts.name;
        if (facts.vramTotalGb !== null && entry.vramTotalGb === null) entry.vramTotalGb = facts.vramTotalGb;
        if (facts.powerLimitW !== null) entry.powerLimitW = facts.powerLimitW;
        const link = pcieLink(facts.bdf);
        if (link) {
          entry.pcieGen = link.pcieGen;
          entry.pcieWidth = link.pcieWidth;
          entry.pcieGenMax = link.pcieGenMax;
          entry.pcieWidthMax = link.pcieWidthMax;
        }
      }
    };
    if (staticCache.binary === binary && Date.now() - staticCache.at < 60000) {
      apply(staticCache.info);
      return;
    }
    const result = run(binary, ['static'], { timeoutMs: 8000 });
    if (result.code === 0 && result.stdout.trim()) {
      const info = parseAmdSmiStatic(result.stdout);
      staticCache.binary = binary;
      staticCache.at = Date.now();
      staticCache.info = info;
      apply(info);
    }
  }

  async function probeHardware() {
    const now = Date.now();
    if (now - hardwareAt < HARDWARE_MS) return;
    hardwareAt = now;
    const failures = [];
    const firstLine = (text) => (text || '').trim().split('\n')[0] || 'no output';
    const snippet = (text) => text.trim().split('\n').slice(0, 5).join(' | ').slice(0, 220);

    // 1) rocm-smi (classic layout)
    const rocmArgs = ['--showuse', '--showmeminfo', 'vram', '--showtemp', '--showpower', '--showproductname'];
    for (const binary of ROCM_SMI_CANDIDATES) {
      const result = run(binary, rocmArgs, { timeoutMs: 6000 });
      if (result.error) { failures.push(`${binary}: ${result.error}`); continue; }
      if (result.code !== 0) { failures.push(`${binary}: exit ${result.code} — ${firstLine(result.stderr || result.stdout)}`); continue; }
      if (!result.stdout.trim()) { failures.push(`${binary}: ran but printed nothing`); continue; }
      const gpus = parseRocmSmi(result.stdout);
      if (gpus.length > 0) {
        hardware = { source: binary, probedAt: now, gpus };
        hardwareError = null;
        return;
      }
      failures.push(`${binary}: ran but no GPU readings were recognised. Output starts: ${snippet(result.stdout)}`);
    }

    // 2) amd-smi (ROCm 6.1+ replacement for rocm-smi)
    for (const binary of AMD_SMI_CANDIDATES) {
      const result = run(binary, ['monitor'], { timeoutMs: 6000 });
      if (result.error) { failures.push(`${binary}: ${result.error}`); continue; }
      if (result.code !== 0) { failures.push(`${binary} monitor: exit ${result.code} — ${firstLine(result.stderr || result.stdout)}`); continue; }
      const gpus = parseAmdSmiMonitor(result.stdout);
      if (gpus.length > 0) {
        fillStatic(binary, gpus);
        hardware = { source: binary, probedAt: now, gpus };
        hardwareError = null;
        return;
      }
      failures.push(`${binary} monitor: no rows recognised. Output starts: ${snippet(result.stdout)}`);
    }

    hardware = null;
    hardwareError = `no GPU sensor tool available (tried: ${failures.join('; ')})`;
  }

  async function probeServerMetrics(server, apiKey) {
    const metrics = await probeServer(server, apiKey, '/metrics');
    if (!metrics.ok) return null;
    return parsePrometheus(metrics.body);
  }

  // Server-side throughput: vLLM exposes cumulative token counters on /metrics, so
  // differencing them between snapshots gives decode and prefill rates no matter who
  // calls the API — the chat-turn totals below only see turns the dashboard proxied.
  const rateState = new Map(); // serverId -> { at, prompt, generation, hits, queries, draft, accepted, requests }
  const reuse = { hits: 0, queries: 0 };
  const spec = { draft: 0, accepted: 0 };
  const served = { count: 0 };
  const speedCache = new Map(); // serverId -> last measured rates, held across blind ticks
  // Strata's pattern: the KPI shows the live rate while tokens flow and holds the last
  // non-zero rate while idle, so the number never toggles between 0 and a value.
  const heldSpeed = new Map(); // serverId -> last non-zero rates

  function serverSpeed(serverId, metrics) {
    const at = Date.now();
    const { prompt, generation, hits, queries, draft, accepted, requests } = pickServerMetrics(metrics);
    const prev = rateState.get(serverId);
    const next = { at, prompt, generation, hits, queries, draft, accepted, requests };
    rateState.set(serverId, next);
    // Counters restart with the server: a negative delta means a restart, not traffic.
    if (hits !== null && prev && prev.hits !== null && hits >= prev.hits) reuse.hits += hits - prev.hits;
    if (queries !== null && prev && prev.queries !== null && queries >= prev.queries) reuse.queries += queries - prev.queries;
    if (draft !== null && prev && prev.draft !== null && draft >= prev.draft) spec.draft += draft - prev.draft;
    if (accepted !== null && prev && prev.accepted !== null && accepted >= prev.accepted) spec.accepted += accepted - prev.accepted;
    if (requests !== null && prev && prev.requests !== null && requests >= prev.requests) served.count += requests - prev.requests;
    const rates = counterRates(prev, next);
    if (rates.restart) { speedCache.delete(serverId); heldSpeed.delete(serverId); return { raw: rates, display: rates, live: false, prefillLive: false }; }
    const fresh = rates.decodeTps !== null;
    if (fresh) speedCache.set(serverId, rates);
    // A too-short window holds the last measured rate so the sparkline does not blank.
    const raw = fresh ? rates : (speedCache.get(serverId) ?? rates);
    if (fresh) {
      const merged = { ...(heldSpeed.get(serverId) ?? {}) };
      if (rates.decodeTps > 0) merged.decodeTps = rates.decodeTps;
      if (rates.prefillTps > 0) merged.prefillTps = rates.prefillTps;
      heldSpeed.set(serverId, merged);
    }
    const held = heldSpeed.get(serverId) ?? {};
    return {
      raw,
      display: {
        decodeTps: fresh && rates.decodeTps > 0 ? rates.decodeTps : (held.decodeTps ?? raw.decodeTps),
        prefillTps: fresh && rates.prefillTps > 0 ? rates.prefillTps : (held.prefillTps ?? raw.prefillTps),
      },
      live: fresh && rates.decodeTps > 0,
      prefillLive: fresh && rates.prefillTps > 0,
    };
  }

  /** A blind tick (probe failed): hold the last measured rate for the chart and the
   *  last non-zero rate for the KPI, rather than blanking either. */
  function blindSpeed(serverId) {
    const raw = speedCache.get(serverId) ?? { decodeTps: null, prefillTps: null };
    return { raw, display: heldSpeed.get(serverId) ?? raw, live: false, prefillLive: false };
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
    const system = sampler();
    const servers = supervisor.list();
    const activeByServer = new Map();
    for (const turn of turns.active()) {
      activeByServer.set(turn.serverId, (activeByServer.get(turn.serverId) ?? 0) + 1);
    }

    const projections = [];
    const rawRates = []; // per-second measured rates, for the sparkline history
    await Promise.all(servers.filter((server) => server.state === 'running' || server.state === 'starting').map(async (server) => {
      const apiKey = supervisor.apiKeyFor(server.id);
      const model = catalog.models.find((entry) => entry.id === server.id);
      const metrics = server.state === 'running' ? await probeServerMetrics(server, apiKey) : null;
      const picked = metrics ? pickServerMetrics(metrics) : null;
      if (!metrics) rateState.delete(server.id); // no counters right now: drop stale rates
      const speed = metrics ? serverSpeed(server.id, metrics) : blindSpeed(server.id);
      rawRates.push(speed.raw);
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
        kvCachePct: picked !== null && picked.cachePct !== null ? Math.round(picked.cachePct * 1000) / 10 : null,
        decodeTps: speed.display.decodeTps,
        prefillTps: speed.display.prefillTps,
        decodeLive: speed.live,
        prefillLive: speed.prefillLive,
        error: server.error,
      });
    }));

    // The sparkline history keeps the raw measured rates (idle dips to 0); the KPI
    // cards hold the last value instead, so only the chart shows the idle dips.
    const totalRate = (rates, key) => {
      const values = rates.map((entry) => entry[key]).filter((value) => value !== null);
      return values.length ? Number(values.reduce((sum, value) => sum + value, 0).toFixed(1)) : null;
    };
    const point = {
      at: Date.now(),
      running: projections.reduce((sum, entry) => sum + (entry.running ?? 0), 0),
      waiting: projections.reduce((sum, entry) => sum + (entry.waiting ?? 0), 0),
      kvCachePct: projections.find((entry) => entry.kvCachePct !== null)?.kvCachePct ?? null,
      decodeTps: totalRate(rawRates, 'decodeTps'),
      prefillTps: totalRate(rawRates, 'prefillTps'),
    };
    history.push(point);
    if (history.length > HISTORY_MAX) history.shift();

    return {
      at: Date.now(),
      docker: { available: supervisor.dockerAvailable().available, error: supervisor.dockerAvailable().error },
      servers: projections,
      hardware: hardwareError
        ? { source: null, error: hardwareError, gpus: [], system }
        : { ...(hardware ?? { source: null, gpus: [] }), system },
      totals: {
        ...totals,
        avgTps: totals.requests > 0 ? Number((totals.tokensOut / Math.max(1, requests.reduce((sum, entry) => sum + (entry.durationMs ?? 0) / 1000, 0))).toFixed(1)) : null,
        avgTtftMs: totals.ttftCount > 0 ? Math.round(totals.ttftMs / totals.ttftCount) : null,
        promptReusePct: reuse.queries > 0 ? Math.round((reuse.hits / reuse.queries) * 1000) / 10 : null,
        specAcceptPct: spec.draft > 0 ? Math.round((spec.accepted / spec.draft) * 1000) / 10 : null,
        requestsServed: served.count,
      },
      requests,
      history,
    };
  }

  function startLoops() {
    timer = setInterval(async () => {
      try {
        const frame = await serializedSnapshot();
        hub.send('monitor', frame);
      } catch { /* the next tick tries again */ }
    }, 1000);
    timer.unref?.();
  }

  function stopLoops() {
    if (timer) clearInterval(timer);
  }

  // Never overlap snapshots: the tick handler is async, so a slow snapshot (sync sensor
  // probes, a big /metrics body) would let the next tick start inside the rate window
  // and blank the KPIs. One snapshot at a time, in order.
  let chain = Promise.resolve();
  function serializedSnapshot() {
    const next = chain.then(() => snapshot());
    chain = next.then(() => undefined, () => undefined);
    return next;
  }

  return { snapshot: serializedSnapshot, recordDone, startLoops, stopLoops };
}