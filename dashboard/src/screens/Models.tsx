/**
 * The model library: every entry of dashboard/catalog/paiton-models.json. Chat models can be
 * started and stopped through the dashboard (the repo's own launchers run the Docker images);
 * image/video/3D tools show their terminal command and guide.
 */
import { useEffect, useMemo, useState } from 'react';
import { api } from '../lib/client';
import { navigate } from '../lib/router';
import { newChat, startServer, stopServer, useStore } from '../lib/store';
import type { CatalogFlag, CatalogModel, ServerState } from '../lib/types';
import { Badge, Btn, CopyButton, Dialog, Empty, Field, Icon, Notice, StateBadge } from '../components/ui';

const GITHUB = 'https://github.com/Eliovp-BV/paiton-vllm-plugin/blob/main/';

function guideUrl(model: CatalogModel): string {
  return GITHUB + model.guide;
}

function formatContext(contextMax?: number): string | null {
  if (!contextMax) return null;
  return `${contextMax.toLocaleString('en-US')} tokens per request`;
}

// ---------------------------------------------------------------- start dialog

interface StartOptions {
  port: number;
  bind: string;
  apiKey: string;
  cacheDir: string;
  image: string;
  flags: Record<string, string | boolean>;
}

function FlagControl({ flag, value, onChange }: {
  flag: CatalogFlag;
  value: string | boolean;
  onChange: (value: string | boolean) => void;
}) {
  if (flag.bool) {
    return (
      <label className="check">
        <input type="checkbox" checked={Boolean(value)} onChange={(event) => onChange(event.target.checked)} />
        <span>
          {flag.label}
          {flag.note ? <span className="field-hint"> — {flag.note}</span> : null}
        </span>
      </label>
    );
  }
  if (flag.values) {
    return (
      <Field label={flag.label} hint={flag.note}>
        <select className="select" value={String(value ?? flag.default ?? '')}
          onChange={(event) => onChange(event.target.value)}>
          {flag.values.map((entry) => <option key={entry} value={entry}>{entry}</option>)}
        </select>
      </Field>
    );
  }
  return (
    <Field label={flag.label} hint={flag.note}>
      <input className="input" value={String(value ?? '')} placeholder={flag.text}
        onChange={(event) => onChange(event.target.value)} />
    </Field>
  );
}

