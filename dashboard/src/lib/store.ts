/**
 * The global store: one hand-rolled external store (the pattern Strata's lib/store.ts uses —
 * no state library), the SSE dispatch, and the chat turn lifecycle with 90 ms delta coalescing
 * so a fast model does not re-render the page per token.
 */
import { useSyncExternalStore } from 'react';
import { api, onEvent, streamPost, type EventStatus } from './client';
import type {
  CatalogModel, Chat, ChatMeta, ChatMessage, MonitorSnapshot, ServerState, Settings, Toast,
} from './types';

export interface StoreState {
  ready: boolean;
  connection: EventStatus;
  catalog: CatalogModel[];
  servers: Record<string, ServerState>;
  monitor: MonitorSnapshot | null;
  docker: { available: boolean; error: string | null };
  chats: ChatMeta[];
  activeChatId: string | null;
  activeChat: Chat | null;
  settings: Settings;
  toasts: Toast[];
  theme: 'light' | 'dark' | 'system';
  streaming: { chatId: string; requestId: string } | null;
}

const initial: StoreState = {
  ready: false,
  connection: 'connecting',
  catalog: [],
  servers: {},
  monitor: null,
  docker: { available: false, error: null },
  chats: [],
  activeChatId: null,
  activeChat: null,
  settings: { defaultBind: '127.0.0.1', defaultPort: null, logTail: 200 },
  toasts: [],
  theme: 'system',
  streaming: null,
};

let state: StoreState = initial;
const listeners = new Set<() => void>();

