/**
 * The transport trio, ported from Strata's lib/client.ts: JSON requests, the SSE state channel
 * (with watchdog and reconnect) and NDJSON streams for chat turns. Everything is same-origin:
 * the dashboard host owns /api in dev (Vite proxy) and when packaged.
 */

export class ApiError extends Error {
  status: number;
  body: unknown;
  constructor(message: string, status: number, body: unknown) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

async function request(method: string, path: string, body?: unknown): Promise<any> {
  const init: RequestInit = { method, headers: {} };
  if (body !== undefined) {
    (init.headers as Record<string, string>)['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const res = await fetch(path, init);
  const text = await res.text();
  let parsed: unknown = undefined;
  try { parsed = text ? JSON.parse(text) : undefined; } catch { parsed = text; }
  if (!res.ok) {
    const message = (parsed as any)?.error ?? `HTTP ${res.status}`;
    throw new ApiError(String(message), res.status, parsed);
  }
  return parsed;
}

export const api = {
  get: (path: string) => request('GET', path),
  post: (path: string, body?: unknown) => request('POST', path, body),
  put: (path: string, body?: unknown) => request('PUT', path, body),
  del: (path: string) => request('DELETE', path),
};

/** POST and read an NDJSON response, calling onFrame per line. Resolves when the stream ends. */
export async function streamPost(
  path: string,
  body: unknown,
  onFrame: (frame: any) => void,
  signal?: AbortSignal,
): Promise<void> {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok || !res.body) {
    const text = await res.text().catch(() => '');
    let message = `HTTP ${res.status}`;
    try { message = JSON.parse(text)?.error ?? message; } catch { /* plain */ }
    throw new ApiError(message, res.status, text);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let boundary;
    while ((boundary = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, boundary).trim();
      buffer = buffer.slice(boundary + 1);
      if (!line) continue;
      try { onFrame(JSON.parse(line)); } catch { /* partial or non-JSON line */ }
    }
  }
}

export type EventStatus = 'connecting' | 'online' | 'offline';

/**
 * Subscribe to the host's SSE channel. Returns an unsubscribe function.
 * Watchdog: no frame for 10 s means offline (the host pushes monitor frames 1x per second);
 * reconnect every 5 s and call onReconnect so the store can re-bootstrap.
 */
export function onEvent(
  handler: (event: string, payload: any) => void,
  onStatus: (status: EventStatus) => void,
  onReconnect: () => void,
): () => void {
  let source: EventSource | null = null;
  let watchdog: ReturnType<typeof setInterval> | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let closed = false;
  let lastFrameAt = Date.now();
  let wasOffline = false;

  const clearWatchdog = () => {
    if (watchdog) clearInterval(watchdog);
    watchdog = null;
  };

  function connect() {
    if (closed) return;
    onStatus(wasOffline ? 'connecting' : 'connecting');
    source = new EventSource('/api/events');
    source.onopen = () => {
      lastFrameAt = Date.now();
      if (wasOffline) {
        wasOffline = false;
        onReconnect();
      }
      onStatus('online');
      clearWatchdog();
      watchdog = setInterval(() => {
        if (Date.now() - lastFrameAt > 10000) {
          wasOffline = true;
          onStatus('offline');
          source?.close();
          source = null;
          clearWatchdog();
          reconnectTimer = setTimeout(connect, 5000);
        }
      }, 2000);
    };
    source.onmessage = (message) => {
      lastFrameAt = Date.now();
      try { handler('message', JSON.parse(message.data)); } catch { /* ignore */ }
    };
    for (const name of ['servers', 'monitor', 'chats', 'settings', 'log']) {
      source.addEventListener(name, ((message: MessageEvent) => {
        lastFrameAt = Date.now();
        try { handler(name, JSON.parse(message.data)); } catch { /* ignore */ }
      }) as EventListener);
    }
    source.onerror = () => {
      // The watchdog handles detection; onerror fires on every reconnect too.
      lastFrameAt = Date.now();
    };
  }

  connect();

  return () => {
    closed = true;
    clearWatchdog();
    if (reconnectTimer) clearTimeout(reconnectTimer);
    source?.close();
  };
}