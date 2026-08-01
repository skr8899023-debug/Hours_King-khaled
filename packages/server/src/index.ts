/**
 * Gateway Worker.
 *
 * Routes only. Every decision that matters to a race is made inside the
 * RaceRoom Durable Object; this layer authenticates operators, validates
 * shapes, enforces origins and rate limits, and reads the leaderboard.
 */

import {
  HOST_SESSION_TTL_MS,
  JOIN_TOKEN_TTL_MS,
  MAX_RACERS,
  PROTOCOL_VERSION,
  SIM_VERSION,
  STAGES,
  STAGE_ORDER,
  isGameMode,
  isStageId,
} from '@riders/shared';

import { mintHostSession, timingSafeEqual, verifyToken } from './auth.js';
import {
  healthCheck,
  queryLeaderboard,
  queryRecentRaces,
  queryTournamentStandings,
  resetLeaderboard,
  type LeaderboardKind,
} from './db.js';
import { corsHeaders, isOriginAllowed, requireSigningSecret, type Env } from './env.js';
import { generateRoomCode, isValidRoomCode, roomIdFromCode } from './ids.js';
import { HttpRateLimiter } from './ratelimit.js';

export { RaceRoom } from './raceRoom.js';

/** Room creation and login are cheap to abuse, so they are limited per IP. */
const createLimiter = new HttpRateLimiter(0.5, 10);
const loginLimiter = new HttpRateLimiter(0.2, 5);
const readLimiter = new HttpRateLimiter(10, 60);

const LEADERBOARD_KINDS: ReadonlySet<string> = new Set<LeaderboardKind>([
  'daily',
  'event',
  'stage',
  'fastest',
  'accuracy',
  'combo',
  'champions',
]);

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(env, request) });
    }

    try {
      return await route(request, env, url, path);
    } catch (error) {
      console.error('Unhandled gateway error', error);
      return json(env, request, { error: 'internal' }, 500);
    }
  },
} satisfies ExportedHandler<Env>;