function StartDialog({ model, onClose }: { model: CatalogModel; onClose: () => void }) {
  const settings = useStore((store) => store.settings);
  const [options, setOptions] = useState<StartOptions>(() => ({
    port: model.api?.port ?? 8000,
    bind: model.api?.bindDefault ?? settings.defaultBind,
    apiKey: '',
    cacheDir: '',
    image: '',
    flags: Object.fromEntries((model.flags ?? []).map((flag) => [flag.id, flag.default ?? (flag.bool ? false : '')])),
  }));
  const [preview, setPreview] = useState<{ command: string; container: string } | null>(null);
  const [starting, setStarting] = useState(false);

  // Debounced command preview from the host (the same plan start() would run).
  useEffect(() => {
    const timer = setTimeout(() => {
      void api.post(`/api/servers/${model.id}/preview`, {
        port: options.port,
        bind: options.bind,
        apiKey: options.apiKey || null,
        flags: options.flags,
        image: options.image || null,
        cacheDir: options.cacheDir || null,
      }).then((result) => setPreview(result)).catch(() => setPreview(null));
    }, 250);
    return () => clearTimeout(timer);
  }, [model.id, options]);

  const start = async () => {
    setStarting(true);
    const ok = await startServer(model.id, {
      port: options.port,
      bind: options.bind,
      apiKey: options.apiKey || null,
      cacheDir: options.cacheDir || null,
      image: options.image || null,
      flags: options.flags,
    });
    setStarting(false);
    if (ok) onClose();
  };

  return (
    <Dialog title={`Start ${model.name}`} onClose={onClose} wide
      footer={(
        <>
          <Btn onClick={onClose}>Cancel</Btn>
          <Btn variant="primary" onClick={() => { void start(); }} disabled={starting}>
            <Icon name="play" size={14} /> {starting ? 'Starting…' : 'Start server'}
          </Btn>
        </>
      )}
    >
      <div className="row wrap" style={{ gap: 12 }}>
        <Field label="Port">
          <input className="input" type="number" min={1} max={65535} style={{ width: 120 }}
            value={options.port} onChange={(event) => setOptions({ ...options, port: Number(event.target.value) })} />
        </Field>
        <Field label="Bind" hint="127.0.0.1 keeps the API on this machine">
          <select className="select" style={{ width: 150 }} value={options.bind}
            onChange={(event) => setOptions({ ...options, bind: event.target.value })}>
            <option value="127.0.0.1">127.0.0.1 (local)</option>
            <option value="0.0.0.0">0.0.0.0 (network)</option>
          </select>
        </Field>
        <Field label="API key (optional)" hint="Stored in the dashboard host's memory only">
          <input className="input" type="password" style={{ width: 200 }} value={options.apiKey}
            placeholder="none" onChange={(event) => setOptions({ ...options, apiKey: event.target.value })} />
        </Field>
      </div>

      {(model.flags ?? []).length > 0 ? (
        <div className="col" style={{ gap: 10 }}>
          <div className="section-title small">Launch flags</div>
          {(model.flags ?? []).map((flag) => (
            <FlagControl key={flag.id} flag={flag} value={options.flags[flag.id] ?? ''}
              onChange={(value) => setOptions({ ...options, flags: { ...options.flags, [flag.id]: value } })} />
          ))}
        </div>
      ) : null}

      <details>
        <summary className="small muted" style={{ cursor: 'pointer' }}>Advanced (cache directory, image)</summary>
        <div className="col" style={{ gap: 10, marginTop: 10 }}>
          <Field label="Cache directory" hint="Weights and runtime cache; empty uses the launcher's default">
            <input className="input" value={options.cacheDir} placeholder={model.launch?.defaultImage ? 'launcher default' : 'launcher default'}
              onChange={(event) => setOptions({ ...options, cacheDir: event.target.value })} />
          </Field>
          <Field label="Image override" hint="Empty uses the image pinned by the launcher">
            <input className="input" value={options.image} placeholder="ghcr.io/eliovp/paiton-vllm-plugin:…"
              onChange={(event) => setOptions({ ...options, image: event.target.value })} />
          </Field>
        </div>
      </details>

      {model.launch?.note ? <Notice>{model.launch.note}</Notice> : null}

      <div className="col" style={{ gap: 6 }}>
        <div className="row">
          <span className="field-label" style={{ flex: 1 }}>Command the dashboard will run</span>
          {preview ? <CopyButton text={preview.command} /> : null}
        </div>
        <pre className="cmd-preview">{preview?.command ?? 'Building…'}</pre>
        {preview?.container ? <div className="field-hint">Container: {preview.container}</div> : null}
      </div>
    </Dialog>
  );
}

// ---------------------------------------------------------------- cards

function ChatCard({ model, server }: { model: CatalogModel; server: ServerState | undefined }) {
  const [showStart, setShowStart] = useState(false);
  const state = server?.state ?? 'stopped';
  const docker = useStore((store) => store.docker);
  const capabilities = model.capabilities;

  const openChatWith = async () => {
    const chat = await newChat(model.id);
    if (chat) navigate('chat');
  };

  return (
    <>
      <div className="card model-card">
        <div className="model-card-head">
          <div style={{ flex: 1, minWidth: 0 }}>
            <div className="row" style={{ gap: 8 }}>
              <span className="model-card-name">{model.name}</span>
              {model.legacy ? <Badge>legacy</Badge> : null}
            </div>
            <div className="model-card-blurb">{model.blurb}</div>
          </div>
          <StateBadge state={state} health={server?.health} />
        </div>

        <div className="model-card-meta">
          <span className="chip"><Icon name="cpu" size={13} /> {model.hardware}</span>
          {formatContext(capabilities?.contextMax) ? (
            <span className="chip"><Icon name="memory" size={13} /> {formatContext(capabilities?.contextMax)}</span>
          ) : null}
          {capabilities?.vision ? <span className="chip">vision</span> : null}
          {capabilities?.thinking ? <span className="chip">thinking</span> : null}
          {capabilities?.tools ? <span className="chip">tools</span> : null}
        </div>

        <ul className="model-card-highlights">
          {model.highlights.map((highlight) => <li key={highlight}>{highlight}</li>)}
        </ul>

        {server?.error ? <Notice tone="danger">{server.error}</Notice> : null}

        <div className="model-card-foot">
          {state === 'running' || state === 'starting' ? (
            <>
              <Btn size="small" onClick={() => { void openChatWith(); }}>
                <Icon name="chat" size={14} /> Chat
              </Btn>
              <Btn size="small" variant="danger" onClick={() => { void stopServer(model.id); }}>
                <Icon name="stop" size={14} /> Stop
              </Btn>
              <span className="spacer" />
              {server?.origin === 'external' ? <Badge tone="info">started outside the dashboard</Badge> : null}
            </>
          ) : (
            <>
              <Btn size="small" variant="primary" disabled={!docker.available}
                title={docker.available ? undefined : docker.error ?? 'Docker is not available'}
                onClick={() => setShowStart(true)}>
                <Icon name="play" size={14} /> Start
              </Btn>
              {state === 'error' ? (
                <Btn size="small" onClick={() => setShowStart(true)}>
                  <Icon name="refresh" size={14} /> Try again
                </Btn>
              ) : null}
              <span className="spacer" />
              <a className="small" href={guideUrl(model)} target="_blank" rel="noreferrer">
                Guide <Icon name="external" size={12} />
              </a>
            </>
          )}
        </div>
      </div>
      {showStart ? <StartDialog model={model} onClose={() => setShowStart(false)} /> : null}
    </>
  );
}

