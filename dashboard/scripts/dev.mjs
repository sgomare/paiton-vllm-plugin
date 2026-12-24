/**
 * Dev runner: starts the dashboard host (server/index.mjs) and Vite together, like Strata's
 * scripts/dev.mjs. Both die together on Ctrl-C.
 *
 *   PAITON_DASHBOARD_PORT  host port (default 8891)
 *   PAITON_DASHBOARD_BIND  host bind (default 127.0.0.1)
 */
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');

const port = process.env.PAITON_DASHBOARD_PORT ?? '8891';
const bind = process.env.PAITON_DASHBOARD_BIND ?? '127.0.0.1';

const children = [];
function run(name, color, command, args, env) {
  const child = spawn(command, args, { cwd: root, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  const tag = `\x1b[${color}m[${name}]\x1b[0m `;
  const pipe = (stream) => {
    let buffer = '';
    stream.on('data', (chunk) => {
      buffer += chunk.toString();
      let index;
      while ((index = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 1);
        if (line.trim()) process.stdout.write(tag + line + '\n');
      }
    });
  };
  pipe(child.stdout);
  pipe(child.stderr);
  child.on('exit', (code) => {
    process.stdout.write(tag + `exited with code ${code}\n`);
    shutdown(code ?? 0);
  });
  children.push(child);
}

let shuttingDown = false;
function shutdown(code) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of children) {
    try { child.kill('SIGTERM'); } catch { /* already gone */ }
  }
  setTimeout(() => process.exit(code), 300);
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

run('host', '36', process.execPath, [path.join(root, 'server', 'index.mjs')], {
  PAITON_DASHBOARD_PORT: port,
  PAITON_DASHBOARD_BIND: bind,
});
run('web', '35', process.execPath, [path.join(root, 'node_modules', 'vite', 'bin', 'vite.js')], {
  PAITON_HOST: `http://127.0.0.1:${port}`,
});

process.stdout.write(`\nPaiton dashboard dev: host on http://127.0.0.1:${port}, web on http://127.0.0.1:5188\n\n`);