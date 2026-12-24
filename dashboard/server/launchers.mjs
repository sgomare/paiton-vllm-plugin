/**
 * The launcher supervisor: starts and stops the Paiton model servers through the repository's
 * own launchers (the serve-docker.sh scripts under models/, run-qwen4-35b.sh, run-rocm10.sh,
 * run-flashnext.sh) and keeps a live state for each one.
 *
 * Two launcher shapes are handled:
 *  - env style: the script reads PAITON_BIND / PAITON_PORT / PAITON_CONTAINER / PAITON_API_KEY ...
 *    and runs `docker run` in the foreground (the child process lives as long as the server).
 *  - args style: port/listen/name are command-line arguments; some scripts detach the container
 *    (--detach) and exit, others stay in the foreground.
 *
 * Containers started from a terminal are adopted: the refresh loop sees them in `docker ps`
 * and reports them as running with origin "external".
 */
import { containerName, repoRoot, serverUrl } from './catalog.mjs';
import { dockerJson, httpGet, run, spawnChild } from './util.mjs';

const LOG_RING = 300;
const REFRESH_MS = 4000;
const HEALTH_MS = 5000;

let dockerCache = { checkedAt: 0, available: false, error: null };

export function dockerAvailable(force = false) {
  const now = Date.now();
  if (!force && now - dockerCache.checkedAt < 60000) return dockerCache;
  const result = run('docker', ['info', '--format', '{{.ServerVersion}}'], { timeoutMs: 8000 });
  dockerCache = {
    checkedAt: now,
    available: result.code === 0,
    error: result.code === 0 ? null : (result.stderr || result.error || 'docker is not available').trim().split('\n')[0],
  };
  return dockerCache;
}

/** Build everything needed to start a model, without starting it (also used for the preview). */
export function planStart(model, options = {}) {
  const launch = model.launch;
  const api = model.api;
  const port = Number.isInteger(options.port) && options.port > 0 ? options.port : api.port;
  const bind = options.bind || api.bindDefault || '127.0.0.1';
  const container = containerName(model, port);
  const flags = options.flags ?? {};
  const flagArgs = [];
  for (const flag of model.flags ?? []) {
    const value = flags[flag.id];
    if (flag.bool) {
      if (value) flagArgs.push(flag.arg);
    } else if (value !== undefined && value !== null && value !== '' && value !== (flag.default ?? '')) {
      flagArgs.push(flag.arg, String(value));
    }
  }

  const env = { ...process.env };
  const envPairs = [];
  const args = [launch.script];
  const secretArgIndexes = new Set(); // positions in args whose value must be masked in the preview
  if (launch.style === 'env') {
    if (launch.bindEnv) { env[launch.bindEnv] = bind; envPairs.push([launch.bindEnv, bind]); }
    if (launch.portEnv) { env[launch.portEnv] = String(port); envPairs.push([launch.portEnv, String(port)]); }
    if (launch.containerEnv && container) { env[launch.containerEnv] = container; envPairs.push([launch.containerEnv, container]); }
    if (options.image && launch.imageEnv) { env[launch.imageEnv] = options.image; envPairs.push([launch.imageEnv, options.image]); }
    if (options.apiKey && launch.apiKeyEnv) { env[launch.apiKeyEnv] = options.apiKey; envPairs.push([launch.apiKeyEnv, '***']); }
    if (options.cacheDir && launch.cacheEnv) { env[launch.cacheEnv] = options.cacheDir; envPairs.push([launch.cacheEnv, options.cacheDir]); }
    if (options.hfCacheDir && launch.hfCacheEnv) { env[launch.hfCacheEnv] = options.hfCacheDir; envPairs.push([launch.hfCacheEnv, options.hfCacheDir]); }
    args.push(...flagArgs);
  } else {
    if (launch.portArg) args.push(launch.portArg, String(port));
    if (launch.listenArg) args.push(launch.listenArg, bind);
    if (launch.nameArg && container) args.push(launch.nameArg, container);
    if (launch.apiKeyArg && options.apiKey) {
      args.push(launch.apiKeyArg, options.apiKey);
      secretArgIndexes.add(args.length - 1);
    }
    if (launch.detached && launch.detachArg) args.push(launch.detachArg);
    args.push(...flagArgs);
  }

  const shown = [
    ...envPairs.map(([key, value]) => `${key}=${value}`),
    'bash',
    ...args.map((arg, index) => (secretArgIndexes.has(index) ? '***' : (/\s/.test(arg) ? JSON.stringify(arg) : arg))),
  ].join(' ');

  return { port, bind, container, argv: ['bash', ...args], env, command: shown, detached: Boolean(launch.detached) };
}