function set(patch: Partial<StoreState>) {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useStore<T>(selector: (store: StoreState) => T): T {
  return useSyncExternalStore(subscribe, () => selector(state), () => selector(state));
}

export function getState(): StoreState {
  return state;
}

// ---------------------------------------------------------------- toasts

let toastSeq = 0;
export function pushToast(kind: Toast['kind'], text: string) {
  const toast: Toast = { id: `t${++toastSeq}`, kind, text };
  set({ toasts: [...state.toasts, toast] });
  setTimeout(() => dismissToast(toast.id), kind === 'error' ? 9000 : 4500);
}

export function dismissToast(id: string) {
  set({ toasts: state.toasts.filter((toast) => toast.id !== id) });
}

// ---------------------------------------------------------------- theme

const PREFS_KEY = 'paiton.prefs.v1';

function readPrefs(): { theme?: 'light' | 'dark' | 'system' } {
  try { return JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}'); } catch { return {}; }
}

function applyTheme(theme: 'light' | 'dark' | 'system') {
  const dark = theme === 'dark' || (theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#111a24' : '#f9fafb');
}

export function setTheme(theme: 'light' | 'dark' | 'system') {
  localStorage.setItem(PREFS_KEY, JSON.stringify({ ...readPrefs(), theme }));
  applyTheme(theme);
  set({ theme });
}

// ---------------------------------------------------------------- bootstrap

let eventsUnsubscribe: (() => void) | null = null;

export async function bootstrap() {
  const prefs = readPrefs();
  set({ theme: prefs.theme ?? 'system' });
  applyTheme(prefs.theme ?? 'system');

  try {
    const [catalog, servers, chats, settings, health] = await Promise.all([
      api.get('/api/catalog'),
      api.get('/api/servers'),
      api.get('/api/chats'),
      api.get('/api/settings'),
      api.get('/api/health'),
    ]);
    set({
      ready: true,
      catalog: catalog.models ?? [],
      servers: Object.fromEntries((servers.servers ?? []).map((server: ServerState) => [server.id, server])),
      chats: chats.chats ?? [],
      settings,
      docker: health.docker ?? { available: false, error: 'unknown' },
    });
  } catch (error) {
    pushToast('error', `The dashboard host is not reachable: ${String((error as Error)?.message ?? error)}`);
  }

  eventsUnsubscribe?.();
  eventsUnsubscribe = onEvent(
    (event, payload) => applyEvent(event, payload),
    (connection) => set({ connection }),
    () => { void bootstrap(); },
  );
}

function applyEvent(event: string, payload: any) {
  switch (event) {
    case 'servers':
      set({ servers: Object.fromEntries((payload.servers ?? []).map((server: ServerState) => [server.id, server])) });
      break;
    case 'monitor':
      set({ monitor: payload as MonitorSnapshot, docker: payload.docker ?? state.docker });
      break;
    case 'chats':
      // Cross-window sync: refresh the list; the open chat reloads when its rev moves.
      void api.get('/api/chats').then((result) => set({ chats: result.chats ?? [] })).catch(() => {});
      break;
    case 'settings':
      set({ settings: payload as Settings });
      break;
    default:
      break;
  }
}

// ---------------------------------------------------------------- servers

export async function startServer(id: string, options: Record<string, unknown>) {
  try {
    await api.post(`/api/servers/${id}/start`, options);
    pushToast('success', `Starting ${options.name ?? id}… the first start downloads the image and weights.`);
    return true;
  } catch (error) {
    pushToast('error', String((error as Error)?.message ?? error));
    return false;
  }
}

export async function stopServer(id: string) {
  try {
    await api.post(`/api/servers/${id}/stop`, {});
    pushToast('info', 'Stopping the server…');
    return true;
  } catch (error) {
    pushToast('error', String((error as Error)?.message ?? error));
    return false;
  }
}

export async function setServerKey(id: string, apiKey: string) {
  try {
    await api.put(`/api/servers/${id}/key`, { apiKey });
    pushToast('success', apiKey ? 'API key stored in this host’s memory for proxying chats.' : 'API key cleared.');
    return true;
  } catch (error) {
    pushToast('error', String((error as Error)?.message ?? error));
    return false;
  }
}

// ---------------------------------------------------------------- chats

export async function newChat(serverId?: string | null) {
  try {
    const result = await api.post('/api/chats', { serverId: serverId ?? null });
    const chat = result.chat as Chat;
    set({ chats: [chat, ...state.chats.filter((entry) => entry.id !== chat.id)], activeChatId: chat.id, activeChat: chat });
    return chat;
  } catch (error) {
    pushToast('error', String((error as Error)?.message ?? error));
    return null;
  }
}

export async function openChat(id: string) {
  try {
    const result = await api.get(`/api/chats/${id}`);
    set({ activeChatId: id, activeChat: result.chat as Chat });
  } catch (error) {
    pushToast('error', String((error as Error)?.message ?? error));
  }
}

export function closeChat() {
  set({ activeChatId: null, activeChat: null });
}

/** Point the open chat at a different running server (the composer's model picker). */
export async function setChatServer(chatId: string, serverId: string | null) {
  try {
    const result = await api.put(`/api/chats/${chatId}`, { serverId });
    const saved = result.chat as ChatMeta;
    set({
      chats: state.chats.map((entry) => (entry.id === saved.id ? { ...entry, ...saved } : entry)),
      activeChat: state.activeChat?.id === chatId ? { ...state.activeChat, serverId } : state.activeChat,
    });
  } catch (error) {
    pushToast('error', String((error as Error)?.message ?? error));
  }
}

export async function deleteChat(id: string) {
  try {
    await api.del(`/api/chats/${id}`);
    set({
      chats: state.chats.filter((chat) => chat.id !== id),
      activeChatId: state.activeChatId === id ? null : state.activeChatId,
      activeChat: state.activeChatId === id ? null : state.activeChat,
    });
  } catch (error) {
    pushToast('error', String((error as Error)?.message ?? error));
  }
}

async function persistChat(chat: Chat) {
  try {
    const result = await api.put(`/api/chats/${chat.id}`, {
      title: chat.title,
      serverId: chat.serverId,
      messages: chat.messages,
    });
    const saved = result.chat as ChatMeta;
    set({
      chats: state.chats.map((entry) => (entry.id === saved.id ? { ...entry, ...saved } : entry)),
      activeChat: state.activeChat?.id === chat.id ? { ...chat, rev: saved.rev } : state.activeChat,
    });
  } catch { /* the next save retries */ }
}

// ---------------------------------------------------------------- chat turns

// 90 ms coalescing: tokens land in a buffer and flush once per interval (Strata's renderer trick).
let pendingText = '';
let pendingReasoning = '';
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let flushTarget: { chatId: string; messageId: string } | null = null;

function scheduleFlush() {
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    if (!flushTarget) return;
    const chat = state.activeChat;
    if (!chat || chat.id !== flushTarget.chatId) return;
    const messages = chat.messages.map((message) => {
      if (message.id !== flushTarget!.messageId) return message;
      return {
        ...message,
        content: message.content + pendingText,
        reasoning: (message.reasoning ?? '') + pendingReasoning,
      };
    });
    pendingText = '';
    pendingReasoning = '';
    set({ activeChat: { ...chat, messages } });
  }, 90);
}

