/**
 * The about page: read-only by design. Static information only — what the dashboard is, how it
 * connects to Paiton, where its data lives and the attributions. No controls, no state.
 */
import type { ReactNode } from 'react';
import { BrandMark } from '../components/Brand';
import { Badge, Icon } from '../components/ui';

const GITHUB = 'https://github.com/Eliovp-BV/paiton-vllm-plugin';
const STRATA = 'https://github.com/Niko1221/Strata';

function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="card col" style={{ gap: 8 }}>
      <div className="section-title" style={{ fontSize: 14 }}>{title}</div>
      <div className="small" style={{ color: 'var(--pd-ink-soft)' }}>{children}</div>
    </div>
  );
}

export function AboutScreen() {
  return (
    <div className="page page-wide" style={{ maxWidth: 760 }}>
      <div className="card col" style={{ gap: 10, alignItems: 'flex-start' }}>
        <div className="row" style={{ gap: 12 }}>
          <BrandMark size={44} />
          <div>
            <div style={{ fontSize: 18, fontWeight: 700 }}>Paiton Dashboard</div>
            <div className="muted small">a Strata-style web GUI for the Paiton vLLM plugin</div>
          </div>
        </div>
        <div className="row wrap" style={{ gap: 6 }}>
          <Badge tone="accent">read-only page</Badge>
          <Badge>Apache-2.0</Badge>
          <Badge>runs on the model host</Badge>
        </div>
      </div>

      <div className="section-head">
        <span className="section-title">What it does</span>
      </div>
      <Block title="One dashboard for the whole library">
        The dashboard browses the model catalog in <span className="mono">dashboard/catalog/paiton-models.json</span>,
        starts and stops the repository's own Docker launchers (<span className="mono">models/*/serve-docker.sh</span>,
        <span className="mono"> run-qwen4-35b.sh</span>, <span className="mono">run-rocm10.sh</span>,
        <span className="mono"> run-flashnext.sh</span>), chats with the running servers and shows live metrics.
        It never replaces a launcher: the exact commands the launchers document are what it runs.
      </Block>

      <div className="section-head">
        <span className="section-title">How it connects</span>
      </div>
      <Block title="Browser → dashboard host → your servers">
        <div className="col" style={{ gap: 6 }}>
          <div className="row" style={{ gap: 8 }}>
            <Icon name="chat" size={14} />
            <span><strong>Chat</strong> — the vLLM servers send no CORS headers, so the dashboard host proxies
              <span className="mono"> /v1/chat/completions </span>and streams the answer back as NDJSON frames
              (the same protocol Strata's host uses).</span>
          </div>
          <div className="row" style={{ gap: 8 }}>
            <Icon name="servers" size={14} />
            <span><strong>Servers</strong> — the host spawns the launchers, watches the containers with
              <span className="mono"> docker ps</span>, adopts containers you started in a terminal, and probes
              <span className="mono"> /health</span>.</span>
          </div>
          <div className="row" style={{ gap: 8 }}>
            <Icon name="monitor" size={14} />
            <span><strong>Monitor</strong> — queue and KV-cache numbers come from each server's
              <span className="mono"> /metrics</span>; GPU sensors come from <span className="mono">rocm-smi</span> or
              <span className="mono"> amd-smi</span>, host counters from <span className="mono">/proc</span>;
              tokens per second and time-to-first-token are measured by the host during chat turns.</span>
          </div>
          <div className="row" style={{ gap: 8 }}>
            <Icon name="spark" size={14} />
            <span><strong>Live updates</strong> — one server-sent-events channel pushes state changes and a
              monitor snapshot once per second.</span>
          </div>
        </div>
      </Block>

      <div className="section-head">
        <span className="section-title">Your data</span>
      </div>
      <Block title="Stored locally, nothing leaves the machine">
        Chat history lives in <span className="mono">dashboard/.data/chats/</span> on the machine running the
        dashboard. API keys you set for a running server are kept in the host's memory only — never written to
        disk, never sent anywhere except the server they belong to. The dashboard binds to 127.0.0.1 by default.
      </Block>

      <div className="section-head">
        <span className="section-title">Attribution</span>
      </div>
      <Block title="Ported from Strata, built for Paiton">
        <div className="col" style={{ gap: 6 }}>
          <div>
            Interface design and interaction patterns (design tokens, hash routing, the SSE state channel,
            NDJSON chat frames, the monitor merge) are ported from{' '}
            <a href={STRATA} target="_blank" rel="noreferrer">Strata</a>, MIT License,
            © Niko1221 and the Strata contributors.
          </div>
          <div>
            Paiton is Apache-2.0, © ElioVP. Model images, weights and launchers keep their own licenses —
            see the repository's <span className="mono">LICENSE</span> and{' '}
            <span className="mono">THIRD_PARTY_NOTICES.md</span>.
          </div>
          <div className="row wrap" style={{ gap: 10 }}>
            <a href={GITHUB} target="_blank" rel="noreferrer">Paiton repository <Icon name="external" size={12} /></a>
            <a href={`${GITHUB}/blob/main/dashboard/README.md`} target="_blank" rel="noreferrer">Dashboard README <Icon name="external" size={12} /></a>
            <a href={STRATA} target="_blank" rel="noreferrer">Strata <Icon name="external" size={12} /></a>
          </div>
        </div>
      </Block>
    </div>
  );
}