/** Shapes shared by the dashboard UI and the host (mirrors server/*.mjs). */

export type Category = 'chat' | 'image' | 'video' | '3d' | 'tools';

export interface CatalogFlag {
  id: string;
  arg: string;
  label: string;
  values?: string[];
  bool?: boolean;
  text?: string;
  note?: string;
  default?: string;
}

export interface CatalogLaunch {
  script: string;
  style: 'env' | 'args';
  portEnv?: string | null;
  bindEnv?: string | null;
  containerEnv?: string | null;
  imageEnv?: string | null;
  apiKeyEnv?: string | null;
  cacheEnv?: string | null;
  hfCacheEnv?: string | null;
  portArg?: string | null;
  listenArg?: string | null;
  nameArg?: string | null;
  apiKeyArg?: string | null;
  detachArg?: string | null;
  defaultImage?: string | null;
  detached?: boolean;
  note?: string;
}

export interface CatalogCapabilities {
  vision?: boolean;
  thinking?: boolean;
  thinkingKwargs?: boolean;
  reasoningEffort?: string[];
  tools?: boolean;
  contextMax?: number;
}

export interface CatalogModel {
  id: string;
  name: string;
  family: string;
  category: Category;
  blurb: string;
  guide: string;
  hardware: string;
  highlights: string[];
  legacy?: boolean;
  api?: { model: string; port: number; bindDefault: string; networkHost: boolean };
  container?: string;
  launch?: CatalogLaunch;
  flags?: CatalogFlag[];
  capabilities?: CatalogCapabilities;
  command?: string;
  stopCommand?: string;
  ports?: { port: number; what: string }[];
}

export type ServerStateName = 'stopped' | 'starting' | 'running' | 'stopping' | 'error';
export type Health = 'unknown' | 'healthy' | 'unhealthy';

export interface ServerState {
  id: string;
  name: string;
  category: Category;
  state: ServerStateName;
  origin: 'dashboard' | 'external' | null;
  container: string | null;
  port: number | null;
  bind: string | null;
  image: string | null;
  health: Health;
  pid: number | null;
  startedAt: number | null;
  updatedAt: number;
  error: string | null;
  exitCode: number | null;
  flags: Record<string, string | boolean>;
}

export interface GpuReading {
  index: number;
  name: string | null;
  utilizationPct: number | null;
  vramUsedGb: number | null;
  vramTotalGb: number | null;
  tempC: number | null;
  powerW: number | null;
  powerLimitW: number | null;
  pcieGen: number | null;
  pcieWidth: number | null;
  pcieGenMax: number | null;
  pcieWidthMax: number | null;
}

export interface SystemReading {
  cpuLoadPct: number | null;
  cpuModel: string | null;
  cpuCores: number | null;
  cpuThreads: number | null;
  ramUsedGb: number;
  ramTotalGb: number;
  diskReadMbs: number | null;
  diskWriteMbs: number | null;
}

export interface Hardware {
  source: string | null;
  error?: string | null;
  probedAt?: number;
  gpus: GpuReading[];
  system?: SystemReading | null;
}

export type Phase = 'idle' | 'generating' | 'starting' | 'stopped';

export interface ServerProjection {
  id: string;
  name: string;
  state: ServerStateName;
  origin: 'dashboard' | 'external' | null;
  health: Health;
  container: string | null;
  port: number | null;
  bind: string | null;
  image: string | null;
  model: string | null;
  uptimeS: number | null;
  phase: Phase;
  running: number | null;
  waiting: number | null;
  kvCachePct: number | null;
  decodeTps: number | null;
  prefillTps: number | null;
  /** True while the decode rate is measured live; false when the card holds the last one. */
  decodeLive: boolean;
  /** Cumulative prompt (prefill) tokens the server has processed, from vllm:prompt_tokens_total. */
  promptTokensTotal: number | null;
  error: string | null;
}

export interface RequestRecord {
  serverId: string;
  requestId: string;
  tokensIn: number;
  tokensOut: number;
  durationMs: number;
  ttftMs: number | null;
  outputTps: number | null;
  status: 'done' | 'stopped' | 'error';
  finishedAt: number;
}

export interface HistoryPoint {
  at: number;
  running: number;
  waiting: number;
  kvCachePct: number | null;
  decodeTps: number | null;
  prefillTps: number | null;
}

export interface MonitorTotals {
  tokensIn: number;
  tokensOut: number;
  requests: number;
  ttftMs: number;
  ttftCount: number;
  avgTps: number | null;
  avgTtftMs: number | null;
  promptReusePct: number | null;
  specAcceptPct: number | null;
  requestsServed: number;
}

export interface MonitorSnapshot {
  at: number;
  docker: { available: boolean; error: string | null };
  servers: ServerProjection[];
  hardware: Hardware;
  totals: MonitorTotals;
  requests: RequestRecord[];
  history: HistoryPoint[];
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  reasoning?: string;
  ts: number;
  stats?: {
    tokensIn: number;
    tokensOut: number;
    durationMs: number;
    ttftMs: number | null;
    outputTps: number | null;
    promptTps: number | null;
  };
  error?: string;
}

export interface ChatMeta {
  id: string;
  rev: number;
  createdAt: number;
  updatedAt: number;
  title: string;
  serverId: string | null;
}

export interface Chat extends ChatMeta {
  messages: ChatMessage[];
}

export interface Settings {
  defaultBind: '127.0.0.1' | '0.0.0.0';
  defaultPort: number | null;
  logTail: number;
}

export interface Toast {
  id: string;
  kind: 'info' | 'error' | 'success';
  text: string;
}

/** NDJSON frames from POST /api/chat/stream. */
export type ChatFrame =
  | { type: 'start'; requestId: string; model: string; serverId: string }
  | { type: 'delta'; text: string }
  | { type: 'reasoning'; text: string }
  | { type: 'stats'; tokensIn: number; tokensOut: number; durationMs: number; ttftMs: number | null; outputTps: number; promptTps: number | null }
  | { type: 'done'; finishReason: string; stats: ChatMessage['stats'] | null; stopped?: boolean }
  | { type: 'error'; message: string };