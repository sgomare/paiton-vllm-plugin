/**
 * Dependency-free hash router, ported from Strata's lib/router.ts (without the View Transitions
 * machinery): routes are #/chat, #/models, #/servers, #/monitor, #/settings.
 */
import { useSyncExternalStore } from 'react';

export const ROUTES = ['chat', 'models', 'servers', 'monitor', 'settings', 'about'] as const;
export type RouteName = (typeof ROUTES)[number];

const listeners = new Set<() => void>();
let current: RouteName = readHash();

function readHash(): RouteName {
  const hash = window.location.hash.replace(/^#\/?/, '').split('?')[0];
  return (ROUTES as readonly string[]).includes(hash) ? (hash as RouteName) : 'chat';
}

function onHashChange() {
  const next = readHash();
  if (next !== current) {
    current = next;
    for (const listener of listeners) listener();
  }
}

window.addEventListener('hashchange', onHashChange);

export function useRoute(): RouteName {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => current,
    () => 'chat',
  );
}

export function navigate(route: RouteName) {
  if (current === route) return;
  window.location.hash = `#/${route}`;
}

export function href(route: RouteName): string {
  return `#/${route}`;
}