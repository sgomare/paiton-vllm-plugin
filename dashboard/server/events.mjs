/**
 * EventHub: the single SSE channel every dashboard tab listens on. Ported from Strata's
 * server/util.mjs with the same guards:
 *  - a `: ping` comment every 15 s keeps proxies from closing an idle stream
 *  - REPLACEABLE events (monitor frames, 1 per second) are skipped for sockets that cannot drain
 *  - a client that buffers more than EVENT_BACKLOG_MAX bytes is dropped instead of growing forever
 */
const REPLACEABLE = new Set(['monitor']);
const EVENT_BACKLOG_MAX = 4 * 1024 * 1024;
const PING_MS = 15000;

export class EventHub {
  constructor() {
    this.clients = new Set();
    this.pingTimer = setInterval(() => this.ping(), PING_MS);
    this.pingTimer.unref?.();
  }

  add(res) {
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    res.write(': connected\n\n');
    const client = { res, backlog: 0 };
    this.clients.add(client);
    const close = () => this.clients.delete(client);
    res.on('close', close);
    res.on('error', close);
    return client;
  }

  send(event, payload) {
    if (this.clients.size === 0) return;
    const frame = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
    const bytes = Buffer.byteLength(frame);
    for (const client of this.clients) {
      if (REPLACEABLE.has(event) && client.res.writableNeedDrain) continue;
      client.backlog += bytes;
      if (client.backlog > EVENT_BACKLOG_MAX) {
        this.clients.delete(client);
        client.res.end();
        continue;
      }
      const accepted = client.res.write(frame);
      if (!accepted) client.res.once('drain', () => { client.backlog = 0; });
      else client.backlog = Math.max(0, client.backlog - bytes);
    }
  }

  ping() {
    for (const client of this.clients) {
      try { client.res.write(': ping\n\n'); } catch { this.clients.delete(client); }
    }
  }

  close() {
    clearInterval(this.pingTimer);
    for (const client of this.clients) {
      try { client.res.end(); } catch { /* already closed */ }
    }
    this.clients.clear();
  }
}