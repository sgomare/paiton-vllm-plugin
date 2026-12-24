/**
 * Paiton dashboard host.
 *
 * A slim Node server (zero dependencies) in the shape of Strata's app/host server: it serves the
 * built web UI, exposes the /api surface the UI consumes, pushes state over one SSE channel and
 * bridges the browser to the OpenAI-compatible vLLM servers (which have no CORS headers).
 *
 *   node server/index.mjs            # serve dashboard/dist if it exists, else API only
 *   node server/index.mjs --dist dist
 *
 * Environment:
 *   PAITON_DASHBOARD_PORT  port to listen on (default 8891)
 *   PAITON_DASHBOARD_BIND  bind address (default 127.0.0.1; keep it local)
 *   PAITON_DASHBOARD_DATA  data directory for chats and settings (default dashboard/.data)
 */
import { createServer } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { catalogFile, loadCatalog, repoRoot, serverUrl } from './catalog.mjs';
import { createChatStore } from './chat-store.mjs';
import { createMonitor } from './monitor.mjs';
import { createSettings } from './settings.mjs';
import { createSupervisor, dockerAvailable, planStart } from './launchers.mjs';
import { EventHub } from './events.mjs';
import { chatTurn, makeTurnRegistry, probeServer } from './proxy.mjs';
import { readJsonBody, sendError, sendJson } from './util.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const dashboardRoot = path.resolve(here, '..');
const VERSION = JSON.parse(readFileSync(path.join(dashboardRoot, 'package.json'), 'utf8')).version;
const startedAt = Date.now();

const argDist = process.argv.indexOf('--dist');
const distDir = argDist >= 0 && process.argv[argDist + 1]
  ? path.resolve(dashboardRoot, process.argv[argDist + 1])
  : path.join(dashboardRoot, 'dist');

const port = Number(process.env.PAITON_DASHBOARD_PORT ?? 8891);
const bind = process.env.PAITON_DASHBOARD_BIND ?? '127.0.0.1';
const dataDir = process.env.PAITON_DASHBOARD_DATA ?? path.join(dashboardRoot, '.data');

// ---------------------------------------------------------------- wiring

const catalog = loadCatalog();
const hub = new EventHub();
const settings = createSettings({ dataDir, hub });
const supervisor = createSupervisor({ catalog, hub, settings });
const turns = makeTurnRegistry();
const monitor = createMonitor({ catalog, supervisor, hub, turns });
const chats = createChatStore({ dataDir, hub });

supervisor.startLoops();
monitor.startLoops();

// ---------------------------------------------------------------- helpers

function findServer(serverId) {
  const model = catalog.chatModels.find((entry) => entry.id === serverId);
  if (!model) return null;
  const state = supervisor.get(serverId);
  if (!state || state.state !== 'running') return null;
  return { ...state, modelName: model.api.model };
}

function writeFrame(res, frame) {
  if (res.writableEnded) return;
  res.write(`${JSON.stringify(frame)}\n`);
}

// ---------------------------------------------------------------- routes

const routes = [];
function route(method, pattern, handler) {
  routes.push({ method, pattern, handler });
}

route('GET', '/api/health', async (req, res) => {
  const docker = dockerAvailable();
  sendJson(res, 200, {
    ok: true,
    version: VERSION,
    uptimeS: Math.round((Date.now() - startedAt) / 1000),
    docker: { available: docker.available, error: docker.error },
    repoRoot,
    catalogFile,
  });
});

route('GET', '/api/catalog', async (req, res) => {
  sendJson(res, 200, { models: catalog.models, updatedAt: Date.now() });
});

route('GET', '/api/servers', async (req, res) => {
  sendJson(res, 200, { servers: supervisor.list() });
});

route('POST', '/api/servers/:id/start', async (req, res, params) => {
  const body = await readJsonBody(req);
  const model = catalog.chatModels.find((entry) => entry.id === params.id);
  if (!model) return sendError(res, 404, `Unknown model "${params.id}"`);
  try {
    const state = supervisor.start(params.id, {
      port: body.port,
      bind: body.bind || settings.get().defaultBind,
      apiKey: typeof body.apiKey === 'string' && body.apiKey ? body.apiKey : null,
      flags: body.flags && typeof body.flags === 'object' ? body.flags : {},
      image: typeof body.image === 'string' && body.image ? body.image : null,
      cacheDir: typeof body.cacheDir === 'string' && body.cacheDir ? body.cacheDir : null,
    });
    sendJson(res, 202, { server: state });
  } catch (error) {
    sendError(res, error.status ?? 500, error.message);
  }
});

route('POST', '/api/servers/:id/stop', async (req, res, params) => {
  try {
    const result = supervisor.stop(params.id);
    sendJson(res, 200, { stopped: result });
  } catch (error) {
    sendError(res, error.status ?? 500, error.message);
  }
});