export async function sendChat(text: string, options: {
  thinking?: boolean | null;
  reasoningEffort?: string | null;
  temperature?: number | null;
  maxTokens?: number | null;
}) {
  const chat = state.activeChat;
  if (!chat) {
    pushToast('error', 'Open or create a chat first.');
    return;
  }
  if (state.streaming) return;
  const trimmed = text.trim();
  if (!trimmed) return;

  const serverId = chat.serverId ?? Object.values(state.servers).find((server) => server.state === 'running')?.id ?? null;
  if (!serverId) {
    pushToast('error', 'No model server is running. Start one from the Models page.');
    return;
  }

  const userMessage: ChatMessage = { id: crypto.randomUUID(), role: 'user', content: trimmed, ts: Date.now() };
  const assistantMessage: ChatMessage = { id: crypto.randomUUID(), role: 'assistant', content: '', reasoning: '', ts: Date.now() };
  const history = [...chat.messages, userMessage];
  const nextChat: Chat = {
    ...chat,
    serverId,
    title: chat.messages.length === 0 ? trimmed.slice(0, 48) || 'Chat' : chat.title,
    messages: [...history, assistantMessage],
  };
  set({ activeChat: nextChat });

  const body: Record<string, unknown> = {
    serverId,
    messages: history.map((message) => ({ role: message.role, content: message.content })),
  };
  if (options.thinking !== null && options.thinking !== undefined) body.chat_template_kwargs = { enable_thinking: options.thinking };
  if (options.reasoningEffort) body.reasoning_effort = options.reasoningEffort;
  if (options.temperature !== null && options.temperature !== undefined) body.temperature = options.temperature;
  if (options.maxTokens) body.max_tokens = options.maxTokens;

  const requestId = crypto.randomUUID();
  flushTarget = { chatId: chat.id, messageId: assistantMessage.id };
  set({ streaming: { chatId: chat.id, requestId } });

  try {
    await streamPost('/api/chat/stream', body, (frame) => {
      switch (frame.type) {
        case 'start':
          break;
        case 'delta':
          pendingText += frame.text;
          scheduleFlush();
          break;
        case 'reasoning':
          pendingReasoning += frame.text;
          scheduleFlush();
          break;
        case 'done': {
          if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
          const tail = pendingText;
          const tailReasoning = pendingReasoning;
          pendingText = '';
          pendingReasoning = '';
          const current = state.activeChat;
          if (!current || current.id !== chat.id) return;
          const messages = current.messages.map((message) => (
            message.id === assistantMessage.id
              ? {
                  ...message,
                  content: message.content + tail,
                  reasoning: (message.reasoning ?? '') + tailReasoning,
                  stats: frame.stats ?? undefined,
                  error: frame.stopped ? undefined : message.error,
                }
              : message
          ));
          const finished: Chat = { ...current, messages };
          set({ activeChat: finished, streaming: null });
          flushTarget = null;
          void persistChat(finished);
          break;
        }
        case 'error': {
          if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
          pendingText = '';
          pendingReasoning = '';
          const current = state.activeChat;
          if (!current || current.id !== chat.id) return;
          const messages = current.messages.map((message) => (
            message.id === assistantMessage.id ? { ...message, error: frame.message } : message
          ));
          set({ activeChat: { ...current, messages }, streaming: null });
          flushTarget = null;
          pushToast('error', frame.message);
          void persistChat({ ...current, messages });
          break;
        }
        default:
          break;
      }
    });
  } catch (error) {
    const current = state.activeChat;
    if (current && current.id === chat.id) {
      const messages = current.messages.map((message) => (
        message.id === assistantMessage.id ? { ...message, error: String((error as Error)?.message ?? error) } : message
      ));
      set({ activeChat: { ...current, messages }, streaming: null });
    }
    pushToast('error', String((error as Error)?.message ?? error));
  } finally {
    flushTarget = null;
    if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
  }
}

export async function stopChat() {
  const streaming = state.streaming;
  if (!streaming) return;
  try {
    await api.post('/api/chat/stop', { requestId: streaming.requestId });
  } catch { /* the stream ends on its own */ }
}