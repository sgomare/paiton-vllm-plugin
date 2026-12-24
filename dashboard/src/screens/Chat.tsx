/**
 * The chat screen: session list, streaming conversation with reasoning sections and per-model
 * controls (thinking toggle, reasoning effort). Turns stream over NDJSON; deltas are coalesced
 * in the store at 90 ms.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Icon, IconBtn, Btn, StateBadge } from '../components/ui';
import { Markdown } from '../components/Markdown';
import {
  deleteChat, newChat, openChat, sendChat, setChatServer, stopChat, useStore,
} from '../lib/store';
import { navigate } from '../lib/router';
import type { CatalogModel, ChatMessage } from '../lib/types';

function formatStats(message: ChatMessage): string | null {
  const stats = message.stats;
  if (!stats) return null;
  const parts = [`${stats.tokensOut} out`, `${stats.tokensIn} in`];
  if (stats.outputTps !== null) parts.push(`${stats.outputTps} tok/s`);
  if (stats.ttftMs !== null) parts.push(`first token ${stats.ttftMs} ms`);
  parts.push(`${(stats.durationMs / 1000).toFixed(1)} s`);
  return parts.join(' · ');
}

function MessageView({ message }: { message: ChatMessage }) {
  const stats = formatStats(message);
  return (
    <div className={`chat-message ${message.role}`}>
      <div className="chat-message-role">{message.role === 'user' ? 'You' : 'Model'}</div>
      {message.reasoning ? (
        <details className="chat-reasoning">
          <summary>Thinking ({message.reasoning.length} characters)</summary>
          {message.reasoning}
        </details>
      ) : null}
      {message.role === 'assistant' && message.content ? (
        <div className="chat-bubble"><Markdown text={message.content} /></div>
      ) : message.role === 'user' ? (
        <div className="chat-bubble">{message.content}</div>
      ) : null}
      {message.error ? <div className="chat-error">{message.error}</div> : null}
      {stats ? <div className="chat-stats mono">{stats}</div> : null}
    </div>
  );
}

function ModelPicker({ servers, value, onChange }: {
  servers: { id: string; name: string; health: string }[];
  value: string;
  onChange: (id: string) => void;
}) {
  if (servers.length === 0) return <span className="muted small">no server running</span>;
  return (
    <select className="select" style={{ width: 'auto' }} value={value} onChange={(event) => onChange(event.target.value)}>
      {servers.map((server) => (
        <option key={server.id} value={server.id}>
          {server.name}{server.health === 'unhealthy' ? ' (API not answering)' : ''}
        </option>
      ))}
    </select>
  );
}

export function ChatScreen() {
  const chats = useStore((store) => store.chats);
  const activeChat = useStore((store) => store.activeChat);
  const activeChatId = useStore((store) => store.activeChatId);
  const servers = useStore((store) => store.servers);
  const catalog = useStore((store) => store.catalog);
  const streaming = useStore((store) => store.streaming);
  const [draft, setDraft] = useState('');
  const [thinking, setThinking] = useState<boolean | null>(null);
  const [effort, setEffort] = useState<string>('');
  const messagesRef = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);

  const runningServers = useMemo(
    () => Object.values(servers)
      .filter((server) => server.state === 'running')
      .map((server) => ({ id: server.id, name: server.name, health: server.health }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    [servers],
  );

  const chatServerId = activeChat?.serverId ?? null;
  const chatServerRunning = chatServerId !== null && runningServers.some((server) => server.id === chatServerId);
  const selectedServerId = chatServerRunning ? chatServerId! : runningServers[0]?.id ?? '';

  const selectedModel: CatalogModel | undefined = useMemo(
    () => catalog.find((model) => model.id === selectedServerId),
    [catalog, selectedServerId],
  );

  // Reset the per-request controls when the selected model changes.
  useEffect(() => {
    setThinking(null);
    setEffort('');
  }, [selectedServerId]);

  // Auto-scroll while the user is near the bottom.
  useEffect(() => {
    const node = messagesRef.current;
    if (!node) return;
    const onScroll = () => {
      stickToBottom.current = node.scrollHeight - node.scrollTop - node.clientHeight < 60;
    };
    node.addEventListener('scroll', onScroll);
    return () => node.removeEventListener('scroll', onScroll);
  }, []);

  useEffect(() => {
    const node = messagesRef.current;
    if (node && stickToBottom.current) node.scrollTop = node.scrollHeight;
  }, [activeChat?.messages.length, streaming]);

  const submit = () => {
    const text = draft;
    if (!text.trim() || streaming) return;
    setDraft('');
    stickToBottom.current = true;
    void sendChat(text, {
      thinking: selectedModel?.capabilities?.thinkingKwargs ? thinking : null,
      reasoningEffort: effort || null,
      temperature: null,
      maxTokens: null,
    });
  };

  return (
    <div className="chat-layout">
      <aside className="chat-sessions">
        <div className="chat-sessions-head">
          <span className="section-title" style={{ flex: 1 }}>Chats</span>
          <IconBtn name="plus" title="New chat" onClick={() => { void newChat(selectedServerId || null); }} />
        </div>
        <div className="chat-sessions-list">
          {chats.length === 0 ? (
            <div className="muted small" style={{ padding: '10px 12px' }}>No chats yet.</div>
          ) : chats.map((chat) => (
            <div key={chat.id} className={`chat-item${chat.id === activeChatId ? ' active' : ''}`}
              onClick={() => { void openChat(chat.id); }} role="button" tabIndex={0}
              onKeyDown={(event) => { if (event.key === 'Enter') void openChat(chat.id); }}>
              <Icon name="chat" size={14} />
              <span className="chat-item-title">{chat.title}</span>
              <IconBtn name="trash" title="Delete chat" size={13} onClick={() => { void deleteChat(chat.id); }} />
            </div>
          ))}
        </div>
      </aside>

      <section className="chat-main">
        {!activeChat ? (
          <div className="chat-empty">
            {runningServers.length === 0 ? (
              <>
                <Icon name="models" size={30} />
                <div className="empty-title">No model server is running</div>
                <div className="small">Start one from the model library, then come back and chat.</div>
                <Btn variant="primary" onClick={() => navigate('models')}>
                  <Icon name="models" size={15} /> Open the model library
                </Btn>
              </>
            ) : (
              <>
                <Icon name="chat" size={30} />
                <div className="empty-title">Start a conversation</div>
                <div className="small">Your chats are stored on this machine in the dashboard's data directory.</div>
                <Btn variant="primary" onClick={() => { void newChat(selectedServerId); }}>
                  <Icon name="plus" size={15} /> New chat
                </Btn>
              </>
            )}
          </div>
        ) : (
          <>
            <div className="chat-messages" ref={messagesRef}>
              {activeChat.messages.length === 0 ? (
                <div className="chat-empty" style={{ flex: 1 }}>
                  <Icon name="spark" size={26} />
                  <div className="small">
                    Ask anything. The server is {activeChat.serverId ? activeChat.serverId : 'not set'}
                    {selectedModel ? ` · ${selectedModel.name}` : ''}.
                  </div>
                </div>
              ) : activeChat.messages.map((message) => <MessageView key={message.id} message={message} />)}
            </div>

            <div className="chat-composer">
              <div className="chat-composer-inner">
                <div className="chat-composer-tools">
                  <ModelPicker servers={runningServers} value={selectedServerId} onChange={(id) => {
                    if (activeChat.id) void setChatServer(activeChat.id, id);
                  }} />
                  {selectedModel?.capabilities?.thinkingKwargs ? (
                    <label className="check">
                      <input type="checkbox" checked={thinking === true}
                        onChange={(event) => setThinking(event.target.checked)} />
                      Thinking
                    </label>
                  ) : null}
                  {selectedModel?.capabilities?.reasoningEffort?.length ? (
                    <label className="row" style={{ gap: 6 }}>
                      <span className="small muted">Reasoning</span>
                      <select className="select" style={{ width: 'auto' }} value={effort} onChange={(event) => setEffort(event.target.value)}>
                        <option value="">default</option>
                        {selectedModel.capabilities.reasoningEffort.map((level) => (
                          <option key={level} value={level}>{level}</option>
                        ))}
                      </select>
                    </label>
                  ) : null}
                  <span className="spacer" />
                  {activeChat.serverId ? (
                    <StateBadge state={servers[activeChat.serverId]?.state ?? 'stopped'}
                      health={servers[activeChat.serverId]?.health} />
                  ) : (
                    <span className="badge danger">no server</span>
                  )}
                </div>
                <div className="chat-composer-row">
                  <textarea
                    className="textarea"
                    value={draft}
                    placeholder={runningServers.length === 0
                      ? 'Start a model server to chat…'
                      : 'Message the model… (Enter sends, Shift+Enter adds a line)'}
                    disabled={runningServers.length === 0}
                    onChange={(event) => setDraft(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                        event.preventDefault();
                        submit();
                      }
                    }}
                  />
                  {streaming ? (
                    <Btn variant="danger" onClick={() => { void stopChat(); }}>
                      <Icon name="stop" size={14} /> Stop
                    </Btn>
                  ) : (
                    <Btn variant="primary" onClick={submit} disabled={!draft.trim() || runningServers.length === 0}>
                      <Icon name="send" size={14} /> Send
                    </Btn>
                  )}
                </div>
              </div>
            </div>
          </>
        )}
      </section>
    </div>
  );
}