route('GET', '/api/servers/:id/logs', async (req, res, params) => {
  const tail = Number(new URL(req.url, 'http://local').searchParams.get('tail') ?? settings.get().logTail);
  sendJson(res, 200, supervisor.logs(params.id, tail));
});

/** What would the launcher run? Same plan as start, without starting anything. */
route('POST', '/api/servers/:id/preview', async (req, res, params) => {
  const model = catalog.chatModels.find((entry) => entry.id === params.id);
  if (!model) return sendError(res, 404, `Unknown model "${params.id}"`);
  const body = await readJsonBody(req);
  const plan = planStart(model, {
    port: body.port,
    bind: body.bind || settings.get().defaultBind,
    apiKey: body.apiKey ? 'set' : null,
    flags: body.flags && typeof body.flags === 'object' ? body.flags : {},
    image: typeof body.image === 'string' && body.image ? body.image : null,
    cacheDir: typeof body.cacheDir === 'string' && body.cacheDir ? body.cacheDir : null,
  });
  sendJson(res, 200, { command: plan.command, port: plan.port, bind: plan.bind, container: plan.container, detached: plan.detached });
});

route('PUT', '/api/servers/:id/key', async (req, res, params) => {
  const body = await readJsonBody(req);
  const model = catalog.chatModels.find((entry) => entry.id === params.id);
  if (!model) return sendError(res, 404, `Unknown model "${params.id}"`);
  const apiKey = typeof body.apiKey === 'string' ? body.apiKey : '';
  supervisor.setApiKey(params.id, apiKey);
  sendJson(res, 200, { serverId: params.id, stored: Boolean(apiKey), memoryOnly: true });
});

route('GET', '/api/monitor', async (req, res) => {
  sendJson(res, 200, await monitor.snapshot());
});

route('GET', '/api/events', async (req, res) => {
  hub.add(res);
});

route('GET', '/api/settings', async (req, res) => {
  sendJson(res, 200, settings.get());
});

route('PUT', '/api/settings', async (req, res) => {
  const body = await readJsonBody(req);
  sendJson(res, 200, settings.patch(body));
});

// ---- chats

route('GET', '/api/chats', async (req, res) => {
  sendJson(res, 200, { chats: chats.list() });
});

route('POST', '/api/chats', async (req, res) => {
  const body = await readJsonBody(req);
  sendJson(res, 201, { chat: chats.create({ title: body.title, serverId: body.serverId }) });
});

route('GET', '/api/chats/:id', async (req, res, params) => {
  const chat = chats.get(params.id);
  if (!chat) return sendError(res, 404, 'Chat not found');
  sendJson(res, 200, { chat });
});

route('PUT', '/api/chats/:id', async (req, res, params) => {
  const body = await readJsonBody(req);
  const chat = chats.save(params.id, body);
  if (!chat) return sendError(res, 404, 'Chat not found');
  sendJson(res, 200, { chat });
});

route('DELETE', '/api/chats/:id', async (req, res, params) => {
  const removed = chats.remove(params.id);
  sendJson(res, removed ? 200 : 404, { removed });
});

// ---- chat stream (NDJSON frames)

route('POST', '/api/chat/stream', async (req, res, params, match) => {
  const body = await readJsonBody(req, 2 * 1024 * 1024);
  const serverId = body.serverId;
  const server = findServer(serverId);
  if (!server) return sendError(res, 409, `No running server for "${serverId ?? '?'}". Start a model first.`);
  if (!Array.isArray(body.messages) || body.messages.length === 0) return sendError(res, 400, 'messages are required');

  const requestId = crypto.randomUUID();
  const controller = turns.register(requestId, serverId);

  res.writeHead(200, {
    'content-type': 'application/x-ndjson; charset=utf-8',
    'cache-control': 'no-store',
    'x-accel-buffering': 'no',
  });
  let closed = false;
  req.on('close', () => {
    closed = true;
    controller.abort();
  });

  try {
    await chatTurn({
      server,
      apiKey: supervisor.apiKeyFor(serverId),
      body,
      emit: (frame) => writeFrame(res, frame),
      signal: controller.signal,
      monitor,
      requestId,
    });
  } catch {
    // chatTurn already emitted an error frame; the stream is done.
  }
  if (!closed) res.end();
});

route('POST', '/api/chat/stop', async (req, res) => {
  const body = await readJsonBody(req);
  const stopped = turns.stop(body.requestId);
  sendJson(res, 200, { stopped });
});

// ---- passthroughs for the monitor screen

