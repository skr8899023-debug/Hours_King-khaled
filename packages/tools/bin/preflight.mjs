#!/usr/bin/env node
/**
 * Event preflight.
 *
 * Run this before doors open. It checks the things that actually go wrong at
 * a live event, in the order they bite: the gateway is down, the secrets were
 * never set, the public URL in the QR points at localhost, the controller
 * bundle quietly grew a 3D dependency, a phone cannot reach the WebSocket.
 *
 * Exit codes:
 *   0  everything passed, or passed with warnings
 *   1  at least one FAIL — do not open the doors
 *
 * Usage:
 *   npm run event:preflight
 *   npm run event:preflight -- --gateway https://riders.example.sa --strict
 */

import { readFile, readdir, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '../../..');

// ─── Arguments and environment ───────────────────────────────────────────────

const args = parseArgs(process.argv.slice(2));
await loadDotEnv(join(ROOT, '.env'));

const GATEWAY = (args.gateway ?? process.env.VITE_GATEWAY_URL ?? 'http://127.0.0.1:8787').replace(
  /\/$/,
  '',
);
const PUBLIC_URL = (args.public ?? process.env.VITE_PUBLIC_URL ?? 'http://127.0.0.1:5173').replace(
  /\/$/,
  '',
);
const HOST_PASSWORD = process.env.HOST_PASSWORD ?? '';
const STRICT = Boolean(args.strict);
const TIMEOUT_MS = Number(args.timeout ?? 6000);

// ─── Report ──────────────────────────────────────────────────────────────────

const results = [];

function record(status, area, name, detail) {
  results.push({ status, area, name, detail });
}

const pass = (area, name, detail) => record('PASS', area, name, detail);
const warn = (area, name, detail) => record('WARN', area, name, detail);
const fail = (area, name, detail) => record('FAIL', area, name, detail);

// ─── Checks ──────────────────────────────────────────────────────────────────

async function checkGateway() {
  const health = await fetchJson(`${GATEWAY}/healthz`);
  if (!health.ok) {
    fail('gateway', 'Gateway health', `${GATEWAY}/healthz — ${health.error}`);
    return false;
  }
  pass('gateway', 'Gateway health', `${GATEWAY} responding`);

  const ready = await fetchJson(`${GATEWAY}/readyz`);
  if (!ready.ok && ready.status !== 503) {
    fail('gateway', 'Gateway readiness', ready.error);
    return false;
  }

  const body = ready.data ?? {};
  const checks = body.checks ?? {};

  // Each readiness sub-check is reported separately: "not ready" is useless
  // to an operator at 08:00, "ADMIN_PASSWORD is not set" is actionable.
  report('config', 'Signing secret set', checks.signingSecret, 'ROOM_SIGNING_SECRET missing or too short');
  report('config', 'Host password set', checks.hostPassword, 'HOST_PASSWORD not set — /host cannot be used');
  report('database', 'Database reachable', checks.database, 'D1 binding not answering');
  report('gateway', 'Durable Objects bound', checks.durableObjects, 'RACE_ROOM binding missing');

  if (body.protocolVersion !== undefined) {
    pass('gateway', 'Versions', `protocol v${body.protocolVersion}, sim v${body.simVersion}`);
  }

  return Boolean(body.ready);
}

function report(area, name, ok, failDetail) {
  if (ok === undefined) warn(area, name, 'not reported by the gateway');
  else if (ok) pass(area, name);
  else fail(area, name, failDetail);
}

