/**
 * End-to-end check of the server-derived throughput path: a fake vLLM /metrics endpoint
 * plus a stub supervisor, driven through two real monitor snapshots.
 */
import http from 'node:http';
import { createMonitor } from '../server/monitor.mjs';

const samples = [
  { prompt: 1000, generation: 500, hits: 90, queries: 100, draft: 1000, accepted: 400, requests: 100 },
  { prompt: 1500, generation: 600, hits: 95, queries: 110, draft: 1500, accepted: 700, requests: 110 },
];
let index = 0;
const fake = http.createServer((req, res) => {
  const sample = samples[Math.min(index, samples.length - 1)];
  res.setHeader('content-type', 'text/plain');
  res.end([
    'vllm:num_requests_running 2',
    'vllm:num_requests_waiting 0',
    'vllm:gpu_cache_usage_perc 0.35',
    `vllm:prompt_tokens_total ${sample.prompt}`,
    `vllm:generation_tokens_total ${sample.generation}`,
    `vllm:gpu_prefix_cache_hits_total ${sample.hits}`,
    `vllm:gpu_prefix_cache_queries_total ${sample.queries}`,
    `vllm:spec_decode_num_draft_tokens_total ${sample.draft}`,
    `vllm:spec_decode_num_accepted_tokens_total ${sample.accepted}`,
    `vllm:request_success_total ${sample.requests}`,
    '',
  ].join('\n'));
});
await new Promise((resolve) => fake.listen(0, '127.0.0.1', resolve));
const port = fake.address().port;

const monitor = createMonitor({
  catalog: { models: [] },
  supervisor: {
    list: () => [{
      id: 'fake', name: 'fake', state: 'running', origin: 'external', container: 'fake',
      port, bind: '127.0.0.1', image: null, startedAt: Date.now(), health: 'healthy', error: null,
    }],
    apiKeyFor: () => undefined,
    dockerAvailable: () => ({ available: false, error: null }),
  },
  hub: { send: () => {} },
  turns: { active: () => [] },
});

const first = await monitor.snapshot();
index = 1;
await new Promise((resolve) => setTimeout(resolve, 1100));
const second = await monitor.snapshot();
const projection = second.servers[0];
// Idle tick: the counters stop moving, so the KPI must hold the last measured rate
// (Strata's pattern) instead of toggling to 0.
await new Promise((resolve) => setTimeout(resolve, 1100));
const idle = await monitor.snapshot();
const idleProjection = idle.servers[0];
console.log(JSON.stringify({
  firstDecodeTps: first.servers[0].decodeTps,
  decodeTps: projection.decodeTps,
  decodeLive: projection.decodeLive,
  prefillTps: projection.prefillTps,
  prefillLive: projection.prefillLive,
  kvCachePct: projection.kvCachePct,
  running: projection.running,
  idleDecodeTps: idleProjection.decodeTps,
  idleDecodeLive: idleProjection.decodeLive,
  idlePrefillTps: idleProjection.prefillTps,
  idlePrefillLive: idleProjection.prefillLive,
  idleHistoryDecodeTps: idle.history[idle.history.length - 1].decodeTps,
  promptReusePct: second.totals.promptReusePct,
  specAcceptPct: second.totals.specAcceptPct,
  requestsServed: second.totals.requestsServed,
}, null, 1));

// First sample has no previous counters (null); the second differs over ~1.1 s, so the
// rates land just under the full deltas; prefix-cache reuse is exact (5/10 of the window);
// draft acceptance is exact too (300 accepted of 500 drafted in the window). The idle
// snapshot holds the decode and prefill KPIs at the last rates, but the sparkline
// history dips to 0.
const ok = first.servers[0].decodeTps === null
  && projection.decodeTps > 85 && projection.decodeTps <= 100
  && projection.decodeLive === true
  && projection.prefillTps > 425 && projection.prefillTps <= 500
  && projection.prefillLive === true
  && projection.kvCachePct === 35 && projection.running === 2
  && idleProjection.decodeTps > 85 && idleProjection.decodeTps <= 100
  && idleProjection.decodeLive === false
  && idleProjection.prefillTps > 425 && idleProjection.prefillTps <= 500
  && idleProjection.prefillLive === false
  && idle.history[idle.history.length - 1].decodeTps === 0
  && second.totals.promptReusePct === 50
  && second.totals.specAcceptPct === 60
  && second.totals.requestsServed === 10;
console.log(ok ? 'RATES OK' : 'RATES FAILED');
fake.close();
process.exit(ok ? 0 : 1);