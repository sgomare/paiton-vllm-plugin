/** The UI kit: small primitives in the spirit of Strata's components/ui.tsx. */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { dismissToast, useStore } from '../lib/store';

// ---------------------------------------------------------------- icons

const PATHS: Record<string, string> = {
  chat: 'M4 5.5A2.5 2.5 0 0 1 6.5 3h11A2.5 2.5 0 0 1 20 5.5v8a2.5 2.5 0 0 1-2.5 2.5H9l-4.2 3.6A.8.8 0 0 1 3.5 19V5.5Z',
  models: 'M12 3 3 7.5 12 12l9-4.5L12 3ZM3 12l9 4.5L21 12M3 16.5 12 21l9-4.5',
  servers: 'M4 5h16v5H4V5Zm0 9h16v5H4v-5Zm3-6.5h.01M7 15.5h.01',
  monitor: 'M3 12h4l2.5-6 4 12L16 12h5',
  settings: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm7.4-3a7.4 7.4 0 0 0-.1-1.2l2-1.5-2-3.4-2.3 1a7.6 7.6 0 0 0-2-1.2L14.6 3h-4l-.4 2.6a7.6 7.6 0 0 0-2 1.2l-2.3-1-2 3.4 2 1.5a7.4 7.4 0 0 0 0 2.5l-2 1.5 2 3.4 2.3-1a7.6 7.6 0 0 0 2 1.2l.4 2.6h4l.4-2.6a7.6 7.6 0 0 0 2-1.2l2.3 1 2-3.4-2-1.5c.07-.4.1-.8.1-1.2Z',
  play: 'M7 4.5v15l12-7.5-12-7.5Z',
  stop: 'M6 6h12v12H6V6Z',
  refresh: 'M20 11a8 8 0 1 0-2.3 6.3M20 5v6h-6',
  copy: 'M9 9h10v10H9V9Zm-4 6V5h10',
  external: 'M14 4h6v6M20 4l-9 9M18 13v6H5V6h6',
  x: 'M6 6l12 12M18 6 6 18',
  plus: 'M12 5v14M5 12h14',
  trash: 'M5 7h14M9 7V5h6v2m-7 0 1 13h6l1-13',
  key: 'M14 10a4 4 0 1 0-4 4m4-4-8.5 8.5M8 16l2 2',
  terminal: 'm5 8 4 4-4 4M12 16h7',
  cpu: 'M9 9h6v6H9V9Zm-4 2H3m2 4H3m18-4h-2m2 4h-2M9 5V3m6 2V3M9 21v-2m6 2v-2M5 7h14v12H5V7Z',
  memory: 'M4 8h16v8H4V8Zm3 12v-3m4 3v-3m4 3v-3M8 8V5m4 3V5m4 3V5',
  temperature: 'M10 13.5V5a2 2 0 1 1 4 0v8.5a4.5 4.5 0 1 1-4 0Z',
  power: 'M12 3v9m6-6.7a8 8 0 1 1-12 0',
  check: 'm5 12 5 5L20 7',
  alert: 'M12 3 2 20h20L12 3Zm0 7v5m0 3v.01',
  info: 'M12 8h.01M12 11v6M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z',
  chevron: 'm9 6 6 6-6 6',
  send: 'M4 12h14m0 0-6-6m6 6-6 6',
  logs: 'M5 5h14M5 10h14M5 15h9M5 20h5',
  spark: 'M12 2v4m0 12v4M2 12h4m12 0h4M5 5l2.8 2.8m8.4 8.4L19 19M19 5l-2.8 2.8M7.8 16.2 5 19',
  link: 'M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71',
  disk: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Zm0-7a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z',
};

export function Icon({ name, size = 17 }: { name: keyof typeof PATHS | string; size?: number }) {
  const d = PATHS[name] ?? PATHS.info;
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}

// ---------------------------------------------------------------- buttons

export function Btn({ children, onClick, variant = 'default', size, disabled, title, type = 'button' }: {
  children: ReactNode;
  onClick?: () => void;
  variant?: 'default' | 'primary' | 'danger' | 'ghost';
  size?: 'small' | 'big';
  disabled?: boolean;
  title?: string;
  type?: 'button' | 'submit';
}) {
  const classes = ['btn'];
  if (variant !== 'default') classes.push(variant);
  if (size) classes.push(size);
  return (
    <button type={type} className={classes.join(' ')} onClick={onClick} disabled={disabled} title={title}>
      {children}
    </button>
  );
}