async function checkPublicRoutes() {
  const routes = [
    ['/', 'Landing page'],
    ['/display', 'Display'],
    ['/join', 'Join page'],
    ['/controller', 'Controller'],
    ['/host', 'Host console'],
    ['/leaderboard', 'Leaderboard'],
    ['/admin', 'Admin console'],
  ];

  for (const [path, name] of routes) {
    const result = await fetchStatus(`${PUBLIC_URL}${path}`);
    if (result.ok) pass('routes', name, `${PUBLIC_URL}${path}`);
    else if (result.status === 404) {
      // Vite dev serves /display.html; a rewrite is needed for /display.
      const withExt = await fetchStatus(`${PUBLIC_URL}${path === '/' ? '/index' : path}.html`);
      if (withExt.ok) {
        warn(
          'routes',
          name,
          `${path} returned 404 but ${path}.html works — add the rewrite rule from docs/deployment.md`,
        );
      } else {
        fail('routes', name, `${PUBLIC_URL}${path} — ${result.error ?? result.status}`);
      }
    } else {
      fail('routes', name, `${PUBLIC_URL}${path} — ${result.error ?? result.status}`);
    }
  }
}

async function checkPublicUrl() {
  const isLocal = /^https?:\/\/(127\.0\.0\.1|localhost|0\.0\.0\.0)/.test(PUBLIC_URL);
  if (isLocal) {
    // The QR code embeds this URL. A localhost QR scans fine on the operator's
    // laptop and fails on every single visitor phone — the classic event
    // failure, and the one worth shouting about.
    warn(
      'qr',
      'Public URL is local',
      `${PUBLIC_URL} — QR codes will not work on visitor phones. Set VITE_PUBLIC_URL to the tunnel or venue URL.`,
    );
  } else if (!PUBLIC_URL.startsWith('https://')) {
    warn(
      'qr',
      'Public URL is not HTTPS',
      `${PUBLIC_URL} — iOS blocks vibration and some sensors on plain HTTP.`,
    );
  } else {
    pass('qr', 'Public URL', PUBLIC_URL);
  }

  const origins = (process.env.ALLOWED_ORIGINS ?? '').split(',').map((o) => o.trim());
  if (origins.filter(Boolean).length === 0) {
    warn('config', 'Allowed origins', 'ALLOWED_ORIGINS is empty — every origin is accepted');
  } else if (!isLocal && !origins.some((o) => o === PUBLIC_URL)) {
    fail(
      'config',
      'Allowed origins',
      `${PUBLIC_URL} is not in ALLOWED_ORIGINS (${origins.join(', ')}) — browsers will be refused`,
    );
  } else {
    pass('config', 'Allowed origins', origins.join(', '));
  }
}