function ToolCard({ model }: { model: CatalogModel }) {
  const ports = model.ports ?? [];
  return (
    <div className="card model-card">
      <div className="model-card-head">
        <div style={{ flex: 1, minWidth: 0 }}>
          <div className="model-card-name">{model.name}</div>
          <div className="model-card-blurb">{model.blurb}</div>
        </div>
        <Badge>{model.category}</Badge>
      </div>
      <div className="model-card-meta">
        <span className="chip"><Icon name="cpu" size={13} /> {model.hardware}</span>
        {ports.map((port) => (
          <span key={`${port.port}-${port.what}`} className="chip mono">:{port.port} {port.what}</span>
        ))}
      </div>
      {model.command ? (
        <div className="col" style={{ gap: 6 }}>
          <div className="row">
            <span className="field-label" style={{ flex: 1 }}>Run it in a terminal</span>
            <CopyButton text={model.command} />
          </div>
          <pre className="cmd-preview">{model.command}</pre>
        </div>
      ) : null}
      <div className="model-card-foot">
        <a className="small" href={guideUrl(model)} target="_blank" rel="noreferrer">
          Guide <Icon name="external" size={12} />
        </a>
        <span className="spacer" />
        {model.stopCommand ? <span className="muted small mono">stop: {model.stopCommand}</span> : null}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- screen

export function ModelsScreen() {
  const catalog = useStore((store) => store.catalog);
  const servers = useStore((store) => store.servers);
  const ready = useStore((store) => store.ready);
  const docker = useStore((store) => store.docker);

  const groups = useMemo(() => {
    const chat = catalog.filter((model) => model.category === 'chat' && !model.legacy);
    const legacy = catalog.filter((model) => model.legacy);
    const others = catalog.filter((model) => model.category !== 'chat');
    return { chat, legacy, others };
  }, [catalog]);

  if (!ready) {
    return (
      <div className="page page-wide">
        <div className="grid cols-3">
          {[0, 1, 2, 3, 4, 5].map((index) => <div key={index} className="skeleton" style={{ height: 210 }} />)}
        </div>
      </div>
    );
  }

  return (
    <div className="page page-wide">
      {!docker.available ? (
        <div style={{ marginBottom: 14 }}>
          <Notice tone="warn">
            Docker is not available on this host{docker.error ? `: ${docker.error}` : ''}. The model library still works,
            but servers cannot be started from the dashboard.
          </Notice>
        </div>
      ) : null}

      <div className="section-head">
        <span className="section-title">Chat, reasoning and coding</span>
        <span className="section-sub">vLLM with the Paiton plugin, behind an OpenAI-compatible API</span>
      </div>
      {groups.chat.length === 0 ? (
        <Empty icon="models" title="The catalog is empty">dashboard/catalog/paiton-models.json has no chat models.</Empty>
      ) : (
        <div className="grid cols-2">
          {groups.chat.map((model) => <ChatCard key={model.id} model={model} server={servers[model.id]} />)}
        </div>
      )}

      {groups.legacy.length > 0 ? (
        <>
          <div className="section-head">
            <span className="section-title">Earlier releases</span>
            <span className="section-sub">superseded; kept for reproducibility</span>
          </div>
          <div className="grid cols-2">
            {groups.legacy.map((model) => <ChatCard key={model.id} model={model} server={servers[model.id]} />)}
          </div>
        </>
      ) : null}

      <div className="section-head">
        <span className="section-title">Image, video, 3D and tools</span>
        <span className="section-sub">these launchers run ComfyUI stacks or batch jobs — start them from a terminal</span>
      </div>
      <div className="grid cols-2">
        {groups.others.map((model) => <ToolCard key={model.id} model={model} />)}
      </div>
    </div>
  );
}