export function createSupervisor({ catalog, hub, settings }) {
  const states = new Map(); // id -> ServerState
  const children = new Map(); // id -> child process
  const logs = new Map(); // id -> string[] ring
  const apiKeys = new Map(); // id -> key (memory only, never sent to the UI)
  let lastLogEventAt = 0;

  function stateFor(model) {
    let state = states.get(model.id);
    if (!state) {
      state = {
        id: model.id,
        name: model.name,
        category: model.category,
        state: 'stopped',
        origin: null,
        container: containerName(model, model.api?.port ?? 0),
        port: model.api?.port ?? null,
        bind: null,
        image: null,
        health: 'unknown',
        pid: null,
        startedAt: null,
        updatedAt: Date.now(),
        error: null,
        exitCode: null,
        flags: {},
      };
      states.set(model.id, state);
    }
    return state;
  }

  function appendLog(id, line) {
    let ring = logs.get(id);
    if (!ring) { ring = []; logs.set(id, ring); }
    ring.push(line);
    if (ring.length > LOG_RING) ring.splice(0, ring.length - LOG_RING);
    const now = Date.now();
    if (now - lastLogEventAt > 100) {
      lastLogEventAt = now;
      hub.send('log', { serverId: id, line });
    }
  }

  function emit() {
    hub.send('servers', { servers: list() });
  }

  function touch(state) {
    state.updatedAt = Date.now();
  }

  function start(modelId, options = {}) {
    const model = catalog.chatModels.find((entry) => entry.id === modelId);
    if (!model) {
      const error = new Error(`Unknown model "${modelId}"`);
      error.status = 404;
      throw error;
    }
    const docker = dockerAvailable(true);
    if (!docker.available) {
      const error = new Error(`Docker is not available on this host: ${docker.error ?? 'docker not found'}`);
      error.status = 503;
      throw error;
    }
    const existing = states.get(modelId);
    if (existing && (existing.state === 'starting' || existing.state === 'running')) {
      const error = new Error(`${model.name} is already ${existing.state}`);
      error.status = 409;
      throw error;
    }

    const plan = planStart(model, options);
    const state = stateFor(model);
    state.state = 'starting';
    state.origin = 'dashboard';
    state.container = plan.container;
    state.port = plan.port;
    state.bind = plan.bind;
    state.image = options.image ?? model.launch.defaultImage ?? null;
    state.error = null;
    state.exitCode = null;
    state.startedAt = Date.now();
    state.flags = Object.fromEntries(
      (model.flags ?? []).map((flag) => [flag.id, options.flags?.[flag.id] ?? (flag.bool ? false : flag.default ?? '')]),
    );
    if (options.apiKey) apiKeys.set(modelId, options.apiKey);
    touch(state);
    appendLog(modelId, `dashboard: starting — ${plan.command}`);
    emit();

    const child = spawnChild(plan.argv[0], plan.argv.slice(1), {
      cwd: repoRoot,
      env: plan.env,
      onLine: (line) => appendLog(modelId, line),
    });
    children.set(modelId, child);
    state.pid = child.pid ?? null;

    child.on('error', (error) => {
      state.state = 'error';
      state.error = String(error?.message ?? error);
      touch(state);
      appendLog(modelId, `dashboard: launcher failed — ${state.error}`);
      emit();
    });
    child.on('exit', (code) => {
      children.delete(modelId);
      state.pid = null;
      state.exitCode = code;
      touch(state);
      if (state.state === 'error' || state.state === 'stopping') {
        if (state.state === 'stopping') state.state = 'stopped';
      } else if (plan.detached) {
        // The script detached the container and exited: 0 means docker started it; the refresh
        // loop picks the container up from there.
        if (code === 0) {
          state.state = 'starting';
          appendLog(modelId, 'dashboard: launcher exited; waiting for the container to come up');
        } else {
          state.state = 'error';
          state.error = `Launcher exited with code ${code}`;
          appendLog(modelId, `dashboard: ${state.error}`);
        }
      } else if (state.state === 'starting') {
        state.state = code === 0 ? 'stopped' : 'error';
        if (code !== 0) state.error = `Launcher exited with code ${code} before the server came up`;
        appendLog(modelId, `dashboard: launcher exited with code ${code}`);
      } else {
        state.state = 'stopped';
        appendLog(modelId, 'dashboard: server stopped');
      }
      emit();
    });
    return state;
  }

  function stop(modelId) {
    const model = catalog.chatModels.find((entry) => entry.id === modelId);
    if (!model) {
      const error = new Error(`Unknown model "${modelId}"`);
      error.status = 404;
      throw error;
    }
    const state = states.get(modelId);
    const container = state?.container ?? containerName(model, model.api?.port ?? 0);
    if (!container) {
      const error = new Error('No container name known for this model');
      error.status = 400;
      throw error;
    }
    if (state) {
      state.state = 'stopping';
      touch(state);
      emit();
    }
    const result = run('docker', ['stop', container], { timeoutMs: 45000 });
    const child = children.get(modelId);
    if (result.code !== 0 && !child) {
      const error = new Error((result.stderr || result.error || `docker stop exited ${result.code}`).trim());
      error.status = 500;
      throw error;
    }
    // A foreground `docker run --rm` child exits on its own once the container stops; the exit
    // handler finishes the transition. For detached containers clear the state directly.
    if (!child && state) {
      state.state = 'stopped';
      state.origin = null;
      touch(state);
      emit();
    }
    return { container, docker: result.code === 0 };
  }

  function logsFor(modelId, tail = 200) {
    const ring = logs.get(modelId) ?? [];
    const count = Math.max(1, Math.min(500, Number(tail) || 200));
    return { serverId: modelId, lines: ring.slice(-count), total: ring.length };
  }

  function setApiKey(modelId, apiKey) {
    if (apiKey) apiKeys.set(modelId, apiKey);
    else apiKeys.delete(modelId);
  }

  function apiKeyFor(modelId) {
    return apiKeys.get(modelId) ?? null;
  }

  /** One `docker ps` for all known containers, then per-server health probes. */
  async function refresh() {
    const docker = dockerAvailable();
    if (!docker.available) return;
    const result = run('docker', ['ps', '-a', '--format', '{{.Names}}\t{{.Status}}\t{{.Image}}'], { timeoutMs: 10000 });
    if (result.code !== 0) return;
    const listed = new Map();
    for (const line of result.stdout.split('\n')) {
      const [name, status, image] = line.split('\t');
      if (name) listed.set(name.trim(), { status: (status ?? '').trim(), image: (image ?? '').trim() });
    }

    const START_GIVE_UP_MS = 10 * 60 * 1000; // an image pull of tens of GB is slow, but not slower than this
    for (const model of catalog.chatModels) {
      const state = states.get(model.id);
      const container = state?.container ?? containerName(model, model.api?.port ?? 0);
      const entry = container ? listed.get(container) : undefined;
      const running = Boolean(entry && /^Up/i.test(entry.status));
      const hasChild = children.has(model.id);

      if (!state) {
        // Adopt a container the user started from a terminal.
        if (running) {
          const fresh = stateFor(model);
          fresh.state = 'running';
          fresh.origin = 'external';
          fresh.container = container;
          fresh.image = entry.image;
          fresh.port = model.api.port;
          fresh.bind = model.api.bindDefault;
          fresh.startedAt = Date.now();
        }
        continue;
      }

      if (state.state === 'starting' || state.state === 'running') {
        if (running) {
          if (state.origin === null) state.origin = 'external';
          if (entry?.image && !state.image) state.image = entry.image;
          if (state.state === 'starting') {
            // Still waiting for /health; nothing to do here.
          }
        } else if (!hasChild) {
          if (state.state === 'starting') {
            if (Date.now() - state.startedAt > START_GIVE_UP_MS) {
              state.state = 'error';
              state.error = state.error ?? 'The container did not come up; check the logs and `docker ps -a`';
            }
          } else if (state.origin === 'external') {
            state.state = 'stopped';
            state.origin = null;
          }
          // origin === 'dashboard' without a child means the exit handler already moved the state.
        }
      } else if (state.state === 'stopped' && running) {
        // The container came back to life outside the dashboard (`docker start` in a terminal).
        state.state = 'running';
        state.origin = 'external';
        state.error = null;
        state.exitCode = null;
        state.image = state.image ?? entry.image;
        state.startedAt = Date.now();
      }
    }

    // Health probes for everything that claims to be up.
    const probes = [];
    for (const [id, state] of states) {
      if (state.state !== 'running' && state.state !== 'starting') continue;
      if (!state.port) continue;
      probes.push((async () => {
        const probe = await httpGet(`${serverUrl(state.bind ?? '127.0.0.1', state.port)}/health`, { timeoutMs: 3000 });
        const healthy = probe.ok && probe.status === 200;
        const next = healthy ? 'healthy' : probe.status === 0 ? 'unknown' : 'unhealthy';
        if (state.health !== next) {
          state.health = next;
          touch(state);
        }
        if (state.state === 'starting' && healthy) {
          state.state = 'running';
          state.error = null;
          touch(state);
        }
        if (state.state === 'running' && state.origin === 'external' && !healthy && probe.status !== 0) {
          // External container up but API answering errors: keep reporting it, health says enough.
        }
      })());
    }
    await Promise.allSettled(probes);

    emit(); // servers change often enough that pushing every cycle keeps the UI honest
  }

  function list() {
    return catalog.chatModels.map((model) => {
      const state = states.get(model.id);
      if (!state) {
        return {
          id: model.id,
          name: model.name,
          category: model.category,
          state: 'stopped',
          origin: null,
          container: containerName(model, model.api?.port ?? 0),
          port: model.api?.port ?? null,
          bind: null,
          image: null,
          health: 'unknown',
          pid: null,
          startedAt: null,
          updatedAt: Date.now(),
          error: null,
          exitCode: null,
          flags: {},
        };
      }
      return { ...state };
    });
  }

  function get(modelId) {
    return states.get(modelId) ?? null;
  }

  let refreshTimer = null;
  function startLoops() {
    refreshTimer = setInterval(() => { void refresh(); }, REFRESH_MS);
    refreshTimer.unref?.();
    void refresh();
  }

  function stopAll() {
    if (refreshTimer) clearInterval(refreshTimer);
    for (const [id, child] of children) {
      try {
        const state = states.get(id);
        if (state?.container) run('docker', ['stop', state.container], { timeoutMs: 15000 });
        child.kill('SIGTERM');
      } catch { /* best effort */ }
    }
    children.clear();
  }

  return {
    start,
    stop,
    logs: logsFor,
    list,
    get,
    setApiKey,
    apiKeyFor,
    refresh,
    startLoops,
    stopAll,
    dockerAvailable,
  };
}