async function route(request: Request, env: Env, url: URL, path: string): Promise<Response> {
  const ip = request.headers.get('CF-Connecting-IP') ?? 'local';

  // ── Health ────────────────────────────────────────────────────────────────
  if (path === '/healthz') {
    return json(env, request, { ok: true, service: 'riders-gateway', time: Date.now() });
  }

  if (path === '/readyz') {
    // Readiness means "this instance can actually run an event": secrets are
    // present and the database answers. Liveness alone is not enough to open
    // the doors on, so the two are deliberately separate endpoints.
    const checks: Record<string, boolean> = {
      signingSecret: Boolean(env.ROOM_SIGNING_SECRET && env.ROOM_SIGNING_SECRET.length >= 16),
      hostPassword: Boolean(env.HOST_PASSWORD),
      database: await healthCheck(env.DB),
      durableObjects: Boolean(env.RACE_ROOM),
    };
    const ready = Object.values(checks).every(Boolean);
    return json(
      env,
      request,
      { ready, checks, protocolVersion: PROTOCOL_VERSION, simVersion: SIM_VERSION },
      ready ? 200 : 503,
    );
  }

  // ── Public client configuration ───────────────────────────────────────────
  if (path === '/api/config') {
    return json(env, request, {
      eventName: env.EVENT_NAME ?? 'Riders of the Kingdom',
      publicUrl: env.PUBLIC_URL ?? '',
      protocolVersion: PROTOCOL_VERSION,
      simVersion: SIM_VERSION,
      maxRacers: MAX_RACERS,
      stages: STAGE_ORDER.map((id) => ({
        id,
        name: STAGES[id].name,
        region: STAGES[id].region,
        tagline: STAGES[id].tagline,
        difficulty: STAGES[id].difficulty,
        mechanic: STAGES[id].mechanic,
        length: STAGES[id].length,
      })),
    });
  }

  // ── WebSocket upgrade ─────────────────────────────────────────────────────
  if (path === '/ws') {
    if (!isOriginAllowed(env, request)) {
      return new Response('Origin not allowed', { status: 403 });
    }
    const code = (url.searchParams.get('code') ?? '').toUpperCase();
    if (!isValidRoomCode(code)) return new Response('Invalid room code', { status: 400 });

    const room = roomStub(env, code);
    return room.fetch(new Request(`https://room/ws?${url.searchParams.toString()}`, request));
  }

  // ── Operator login ────────────────────────────────────────────────────────
  if (path === '/api/host/login' && request.method === 'POST') {
    if (!loginLimiter.allow(ip)) return json(env, request, { error: 'rate_limited' }, 429);
    if (!isOriginAllowed(env, request)) return json(env, request, { error: 'forbidden' }, 403);

    const body = (await request.json().catch(() => null)) as { password?: string } | null;
    const password = body?.password ?? '';
    const wantsAdmin = url.searchParams.get('admin') === '1';

    const expected = wantsAdmin ? env.ADMIN_PASSWORD : env.HOST_PASSWORD;
    if (!expected) return json(env, request, { error: 'not_configured' }, 503);
    if (!password || !timingSafeEqual(password, expected)) {
      // One message for every failure mode: a distinct "no such operator"
      // would tell an attacker which half of the guess was right.
      return json(env, request, { error: 'invalid_credentials' }, 401);
    }

    const secret = requireSigningSecret(env);
    const token = await mintHostSession(secret, '*', HOST_SESSION_TTL_MS, wantsAdmin);
    return json(env, request, { token, expiresAt: Date.now() + HOST_SESSION_TTL_MS });
  }

  // ── Room creation ─────────────────────────────────────────────────────────
  if (path === '/api/rooms' && request.method === 'POST') {
    if (!createLimiter.allow(ip)) return json(env, request, { error: 'rate_limited' }, 429);
    const auth = await requireOperator(env, request);
    if (!auth.ok) return auth.response;

    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const code = generateRoomCode();
    const stageId = isStageId(body.stageId) ? body.stageId : 'taif';
    const mode = isGameMode(body.mode) ? body.mode : 'live_race';
    const seatCount =
      typeof body.seatCount === 'number'
        ? Math.min(Math.max(Math.round(body.seatCount), 1), MAX_RACERS)
        : MAX_RACERS;

    const room = roomStub(env, code);
    await room.fetch(
      new Request('https://room/configure', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code,
          stageId,
          mode,
          seatCount,
          isPrivate: body.isPrivate === true,
          joinsOpen: true,
        }),
      }),
    );

    const tokenResponse = await room.fetch(
      new Request(`https://room/join-token?publicUrl=${encodeURIComponent(env.PUBLIC_URL ?? '')}`),
    );
    const joinToken = (await tokenResponse.json()) as { token: string; joinUrl: string };

    return json(env, request, {
      code,
      roomId: roomIdFromCode(code),
      stageId,
      mode,
      seatCount,
      joinUrl: joinToken.joinUrl,
      joinToken: joinToken.token,
      joinTokenExpiresAt: Date.now() + JOIN_TOKEN_TTL_MS,
    });
  }

  // ── Room-scoped routes ────────────────────────────────────────────────────
  const roomMatch = path.match(/^\/api\/rooms\/([A-Za-z0-9]{1,8})(\/[a-z-]+)?$/);
  if (roomMatch) {
    const code = roomMatch[1].toUpperCase();
    const action = roomMatch[2] ?? '';
    if (!isValidRoomCode(code)) return json(env, request, { error: 'invalid_code' }, 400);

    const room = roomStub(env, code);

    // Public: enough to render a join screen, nothing an operator owns.
    if (action === '' && request.method === 'GET') {
      if (!readLimiter.allow(ip)) return json(env, request, { error: 'rate_limited' }, 429);
      const response = await room.fetch(new Request('https://room/info'));
      const info = (await response.json()) as Record<string, unknown>;
      return json(env, request, {
        code: info.code,
        stageId: info.stageId,
        mode: info.mode,
        phase: info.phase,
        seatCount: info.seatCount,
        joinsOpen: info.joinsOpen,
        freeSeats: Array.isArray(info.seats)
          ? (info.seats as { playerId: string | null }[]).filter((s) => !s.playerId).length
          : 0,
        spectatorCount: info.spectatorCount,
      });
    }

    // Public: mint a single-use join token for an open, public room. This is
    // what makes a *typed* room code a complete join path — the QR carries a
    // token, but a code read aloud across a hall must be enough on its own,
    // and a display left running needs fresh tokens after the 10-minute TTL.
    // Private and locked rooms refuse; the token stays single-use and
    // short-lived either way, so this hands out nothing a QR scan would not.
    if (action === '/public-token' && request.method === 'GET') {
      if (!readLimiter.allow(ip)) return json(env, request, { error: 'rate_limited' }, 429);
      if (!isOriginAllowed(env, request)) return json(env, request, { error: 'forbidden' }, 403);

      const infoResponse = await room.fetch(new Request('https://room/info'));
      const info = (await infoResponse.json()) as { joinsOpen?: boolean; isPrivate?: boolean };
      if (!info.joinsOpen || info.isPrivate) {
        return json(env, request, { error: 'joins_locked' }, 403);
      }

      const tokenResponse = await room.fetch(
        new Request(`https://room/join-token?publicUrl=${encodeURIComponent(env.PUBLIC_URL ?? '')}`),
      );
      return json(env, request, await tokenResponse.json());
    }

    // Everything below is operator-only.
    const auth = await requireOperator(env, request);
    if (!auth.ok) return auth.response;

    if (action === '/join-token') {
      const response = await room.fetch(
        new Request(`https://room/join-token?publicUrl=${encodeURIComponent(env.PUBLIC_URL ?? '')}`),
      );
      return json(env, request, await response.json());
    }

    if (action === '/configure' && request.method === 'POST') {
      const response = await room.fetch(
        new Request('https://room/configure', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: await request.text(),
        }),
      );
      return json(env, request, await response.json());
    }

    if (action === '/diagnostics') {
      const response = await room.fetch(new Request('https://room/diagnostics'));
      return json(env, request, await response.json());
    }

    if (action === '/info') {
      const response = await room.fetch(new Request('https://room/info'));
      return json(env, request, await response.json());
    }

    return json(env, request, { error: 'not_found' }, 404);
  }

  // ── Leaderboards ──────────────────────────────────────────────────────────
  if (path === '/api/leaderboard') {
    if (!readLimiter.allow(ip)) return json(env, request, { error: 'rate_limited' }, 429);
    const kind = url.searchParams.get('kind') ?? 'event';
    if (!LEADERBOARD_KINDS.has(kind)) return json(env, request, { error: 'bad_kind' }, 400);

    const stageId = url.searchParams.get('stage') ?? undefined;
    if (stageId && !isStageId(stageId)) return json(env, request, { error: 'bad_stage' }, 400);

    const limit = Number(url.searchParams.get('limit') ?? 20);
    const entries = await queryLeaderboard(env.DB, kind as LeaderboardKind, {
      stageId,
      limit: Number.isFinite(limit) ? limit : 20,
    });
    return json(env, request, { kind, stageId: stageId ?? null, entries });
  }

  const tournamentMatch = path.match(/^\/api\/tournaments\/([A-Za-z0-9_]{1,64})$/);
  if (tournamentMatch) {
    if (!readLimiter.allow(ip)) return json(env, request, { error: 'rate_limited' }, 429);
    const record = await queryTournamentStandings(env.DB, tournamentMatch[1]);
    if (!record) return json(env, request, { error: 'not_found' }, 404);
    return json(env, request, record);
  }

  // ── Admin ─────────────────────────────────────────────────────────────────
  if (path === '/api/admin/races') {
    const auth = await requireOperator(env, request, { adminOnly: true });
    if (!auth.ok) return auth.response;
    const races = await queryRecentRaces(env.DB, Number(url.searchParams.get('limit') ?? 25));
    return json(env, request, { races });
  }

  if (path === '/api/admin/reset-leaderboard' && request.method === 'POST') {
    const auth = await requireOperator(env, request, { adminOnly: true });
    if (!auth.ok) return auth.response;

    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    // Destructive and irreversible, so the caller has to say so explicitly.
    if (body.confirm !== 'RESET') {
      return json(env, request, { error: 'confirmation_required', expected: 'RESET' }, 400);
    }
    const scope = body.scope === 'today' ? 'today' : 'all';
    const deleted = await resetLeaderboard(env.DB, 'admin', scope);
    return json(env, request, { ok: true, scope, deleted });
  }

  return json(env, request, { error: 'not_found' }, 404);
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function roomStub(env: Env, code: string): DurableObjectStub {
  // The room code *is* the object name, so every client that knows the code
  // reaches the same instance without a lookup table.
  const id = env.RACE_ROOM.idFromName(roomIdFromCode(code));
  return env.RACE_ROOM.get(id);
}

type OperatorAuth =
  | { ok: true; admin: boolean }
  | { ok: false; response: Response };

async function requireOperator(
  env: Env,
  request: Request,
  opts: { adminOnly?: boolean } = {},
): Promise<OperatorAuth> {
  if (!isOriginAllowed(env, request)) {
    return { ok: false, response: new Response('Origin not allowed', { status: 403 }) };
  }

  const header = request.headers.get('Authorization') ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  if (!token) {
    return { ok: false, response: json(env, request, { error: 'not_authorised' }, 401) };
  }

  const secret = requireSigningSecret(env);
  const payload = await verifyToken(secret, token);
  if (!payload || (payload.k !== 'host' && payload.k !== 'admin')) {
    return { ok: false, response: json(env, request, { error: 'not_authorised' }, 401) };
  }
  if (opts.adminOnly && payload.k !== 'admin') {
    return { ok: false, response: json(env, request, { error: 'admin_required' }, 403) };
  }

  return { ok: true, admin: payload.k === 'admin' };
}

function json(env: Env, request: Request, body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...corsHeaders(env, request),
    },
  });
}
