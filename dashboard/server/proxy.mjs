/**
 * The inference bridge: the vLLM servers have no CORS headers, so every browser call goes through
 * the dashboard host. Chat turns are translated from OpenAI SSE into the NDJSON frame vocabulary
 * the chat UI consumes (start / reasoning / delta / stats / done / error — the same protocol
 * Strata's host uses), with host-side TTFT and tokens-per-second measurement.
 *
 * Frames are written to the HTTP response that started the turn; SSE carries state events only.
 */
import { serverUrl } from './catalog.mjs';
import { httpGet } from './util.mjs';

const PASS_THROUGH_FIELDS = [
  'temperature', 'top_p', 'max_tokens', 'stop',
  'chat_template_kwargs', 'reasoning_effort', 'presence_penalty', 'frequency_penalty',
];

/**
 * Run one chat turn against a running server.
 *  server: {id, bind, port, modelName}
 *  emit:   (frame) => void — writes one NDJSON frame to the client
 *  signal: AbortSignal from the request (client disconnect) or /api/chat/stop
 */
export async function chatTurn({ server, apiKey, body, emit, signal, monitor, requestId }) {
  const base = serverUrl(server.bind ?? '127.0.0.1', server.port);
  const headers = { 'content-type': 'application/json' };
  if (apiKey) headers.authorization = `Bearer ${apiKey}`;

  const payload = {
    model: server.modelName,
    stream: true,
    stream_options: { include_usage: true },
    messages: body.messages,
  };
  for (const field of PASS_THROUGH_FIELDS) {
    if (body[field] !== undefined && body[field] !== null && body[field] !== '') payload[field] = body[field];
  }

  const controller = new AbortController();
  const onOuterAbort = () => controller.abort();
  signal?.addEventListener('abort', onOuterAbort, { once: true });

  const startedAt = Date.now();
  let firstTokenAt = null;
  let textLength = 0;
  let reasoningLength = 0;
  let tokensIn = 0;
  let tokensOut = 0;
  let finishReason = null;

  try {
    const response = await fetch(`${base}/v1/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: controller.signal,
    });

    if (!response.ok || !response.body) {
      const text = await response.text().catch(() => '');
      let detail = text.slice(0, 400);
      try {
        const parsed = JSON.parse(text);
        detail = parsed?.error?.message ?? detail;
      } catch { /* plain text */ }
      throw Object.assign(new Error(`The server answered ${response.status}: ${detail || response.statusText}`), { status: response.status });
    }

    emit({ type: 'start', requestId, model: payload.model, serverId: server.id });

    const reader = response.body.getReader();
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
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (data === '[DONE]') continue;
        let chunk;
        try { chunk = JSON.parse(data); } catch { continue; }

        const choice = chunk.choices?.[0];
        const delta = choice?.delta ?? {};
        if (typeof delta.content === 'string' && delta.content) {
          if (firstTokenAt === null) firstTokenAt = Date.now();
          textLength += delta.content.length;
          emit({ type: 'delta', text: delta.content });
        }
        if (typeof delta.reasoning_content === 'string' && delta.reasoning_content) {
          if (firstTokenAt === null) firstTokenAt = Date.now();
          reasoningLength += delta.reasoning_content;
          emit({ type: 'reasoning', text: delta.reasoning_content });
        }
        if (chunk.usage) {
          tokensIn = chunk.usage.prompt_tokens ?? tokensIn;
          tokensOut = chunk.usage.completion_tokens ?? tokensOut;
        }
        if (choice?.finish_reason) finishReason = choice.finish_reason;
      }
    }

    const endedAt = Date.now();
    const durationMs = endedAt - startedAt;
    const ttftMs = firstTokenAt === null ? null : firstTokenAt - startedAt;
    // Prefer the server's usage numbers; fall back to a character estimate like Strata's UI does.
    if (!tokensOut) tokensOut = Math.ceil((textLength + reasoningLength) / 4);
    if (!tokensIn) tokensIn = Math.ceil(JSON.stringify(payload.messages ?? []).length / 4);
    const decodeMs = firstTokenAt === null ? durationMs : Math.max(1, endedAt - firstTokenAt);
    const stats = {
      tokensIn,
      tokensOut,
      durationMs,
      ttftMs,
      outputTps: Number((tokensOut / (decodeMs / 1000)).toFixed(1)),
      promptTps: firstTokenAt === null ? null : Number((tokensIn / (Math.max(1, firstTokenAt - startedAt) / 1000)).toFixed(1)),
    };

    emit({ type: 'stats', ...stats });
    emit({ type: 'done', finishReason: finishReason ?? 'stop', stats });
    monitor.recordDone({
      serverId: server.id, requestId,
      tokensIn, tokensOut, durationMs, ttftMs,
      outputTps: stats.outputTps, status: 'done',
    });
    return stats;
  } catch (error) {
    const stopped = error?.name === 'AbortError';
    const partial = {
      serverId: server.id, requestId,
      tokensIn,
      tokensOut: Math.ceil((textLength + reasoningLength) / 4),
      durationMs: Date.now() - startedAt,
      ttftMs: firstTokenAt === null ? null : firstTokenAt - startedAt,
      outputTps: null,
      status: stopped ? 'stopped' : 'error',
    };
    monitor.recordDone(partial);
    if (stopped) {
      emit({ type: 'done', finishReason: 'stopped', stats: null, stopped: true });
      return null;
    }
    emit({ type: 'error', message: String(error?.message ?? error) });
    throw error;
  } finally {
    signal?.removeEventListener('abort', onOuterAbort);
  }
}

/** Raw passthroughs used by the Monitor screen and the connection indicator. */
export async function probeServer(server, apiKey, path) {
  const base = serverUrl(server.bind ?? '127.0.0.1', server.port);
  const headers = {};
  if (apiKey) headers.authorization = `Bearer ${apiKey}`;
  return httpGet(`${base}${path}`, { timeoutMs: 5000, headers });
}

/** In-flight chat turns, so /api/chat/stop can cancel one. */
export function makeTurnRegistry() {
  const turns = new Map(); // requestId -> {controller, serverId}
  return {
    register(requestId, serverId) {
      const controller = new AbortController();
      turns.set(requestId, { controller, serverId });
      controller.signal.addEventListener('abort', () => turns.delete(requestId), { once: true });
      return controller;
    },
    stop(requestId) {
      const turn = turns.get(requestId);
      if (!turn) return false;
      turn.controller.abort();
      turns.delete(requestId);
      return true;
    },
    active() {
      return [...turns.entries()].map(([requestId, turn]) => ({ requestId, serverId: turn.serverId }));
    },
    stopAll() {
      for (const turn of turns.values()) turn.controller.abort();
      turns.clear();
    },
  };
}