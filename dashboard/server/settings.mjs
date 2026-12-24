/**
 * Dashboard settings persisted in <data>/settings.json. Nothing secret lives here: API keys for
 * running servers are kept in the supervisor's memory for the lifetime of the host.
 */
import { atomicWriteJson, readJsonFile } from './util.mjs';

const DEFAULTS = {
  defaultBind: '127.0.0.1',
  defaultPort: null,
  logTail: 200,
};

export function createSettings({ dataDir, hub }) {
  const file = `${dataDir}/settings.json`;
  let current = { ...DEFAULTS, ...readJsonFile(file, {}) };

  function get() {
    return { ...current };
  }

  function patch(partial = {}) {
    const next = { ...current };
    if (partial.defaultBind === '127.0.0.1' || partial.defaultBind === '0.0.0.0') next.defaultBind = partial.defaultBind;
    if (partial.defaultPort === null || (Number.isInteger(partial.defaultPort) && partial.defaultPort > 0 && partial.defaultPort < 65536)) {
      next.defaultPort = partial.defaultPort;
    }
    if (Number.isInteger(partial.logTail) && partial.logTail >= 10 && partial.logTail <= 500) next.logTail = partial.logTail;
    current = next;
    atomicWriteJson(file, current);
    hub.send('settings', get());
    return get();
  }

  return { get, patch };
}