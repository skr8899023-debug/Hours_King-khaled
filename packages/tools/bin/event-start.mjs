#!/usr/bin/env node
/**
 * Event startup.
 *
 * One command an operator runs at the venue. It brings up the gateway and the
 * web front-ends, optionally opens a Cloudflare Named Tunnel, waits until
 * everything actually answers, runs the preflight, and then prints the three
 * URLs the day depends on.
 *
 * It deliberately does not exit when a child process dies quietly — an
 * operator staring at a blank display needs to see *which* process went and
 * why, not a shell prompt.
 *
 * Usage:
 *   npm run event:start
 *   npm run event:start -- --tunnel my-tunnel-name
 *   npm run event:start -- --no-preflight
 */

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '../../..');

const args = parseArgs(process.argv.slice(2));
await loadDotEnv(join(ROOT, '.env'));

const GATEWAY = (process.env.VITE_GATEWAY_URL ?? 'http://127.0.0.1:8787').replace(/\/$/, '');
const PUBLIC_URL = (process.env.VITE_PUBLIC_URL ?? 'http://127.0.0.1:5173').replace(/\/$/, '');
const TUNNEL = args.tunnel ?? process.env.CLOUDFLARE_TUNNEL_NAME ?? '';
const EVENT_NAME = process.env.EVENT_NAME ?? 'Riders of the Kingdom';

const children = [];

banner();

// ─── Environment sanity, before anything is started ──────────────────────────

const missing = [];
if (!process.env.ROOM_SIGNING_SECRET || process.env.ROOM_SIGNING_SECRET.length < 16) {
  missing.push('ROOM_SIGNING_SECRET (min 16 chars — generate with: openssl rand -hex 32)');
}
if (!process.env.HOST_PASSWORD) missing.push('HOST_PASSWORD');

if (missing.length > 0) {
  console.error('  Cannot start. Missing configuration:\n');
  for (const item of missing) console.error(`    • ${item}`);
  console.error('\n  Copy .env.example to .env and fill it in, or set these in the environment.');
  console.error('  In production these belong in `wrangler secret put`, not in .env.\n');
  process.exit(1);
}

if (process.env.ROOM_SIGNING_SECRET.includes('dev-only-insecure')) {
  console.warn('  ⚠  ROOM_SIGNING_SECRET is still the example value from .env.example.');
  console.warn('     Every join and reconnect token is forgeable. Replace it before a public event.\n');
}

// ─── Start processes ─────────────────────────────────────────────────────────

start('gateway', 'npm', ['run', 'dev:server'], '\x1b[35m');
start('web', 'npm', ['run', 'dev:client'], '\x1b[36m');

if (TUNNEL) {
  if (hasCommand('cloudflared')) {
    start('tunnel', 'cloudflared', ['tunnel', 'run', TUNNEL], '\x1b[33m');
  } else {
    console.warn(`  ⚠  cloudflared not found on PATH — tunnel "${TUNNEL}" not started.\n`);
  }
}

// ─── Wait for readiness ──────────────────────────────────────────────────────

console.log('  Waiting for services…\n');

const gatewayReady = await waitFor(`${GATEWAY}/healthz`, 45_000);
console.log(`    gateway  ${gatewayReady ? 'up' : 'DID NOT START'}   ${GATEWAY}`);

const webReady = await waitFor(PUBLIC_URL, 45_000);
console.log(`    web      ${webReady ? 'up' : 'DID NOT START'}   ${PUBLIC_URL}`);
console.log('');

if (!gatewayReady || !webReady) {
  console.error('  A service failed to start. Check the logs above; processes are still running.\n');
} else if (args.preflight !== false && !args['no-preflight']) {
  console.log('  Running preflight…\n');
  await run('node', [join(__dirname, 'preflight.mjs')]);
}

// ─── Operator card ───────────────────────────────────────────────────────────

console.log('');
console.log('  ' + '═'.repeat(64));
console.log(`  ${EVENT_NAME}`);
console.log('  ' + '═'.repeat(64));
console.log('');
console.log('  Open these, in this order:');
console.log('');
console.log(`    1. Operator console   ${PUBLIC_URL}/host`);
console.log('       Log in, press "إنشاء غرفة" (Create room), note the room code.');
console.log('');
console.log(`    2. Big screen         ${PUBLIC_URL}/display?code=<ROOM CODE>`);
console.log('       Put this full-screen on the venue display. Click once to enable audio.');
console.log('');
console.log(`    3. Visitors scan the QR on the big screen, or go to ${PUBLIC_URL}/join`);
console.log('');
console.log(`    Side screen (optional)  ${PUBLIC_URL}/leaderboard`);
console.log('');
console.log('  Press Ctrl-C to stop everything.');
console.log('');

// ─── Lifecycle ───────────────────────────────────────────────────────────────

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    console.log('\n  Shutting down…');
    for (const child of children) {
      try {
        child.kill('SIGTERM');
      } catch {
        /* already gone */
      }
    }
    setTimeout(() => process.exit(0), 500);
  });
}

// Keep the process alive so the children keep running and their output keeps
// streaming to the operator's terminal.
setInterval(() => {}, 1 << 30);

// ─── Helpers ─────────────────────────────────────────────────────────────────

function banner() {
  console.log('');
  console.log('  فرسان المملكة — Riders of the Kingdom');
  console.log('  Event startup');
  console.log('  ' + '─'.repeat(64));
  console.log('');
}

function start(name, command, commandArgs, colour) {
  const child = spawn(command, commandArgs, {
    cwd: ROOT,
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
    shell: process.platform === 'win32',
  });

  const prefix = `${colour}[${name}]\x1b[0m`;
  const pipe = (stream, isError) => {
    stream.setEncoding('utf8');
    let buffer = '';
    stream.on('data', (chunk) => {
      buffer += chunk;
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (line.trim()) console[isError ? 'error' : 'log'](`  ${prefix} ${line}`);
      }
    });
  };

  pipe(child.stdout, false);
  pipe(child.stderr, true);

  child.on('exit', (code, signal) => {
    if (signal === 'SIGTERM') return;
    console.error(`  ${prefix} exited with code ${code}. The event is degraded.`);
  });

  children.push(child);
  return child;
}

function run(command, commandArgs) {
  return new Promise((resolvePromise) => {
    const child = spawn(command, commandArgs, {
      cwd: ROOT,
      env: process.env,
      stdio: 'inherit',
      shell: process.platform === 'win32',
    });
    child.on('exit', () => resolvePromise());
    child.on('error', () => resolvePromise());
  });
}

function hasCommand(command) {
  try {
    const which = process.platform === 'win32' ? 'where' : 'which';
    const result = spawn(which, [command], { stdio: 'ignore' });
    return result.pid !== undefined;
  } catch {
    return false;
  }
}

async function waitFor(url, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 2000);
      const response = await fetch(url, { signal: controller.signal });
      clearTimeout(timer);
      if (response.ok || response.status < 500) return true;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 800));
  }
  return false;
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) continue;
    const key = arg.slice(2);
    const next = argv[i + 1];
    if (next && !next.startsWith('--')) {
      out[key] = next;
      i++;
    } else {
      out[key] = true;
    }
  }
  return out;
}

async function loadDotEnv(path) {
  if (!existsSync(path)) return;
  const content = await readFile(path, 'utf8');
  for (const line of content.split('\n')) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!match) continue;
    const [, key, rawValue] = match;
    if (process.env[key] !== undefined) continue;
    process.env[key] = rawValue.replace(/^["']|["']$/g, '');
  }
}
