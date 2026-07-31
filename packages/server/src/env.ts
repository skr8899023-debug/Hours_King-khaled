/** Worker bindings and configuration. */

export interface Env {
  RACE_ROOM: DurableObjectNamespace;
  DB: D1Database;

  // Public, non-secret configuration from wrangler.toml [vars].
  ALLOWED_ORIGINS: string;
  EVENT_NAME: string;
  PUBLIC_URL: string;

  // Secrets — set with `wrangler secret put`, never in wrangler.toml.
  ROOM_SIGNING_SECRET?: string;
  HOST_PASSWORD?: string;
  ADMIN_PASSWORD?: string;
}

/**
 * The signing secret is the root of trust for host sessions, join tokens and
 * reconnect tokens. Refusing to start without one is deliberate: a fallback
 * default would silently make every token forgeable in production.
 */
export function requireSigningSecret(env: Env): string {
  const secret = env.ROOM_SIGNING_SECRET;
  if (!secret || secret.length < 16) {
    throw new Error(
      'ROOM_SIGNING_SECRET is missing or too short. Set it with: wrangler secret put ROOM_SIGNING_SECRET',
    );
  }
  return secret;
}

export function allowedOrigins(env: Env): string[] {
  return (env.ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((o) => o.trim().replace(/\/$/, ''))
    .filter(Boolean);
}

/**
 * Origin check for WebSocket upgrades and operator APIs.
 *
 * A missing Origin header is allowed only for non-browser clients (the
 * preflight tool, curl-based health checks); browsers always send one, so a
 * cross-site page cannot use this hole.
 */
export function isOriginAllowed(env: Env, request: Request): boolean {
  const origin = request.headers.get('Origin');
  if (!origin) return true;
  const list = allowedOrigins(env);
  if (list.length === 0) return true;
  return list.includes(origin.replace(/\/$/, ''));
}

export function corsHeaders(env: Env, request: Request): Record<string, string> {
  const origin = request.headers.get('Origin') ?? '';
  const list = allowedOrigins(env);
  const allow = list.includes(origin.replace(/\/$/, '')) ? origin : list[0] ?? '';
  return {
    'Access-Control-Allow-Origin': allow,
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type,Authorization',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}
