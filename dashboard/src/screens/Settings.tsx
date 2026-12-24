/** Settings: appearance, launch defaults, host info and attribution. */
import { useEffect, useState } from 'react';
import { api } from '../lib/client';
import { setTheme, useStore } from '../lib/store';
import { Btn, Field, Icon, Notice, Seg } from '../components/ui';

export function SettingsScreen() {
  const settings = useStore((store) => store.settings);
  const theme = useStore((store) => store.theme);
  const connection = useStore((store) => store.connection);
  const [health, setHealth] = useState<Awaited<ReturnType<typeof api.get>> | null>(null);
  const [logTail, setLogTail] = useState(String(settings.logTail));

  useEffect(() => {
    void api.get('/api/health').then(setHealth).catch(() => setHealth(null));
  }, []);

  const saveDefaults = async () => {
    try {
      await api.put('/api/settings', { logTail: Number(logTail) || 200 });
    } catch { /* the toast from the store covers failures elsewhere; settings push back over SSE */ }
  };

  return (
    <div className="page page-wide" style={{ maxWidth: 760 }}>
      <div className="section-head">
        <span className="section-title">Appearance</span>
      </div>
      <div className="card col" style={{ gap: 12 }}>
        <Field label="Theme" hint="Follows the system unless you pick one">
          <Seg
            options={[{ value: 'system', label: 'System' }, { value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark' }]}
            value={theme}
            onChange={(value) => setTheme(value)}
          />
        </Field>
      </div>

      <div className="section-head">
        <span className="section-title">Starting servers</span>
        <span className="section-sub">defaults for the start dialog; each model keeps its own port</span>
      </div>
      <div className="card col" style={{ gap: 12 }}>
        <div className="row wrap" style={{ gap: 16 }}>
          <Field label="Default bind">
            <Seg
              options={[{ value: '127.0.0.1', label: '127.0.0.1 (local)' }, { value: '0.0.0.0', label: '0.0.0.0 (network)' }]}
              value={settings.defaultBind}
              onChange={(value) => { void api.put('/api/settings', { defaultBind: value }); }}
            />
          </Field>
          <Field label="Log tail (lines)">
            <div className="row" style={{ gap: 6 }}>
              <input className="input" style={{ width: 90 }} value={logTail}
                onChange={(event) => setLogTail(event.target.value)} />
              <Btn size="small" onClick={() => { void saveDefaults(); }}>Save</Btn>
            </div>
          </Field>
        </div>
        <Notice tone="info">
          Binding a server to 0.0.0.0 exposes its API to your network. The launchers then recommend an API key
          (set one in the start dialog or on the Servers page).
        </Notice>
      </div>

      <div className="section-head">
        <span className="section-title">This host</span>
      </div>
      <div className="card col" style={{ gap: 8 }}>
        <div className="row"><Icon name="info" size={15} /><span className="small">Dashboard version</span><span className="spacer" /><span className="mono small">{health?.version ?? '—'}</span></div>
        <div className="row"><Icon name="info" size={15} /><span className="small">Event channel</span><span className="spacer" /><span className="small">{connection}</span></div>
        <div className="row"><Icon name="servers" size={15} /><span className="small">Docker</span><span className="spacer" /><span className="small">{health?.docker?.available ? 'available' : health?.docker?.error ?? '—'}</span></div>
        <div className="row"><Icon name="terminal" size={15} /><span className="small">Repository</span><span className="spacer" /><span className="mono small">{health?.repoRoot ?? '—'}</span></div>
        <div className="row"><Icon name="models" size={15} /><span className="small">Catalog</span><span className="spacer" /><span className="mono small">{health?.catalogFile ?? '—'}</span></div>
      </div>
    </div>
  );
}