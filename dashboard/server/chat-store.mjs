/**
 * Chat history on disk: <data>/chats/index.json holds the list, one file per chat holds the
 * messages. Atomic tmp+rename writes, owner-private directories — the pattern Strata's
 * chat-store.mjs uses, without the conflict copies (one host, one writer).
 */
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { atomicWriteJson, readJsonFile } from './util.mjs';

export function createChatStore({ dataDir, hub }) {
  const root = path.join(dataDir, 'chats');
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const indexFile = path.join(root, 'index.json');

  function readIndex() {
    const index = readJsonFile(indexFile, { v: 1, chats: [] });
    if (!Array.isArray(index.chats)) index.chats = [];
    return index;
  }

  function writeIndex(index) {
    atomicWriteJson(indexFile, index);
  }

  function list() {
    return readIndex().chats
      .slice()
      .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
      .map((chat) => ({ ...chat }));
  }

  function chatFile(id) {
    // ids are generated here (uuid), but never interpolate untrusted strings into paths
    if (!/^[a-zA-Z0-9-]+$/.test(id)) throw Object.assign(new Error('Invalid chat id'), { status: 400 });
    return path.join(root, `${id}.json`);
  }

  function get(id) {
    const meta = readIndex().chats.find((chat) => chat.id === id);
    if (!meta) return null;
    const file = readJsonFile(chatFile(id), null);
    return {
      ...meta,
      messages: Array.isArray(file?.messages) ? file.messages : [],
    };
  }

  function create({ title, serverId }) {
    const index = readIndex();
    const now = Date.now();
    const id = crypto.randomUUID();
    const chat = {
      id,
      rev: 1,
      createdAt: now,
      updatedAt: now,
      title: title?.trim() || 'New chat',
      serverId: serverId ?? null,
    };
    index.chats.push(chat);
    writeIndex(index);
    atomicWriteJson(chatFile(id), { v: 1, rev: 1, savedAt: now, messages: [] });
    hub.send('chats', { from: 'host', action: 'create', chat });
    return { ...chat, messages: [] };
  }

  function save(id, { title, serverId, messages }) {
    const index = readIndex();
    const meta = index.chats.find((chat) => chat.id === id);
    if (!meta) return null;
    meta.rev = (meta.rev ?? 1) + 1;
    meta.updatedAt = Date.now();
    if (title !== undefined) meta.title = String(title).slice(0, 200) || meta.title;
    if (serverId !== undefined) meta.serverId = serverId;
    writeIndex(index);
    atomicWriteJson(chatFile(id), {
      v: 1,
      rev: meta.rev,
      savedAt: meta.updatedAt,
      messages: Array.isArray(messages) ? messages.slice(-500) : [],
    });
    hub.send('chats', { from: 'host', action: 'update', chat: { ...meta } });
    return { ...meta, messages: Array.isArray(messages) ? messages : [] };
  }

  function remove(id) {
    const index = readIndex();
    const before = index.chats.length;
    index.chats = index.chats.filter((chat) => chat.id !== id);
    if (index.chats.length === before) return false;
    writeIndex(index);
    try { rmSync(chatFile(id), { force: true }); } catch { /* already gone */ }
    hub.send('chats', { from: 'host', action: 'remove', id });
    return true;
  }

  /** Drop chats whose files disappeared (manual cleanup in the data directory). */
  function prune() {
    const index = readIndex();
    const files = new Set(readdirSync(root).filter((name) => name.endsWith('.json') && name !== 'index.json'));
    const before = index.chats.length;
    index.chats = index.chats.filter((chat) => files.has(`${chat.id}.json`));
    if (index.chats.length !== before) writeIndex(index);
  }

  prune();
  return { list, get, create, save, remove };
}