export function IconBtn({ name, onClick, title, disabled, size = 16 }: {
  name: string;
  onClick?: () => void;
  title: string;
  disabled?: boolean;
  size?: number;
}) {
  return (
    <button type="button" className="icon-btn" onClick={onClick} title={title} disabled={disabled} aria-label={title}>
      <Icon name={name} size={size} />
    </button>
  );
}

// ---------------------------------------------------------------- badges

export function Badge({ children, tone }: { children: ReactNode; tone?: 'ok' | 'warn' | 'danger' | 'info' | 'accent' }) {
  return <span className={`badge${tone ? ` ${tone}` : ''}`}>{children}</span>;
}

export function StateBadge({ state, health }: { state: string; health?: string }) {
  if (state === 'running') {
    return health === 'unhealthy'
      ? <Badge tone="warn">running · API not answering</Badge>
      : <Badge tone="ok">running</Badge>;
  }
  if (state === 'starting') return <Badge tone="info">starting…</Badge>;
  if (state === 'stopping') return <Badge tone="warn">stopping…</Badge>;
  if (state === 'error') return <Badge tone="danger">error</Badge>;
  return <Badge>stopped</Badge>;
}

// ---------------------------------------------------------------- layout helpers

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      {children}
      {hint ? <span className="field-hint">{hint}</span> : null}
    </label>
  );
}

export function Seg<T extends string>({ options, value, onChange }: {
  options: { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <span className="seg">
      {options.map((option) => (
        <button key={option.value} type="button" className={value === option.value ? 'active' : ''}
          onClick={() => onChange(option.value)}>
          {option.label}
        </button>
      ))}
    </span>
  );
}

export function Empty({ icon = 'info', title, children }: { icon?: string; title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <Icon name={icon} size={26} />
      <div className="empty-title">{title}</div>
      {children ? <div className="small">{children}</div> : null}
    </div>
  );
}

export function Notice({ tone, children }: { tone?: 'warn' | 'danger' | 'info'; children: ReactNode }) {
  const icon = tone === 'danger' || tone === 'warn' ? 'alert' : 'info';
  return (
    <div className={`notice${tone ? ` ${tone}` : ''}`}>
      <Icon name={icon} size={16} />
      <div>{children}</div>
    </div>
  );
}

// ---------------------------------------------------------------- dialog

export function Dialog({ title, onClose, children, footer, wide }: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="dialog-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div className={`dialog${wide ? ' wide' : ''}`} ref={ref} role="dialog" aria-modal="true" aria-label={title}>
        <div className="dialog-head">
          <div className="dialog-title">{title}</div>
          <IconBtn name="x" title="Close" onClick={onClose} />
        </div>
        <div className="dialog-body">{children}</div>
        {footer ? <div className="dialog-foot">{footer}</div> : null}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- toasts

export function Toasts() {
  const toasts = useStore((store) => store.toasts);
  if (toasts.length === 0) return null;
  return (
    <div className="toasts">
      {toasts.map((toast) => (
        <div key={toast.id} className={`toast${toast.kind !== 'info' ? ` ${toast.kind}` : ''}`}>
          <Icon name={toast.kind === 'error' ? 'alert' : toast.kind === 'success' ? 'check' : 'info'} size={15} />
          <div style={{ flex: 1 }}>{toast.text}</div>
          <IconBtn name="x" title="Dismiss" size={13} onClick={() => dismissToast(toast.id)} />
        </div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- copy button

export function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Btn size="small" onClick={() => {
      void navigator.clipboard.writeText(text).then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1600);
      }).catch(() => {});
    }}>
      <Icon name={copied ? 'check' : 'copy'} size={14} />
      {copied ? 'Copied' : label}
    </Btn>
  );
}

// ---------------------------------------------------------------- bar

export function Bar({ pct, tone }: { pct: number; tone?: string }) {
  const clamped = Math.max(0, Math.min(100, pct));
  return (
    <div className="bar" role="progressbar" aria-valuenow={Math.round(clamped)} aria-valuemin={0} aria-valuemax={100}>
      <div style={{ width: `${clamped}%`, background: tone }} />
    </div>
  );
}