async function checkHostAuthAndRoom() {
  if (!HOST_PASSWORD) {
    warn('host', 'Host authorisation', 'HOST_PASSWORD not available to preflight — skipping room test');
    return null;
  }

  const login = await fetchJson(`${GATEWAY}/api/host/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: HOST_PASSWORD }),
  });

  if (!login.ok || !login.data?.token) {
    fail('host', 'Host authorisation', login.error ?? 'no token returned');
    return null;
  }
  pass('host', 'Host authorisation', 'operator login accepted');

  // A wrong password must be refused — this catches a gateway deployed with
  // auth accidentally disabled.
  const bad = await fetchJson(`${GATEWAY}/api/host/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: `${HOST_PASSWORD}-wrong` }),
  });
  if (bad.status === 401) pass('host', 'Bad password refused');
  else fail('host', 'Bad password refused', `expected 401, got ${bad.status}`);

  const created = await fetchJson(`${GATEWAY}/api/rooms`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${login.data.token}`,
    },
    body: JSON.stringify({ stageId: 'taif', mode: 'live_race', seatCount: 8 }),
  });

  if (!created.ok || !created.data?.code) {
    fail('host', 'Room creation', created.error ?? 'no room code returned');
    return null;
  }

  const room = created.data;
  pass('host', 'Room creation', `room ${room.code} created`);

  // The QR payload must point at the public URL, carry the code, and carry a
  // join token — and must not carry anything else.
  if (typeof room.joinUrl === 'string') {
    try {
      const url = new URL(room.joinUrl);
      const hasCode = url.searchParams.get('code') === room.code;
      const hasToken = Boolean(url.searchParams.get('k'));
      const pointsPublic = room.joinUrl.startsWith(PUBLIC_URL);

      if (hasCode && hasToken && pointsPublic) {
        pass('qr', 'Join URL', room.joinUrl.replace(/k=[^&]+/, 'k=<token>'));
      } else {
        fail(
          'qr',
          'Join URL',
          `code=${hasCode} token=${hasToken} public=${pointsPublic} — ${room.joinUrl}`,
        );
      }

      const leaked = [...url.searchParams.keys()].filter(
        (key) => !['code', 'k', 'locale'].includes(key),
      );
      if (leaked.length > 0) {
        fail('qr', 'Join URL contents', `unexpected parameters in QR payload: ${leaked.join(', ')}`);
      } else {
        pass('qr', 'Join URL carries no host secret');
      }
    } catch {
      fail('qr', 'Join URL', `not a valid URL: ${room.joinUrl}`);
    }
  }

  const info = await fetchJson(`${GATEWAY}/api/rooms/${room.code}`);
  if (info.ok) pass('host', 'Room lookup', `${info.data.freeSeats} free seats`);
  else fail('host', 'Room lookup', info.error);

  return room;
}

async function checkWebSocket(room) {
  if (!room) {
    warn('network', 'WebSocket', 'no room available — skipped');
    return;
  }

  const wsUrl = `${GATEWAY.replace(/^http/, 'ws')}/ws?code=${room.code}`;
  const result = await tryWebSocket(wsUrl, room);

  if (result.connected) pass('network', 'WebSocket connect', wsUrl);
  else fail('network', 'WebSocket connect', result.error);

  if (result.welcomed) {
    pass('network', 'Handshake', `welcome received, course has ${result.obstacles} obstacles`);
  } else if (result.connected) {
    fail('network', 'Handshake', result.error ?? 'no welcome message received');
  }

  if (result.rejectedBadProtocol) {
    pass('network', 'Protocol version enforced');
  } else if (result.connected) {
    warn('network', 'Protocol version enforced', 'a mismatched protocol version was not refused');
  }
}

async function checkBundles() {
  const dist = join(ROOT, 'packages/client/dist');
  if (!existsSync(dist)) {
    warn('assets', 'Client build', 'no dist/ — run `npm run build` before the event');
    return;
  }

  const controllerHtml = await readFile(join(dist, 'controller.html'), 'utf8').catch(() => null);
  if (!controllerHtml) {
    fail('assets', 'Controller build', 'dist/controller.html missing');
    return;
  }

  const referenced = [...controllerHtml.matchAll(/\/assets\/([^"']+)/g)].map((m) => m[1]);

  // The controller must never pull in the 3D renderer. This is the check that
  // keeps a phone on venue wifi interactive in under two seconds, and it is
  // exactly the kind of thing an innocuous-looking import can break.
  const heavy = referenced.filter((file) => /^(three|qrcode)-/.test(file));
  if (heavy.length > 0) {
    fail(
      'assets',
      'Controller bundle isolation',
      `controller loads ${heavy.join(', ')} — the mobile controller must not import Three.js`,
    );
  } else {
    pass('assets', 'Controller bundle isolation', 'no Three.js in the controller graph');
  }

  let totalBytes = 0;
  for (const file of referenced) {
    if (file.endsWith('.map')) continue;
    const info = await stat(join(dist, 'assets', file)).catch(() => null);
    if (info) totalBytes += info.size;
  }
  totalBytes += Buffer.byteLength(controllerHtml);

  const kb = Math.round(totalBytes / 1024);
  // ~250 kB uncompressed is roughly a second on a congested venue 4G cell.
  if (kb > 400) fail('assets', 'Controller payload', `${kb} kB — too heavy for a venue phone`);
  else if (kb > 250) warn('assets', 'Controller payload', `${kb} kB — heavier than the 250 kB target`);
  else pass('assets', 'Controller payload', `${kb} kB`);

  const displayHtml = await readFile(join(dist, 'display.html'), 'utf8').catch(() => null);
  if (displayHtml && /\/assets\/three-/.test(displayHtml)) {
    pass('assets', 'Display renderer present');
  } else {
    fail('assets', 'Display renderer present', 'display.html does not load the Three.js chunk');
  }

  // Keyboard fallback: the reliable backup when a phone fails at an event.
  const controllerChunk = referenced.find((f) => /^controller-.*\.js$/.test(f));
  if (controllerChunk) {
    const source = await readFile(join(dist, 'assets', controllerChunk), 'utf8').catch(() => '');
    if (source.includes('ArrowLeft') && source.includes('keydown')) {
      pass('accessibility', 'Keyboard fallback', 'arrow-key controls present in the controller');
    } else {
      fail('accessibility', 'Keyboard fallback', 'no keyboard handler found in the controller bundle');
    }
    if (source.includes('vibrate')) pass('accessibility', 'Vibration support');
    else warn('accessibility', 'Vibration support', 'no vibration calls found');
  }
}

async function checkStages() {
  // Stage data is the one asset that cannot be lazily fixed at the venue: a
  // bad stage definition is a race that cannot start.
  const stagesFile = join(ROOT, 'packages/shared/src/stages.ts');
  const source = await readFile(stagesFile, 'utf8').catch(() => '');
  const ids = [...source.matchAll(/^\s{2}id:\s*'([a-z]+)'/gm)].map((m) => m[1]);

  if (ids.length >= 7) pass('assets', 'Stage definitions', `${ids.length} stages: ${ids.join(', ')}`);
  else fail('assets', 'Stage definitions', `only ${ids.length} stages found`);

  const distShared = join(ROOT, 'packages/shared/dist/index.js');
  if (!existsSync(distShared)) {
    warn('assets', 'Shared build', 'packages/shared/dist missing — run `npm run build`');
    return;
  }

  try {
    const shared = await import(distShared);
    let ok = true;
    for (const id of shared.STAGE_ORDER) {
      const a = shared.buildCourse(id, 12345);
      const b = shared.buildCourse(id, 12345);
      if (JSON.stringify(a) !== JSON.stringify(b)) {
        fail('fairness', `Course determinism (${id})`, 'same seed produced different courses');
        ok = false;
      }
      if (a.obstacles.length === 0) {
        fail('assets', `Stage playable (${id})`, 'course generated with no obstacles');
        ok = false;
      }
    }
    if (ok) {
      pass('fairness', 'Course determinism', 'every stage reproduces identically from a seed');
      pass('assets', 'Stage playability', 'every stage generates a usable course');
    }
  } catch (error) {
    warn('assets', 'Stage verification', `could not load shared build: ${error.message}`);
  }
}

async function checkMigrations() {
  const dir = join(ROOT, 'packages/server/migrations');
  const files = await readdir(dir).catch(() => []);
  const sql = files.filter((f) => f.endsWith('.sql'));
  if (sql.length > 0) pass('database', 'Migrations present', sql.join(', '));
  else fail('database', 'Migrations present', 'no .sql files in packages/server/migrations');

  const wrangler = await readFile(join(ROOT, 'packages/server/wrangler.toml'), 'utf8').catch(
    () => '',
  );
  if (wrangler.includes('REPLACE_WITH_YOUR_D1_DATABASE_ID')) {
    warn(
      'database',
      'D1 database id',
      'wrangler.toml still has the placeholder id — run `wrangler d1 create riders-db`',
    );
  } else if (wrangler.includes('database_id')) {
    pass('database', 'D1 database id', 'configured');
  }

  // A secret committed to wrangler.toml is the single worst mistake available
  // here, so it is checked explicitly rather than assumed.
  for (const secret of ['ROOM_SIGNING_SECRET', 'HOST_PASSWORD', 'ADMIN_PASSWORD']) {
    if (new RegExp(`^\\s*${secret}\\s*=`, 'm').test(wrangler)) {
      fail(
        'config',
        'No secrets in wrangler.toml',
        `${secret} is set in wrangler.toml — move it to \`wrangler secret put ${secret}\``,
      );
      return;
    }
  }
  pass('config', 'No secrets in wrangler.toml');
}