route('GET', '/api/proxy/:serverId/health', async (req, res, params) => {
  const server = findServer(params.serverId);
  if (!server) return sendError(res, 409, `No running server for "${params.serverId}"`);
  const probe = await probeServer(server, supervisor.apiKeyFor(params.serverId), '/health');
  sendJson(res, 200, { ok: probe.ok, status: probe.status });
});

route('GET', '/api/proxy/:serverId/models', async (req, res, params) => {
  const server = findServer(params.serverId);
  if (!server) return sendError(res, 409, `No running server for "${params.serverId}"`);
  const probe = await probeServer(server, supervisor.apiKeyFor(params.serverId), '/v1/models');
  sendJson(res, probe.ok ? 200 : 502, probe.json ?? { error: probe.body?.slice(0, 300) ?? 'unreachable' });
});

route('GET', '/api/proxy/:serverId/metrics', async (req, res, params) => {
  const server = findServer(params.serverId);
  if (!server) return sendError(res, 409, `No running server for "${params.serverId}"`);
  const probe = await probeServer(server, supervisor.apiKeyFor(params.serverId), '/metrics');
  if (!probe.ok) return sendError(res, 502, `The server answered ${probe.status}`);
  res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
  res.end(probe.body);
});

// ---------------------------------------------------------------- static files

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.webmanifest': 'application/manifest+json',
  '.map': 'application/json',
};

function serveStatic(req, res) {
  if (!existsSync(distDir)) {
    sendError(res, 404, `Dashboard UI not built yet. Run "npm run build" in ${dashboardRoot}, or "npm run dev" for the dev server.`);
    return;
  }
  const urlPath = decodeURIComponent(new URL(req.url, 'http://local').pathname);
  let filePath = path.normalize(path.join(distDir, urlPath));
  if (!filePath.startsWith(distDir)) {
    sendError(res, 403, 'Forbidden');
    return;
  }
  if (!existsSync(filePath) || statSync(filePath).isDirectory()) {
    // Single-page app: every unknown path renders the shell.
    filePath = path.join(distDir, 'index.html');
    if (!existsSync(filePath)) return sendError(res, 404, 'index.html missing');
  }
  const ext = path.extname(filePath).toLowerCase();
  const isHashedAsset = /-[A-Za-z0-9_-]{8,}\.(js|css)$/.test(filePath);
  res.writeHead(200, {
    'content-type': MIME[ext] ?? 'application/octet-stream',
    'cache-control': isHashedAsset ? 'public, max-age=31536000, immutable' : 'no-cache',
  });
  res.end(readFileSync(filePath));
}

// ---------------------------------------------------------------- server

function matchRoute(method, pathname) {
  for (const entry of routes) {
    if (entry.method !== method) continue;
    const patternParts = entry.pattern.split('/');
    const pathParts = pathname.split('/');
    if (patternParts.length !== pathParts.length) continue;
    const params = {};
    let ok = true;
    for (let i = 0; i < patternParts.length; i += 1) {
      if (patternParts[i].startsWith(':')) params[patternParts[i].slice(1)] = decodeURIComponent(pathParts[i]);
      else if (patternParts[i] !== pathParts[i]) { ok = false; break; }
    }
    if (ok) return { handler: entry.handler, params };
  }
  return null;
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host ?? 'localhost'}`);
  const pathname = url.pathname;

  if (pathname.startsWith('/api/')) {
    const match = matchRoute(req.method, pathname);
    if (!match) return sendError(res, 404, `No route for ${req.method} ${pathname}`);
    try {
      await match.handler(req, res, match.params);
    } catch (error) {
      if (!res.headersSent) sendError(res, error.status ?? 500, error.message);
      else { try { res.end(); } catch { /* closed */ } }
    }
    return;
  }

  if (req.method === 'GET' || req.method === 'HEAD') return serveStatic(req, res);
  return sendError(res, 405, 'Method not allowed');
});

server.listen(port, bind, () => {
  const docker = dockerAvailable(true);
  process.stdout.write(`Paiton dashboard host ${VERSION}\n`);
  process.stdout.write(`  UI/API:  http://${bind}:${port}${existsSync(distDir) ? '' : '  (no build yet — run npm run build or npm run dev)'}\n`);
  process.stdout.write(`  repo:    ${repoRoot}\n`);
  process.stdout.write(`  data:    ${dataDir}\n`);
  process.stdout.write(`  docker:  ${docker.available ? 'available' : `NOT available — ${docker.error ?? 'docker not found'}`}\n`);
  process.stdout.write(`  models:  ${catalog.chatModels.length} chat models, ${catalog.models.length - catalog.chatModels.length} other tools in the catalog\n`);
});

function shutdown() {
  process.stdout.write('Paiton dashboard host: shutting down\n');
  turns.stopAll();
  monitor.stopLoops();
  supervisor.stopAll();
  hub.close();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000).unref();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);