async function checkOfflineFallback() {
  const dist = join(ROOT, 'packages/client/dist');
  if (!existsSync(dist)) return;

  // An exhibition machine may run with no internet at all, so nothing in the
  // built output may reference an external host.
  const files = await readdir(join(dist, 'assets')).catch(() => []);
  const offenders = [];
  for (const file of files.filter((f) => f.endsWith('.js'))) {
    const source = await readFile(join(dist, 'assets', file), 'utf8').catch(() => '');
    const matches = source.match(/https?:\/\/(?!127\.0\.0\.1|localhost)[a-z0-9.-]+\.[a-z]{2,}/gi);
    if (!matches) continue;
    // Source-map comments and licence URLs are not runtime fetches.
    const real = matches.filter((m) => !/(threejs\.org|github\.com|opensource\.org|w3\.org|khronos\.org|example\.sa)/.test(m));
    if (real.length > 0) offenders.push(`${file}: ${[...new Set(real)].slice(0, 3).join(', ')}`);
  }

  if (offenders.length === 0) {
    pass('offline', 'No external hosts in the bundle', 'safe for an offline exhibition build');
  } else {
    warn('offline', 'External hosts referenced', offenders.slice(0, 3).join(' | '));
  }
}

// ─── Runner ──────────────────────────────────────────────────────────────────

console.log('');
console.log('  فرسان المملكة — Riders of the Kingdom');
console.log('  Event preflight');
console.log('  ' + '─'.repeat(60));
console.log(`  gateway     ${GATEWAY}`);
console.log(`  public url  ${PUBLIC_URL}`);
console.log('');

const gatewayUp = await checkGateway();
await checkPublicUrl();
await checkMigrations();
await checkBundles();
await checkStages();
await checkOfflineFallback();
await checkPublicRoutes();

let room = null;
if (gatewayUp) {
  room = await checkHostAuthAndRoom();
  await checkWebSocket(room);
} else {
  warn('host', 'Operator checks', 'gateway is down — skipped');
  warn('network', 'WebSocket checks', 'gateway is down — skipped');
}

printReport();

// ─── Output ──────────────────────────────────────────────────────────────────

function printReport() {
  const areas = [...new Set(results.map((r) => r.area))];
  const colours = {
    PASS: '\x1b[32m',
    WARN: '\x1b[33m',
    FAIL: '\x1b[31m',
  };
  const reset = '\x1b[0m';
  const useColour = process.stdout.isTTY && !process.env.NO_COLOR;
  const paint = (status) => (useColour ? `${colours[status]}${status}${reset}` : status);

  for (const area of areas) {
    console.log(`  ${area.toUpperCase()}`);
    for (const result of results.filter((r) => r.area === area)) {
      const detail = result.detail ? `  — ${result.detail}` : '';
      console.log(`    [${paint(result.status)}] ${result.name}${detail}`);
    }
    console.log('');
  }

  const counts = {
    PASS: results.filter((r) => r.status === 'PASS').length,
    WARN: results.filter((r) => r.status === 'WARN').length,
    FAIL: results.filter((r) => r.status === 'FAIL').length,
  };

  console.log('  ' + '─'.repeat(60));
  console.log(
    `  ${counts.PASS} passed   ${counts.WARN} warnings   ${counts.FAIL} failures`,
  );

  if (counts.FAIL > 0) {
    console.log('');
    console.log('  \x1b[31mDO NOT OPEN THE DOORS.\x1b[0m Fix the failures above and run again.');
    console.log('');
    process.exit(1);
  }

  if (counts.WARN > 0 && STRICT) {
    console.log('');
    console.log('  Warnings present and --strict was passed.');
    console.log('');
    process.exit(1);
  }

  console.log('');
  console.log(
    counts.WARN > 0
      ? '  Ready, with warnings. Read them — most are QR or URL problems that only'
      : '  Ready.',
  );
  if (counts.WARN > 0) console.log('  show up once visitors start scanning.');
  console.log('');
  process.exit(0);
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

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

async function fetchStatus(url) {
  try {
    const response = await fetchWithTimeout(url);
    return { ok: response.ok, status: response.status };
  } catch (error) {
    return { ok: false, status: 0, error: error.message };
  }
}

async function fetchJson(url, options = {}) {
  try {
    const response = await fetchWithTimeout(url, options);
    const data = await response.json().catch(() => null);
    if (!response.ok) {
      return { ok: false, status: response.status, error: data?.error ?? `HTTP ${response.status}`, data };
    }
    return { ok: true, status: response.status, data };
  } catch (error) {
    return { ok: false, status: 0, error: error.message };
  }
}

function fetchWithTimeout(url, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  return fetch(url, { ...options, signal: controller.signal }).finally(() => clearTimeout(timer));
}

/**
 * Open a real WebSocket, complete a handshake, and confirm that a bad
 * protocol version is refused. Node 22 has a global WebSocket; if it is
 * missing the check degrades to a warning rather than failing the event.
 */
async function tryWebSocket(url, room) {
  if (typeof WebSocket === 'undefined') {
    return { connected: false, error: 'no WebSocket in this Node runtime' };
  }

  const outcome = { connected: false, welcomed: false, rejectedBadProtocol: false };

  await new Promise((resolvePromise) => {
    let socket;
    const done = (error) => {
      if (error) outcome.error = error;
      try {
        socket?.close();
      } catch {
        /* already closed */
      }
      clearTimeout(timer);
      resolvePromise();
    };

    const timer = setTimeout(() => done('timed out'), TIMEOUT_MS);

    try {
      socket = new WebSocket(url);
    } catch (error) {
      done(error.message);
      return;
    }

    socket.addEventListener('open', () => {
      outcome.connected = true;
      // Join as a display: it needs no token and occupies no racing seat.
      socket.send(
        JSON.stringify({ t: 'hello', protocolVersion: 3, role: 'display', code: room.code }),
      );
    });

    socket.addEventListener('message', (event) => {
      let message;
      try {
        message = JSON.parse(event.data);
      } catch {
        return;
      }
      if (message.t === 'welcome') {
        outcome.welcomed = true;
        outcome.obstacles = message.course?.obstacles?.length ?? 0;
        done();
      } else if (message.t === 'error') {
        done(`server refused the handshake: ${message.code}`);
      }
    });

    socket.addEventListener('error', () => done('socket error'));
    socket.addEventListener('close', () => done(outcome.welcomed ? undefined : 'closed before welcome'));
  });

  if (!outcome.connected) return outcome;

  // Second connection: a deliberately wrong protocol version must be refused.
  await new Promise((resolvePromise) => {
    let socket;
    const timer = setTimeout(() => {
      try {
        socket?.close();
      } catch {
        /* ignore */
      }
      resolvePromise();
    }, TIMEOUT_MS);

    try {
      socket = new WebSocket(url);
    } catch {
      clearTimeout(timer);
      resolvePromise();
      return;
    }

    socket.addEventListener('open', () => {
      socket.send(
        JSON.stringify({ t: 'hello', protocolVersion: 999, role: 'display', code: room.code }),
      );
    });

    socket.addEventListener('message', (event) => {
      try {
        const message = JSON.parse(event.data);
        if (message.t === 'error' && message.code === 'bad_protocol') {
          outcome.rejectedBadProtocol = true;
        }
      } catch {
        /* ignore */
      }
      clearTimeout(timer);
      try {
        socket.close();
      } catch {
        /* ignore */
      }
      resolvePromise();
    });

    socket.addEventListener('close', () => {
      clearTimeout(timer);
      resolvePromise();
    });
    socket.addEventListener('error', () => {
      clearTimeout(timer);
      resolvePromise();
    });
  });

  return outcome;
}
