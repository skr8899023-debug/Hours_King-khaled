/**
 * Token minting and verification.
 *
 * Every token is an HMAC-SHA256 signed payload. Nothing sensitive is ever put
 * inside one — a join token names a room and a seat, not a secret — and none
 * of them is ever printed into a QR code, a log line or the page HTML beyond
 * the single-use join token they are designed for.
 */

const encoder = new TextEncoder();

export type TokenKind = 'join' | 'reconnect' | 'host' | 'admin';

export interface TokenPayload {
  k: TokenKind;
  /** Room this token is scoped to. Host/admin tokens use '*' for any room. */
  room: string;
  /** Player identity, for reconnect tokens. */
  pid?: string;
  seat?: number;
  /** Expiry, epoch ms. */
  exp: number;
  /** Random nonce — lets a room burn a join token after a single use. */
  n: string;
}

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlDecode(value: string): Uint8Array<ArrayBuffer> {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(padded + '='.repeat((4 - (padded.length % 4)) % 4));
  // Backed by a plain ArrayBuffer so it satisfies BufferSource for WebCrypto.
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** UTF-8 encode into an ArrayBuffer-backed view, for the same reason. */
function utf8(value: string): Uint8Array<ArrayBuffer> {
  const encoded = encoder.encode(value);
  const bytes = new Uint8Array(new ArrayBuffer(encoded.length));
  bytes.set(encoded);
  return bytes;
}

async function importKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    utf8(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify'],
  );
}

export async function signToken(secret: string, payload: TokenPayload): Promise<string> {
  const key = await importKey(secret);
  const body = base64UrlEncode(utf8(JSON.stringify(payload)));
  const signature = await crypto.subtle.sign('HMAC', key, utf8(body));
  return `${body}.${base64UrlEncode(new Uint8Array(signature))}`;
}

/**
 * Verify and decode. Returns null for anything that is not a well-formed,
 * correctly signed, unexpired token — the caller never has to distinguish
 * between the failure modes, and not distinguishing them avoids handing an
 * attacker an oracle.
 */
export async function verifyToken(secret: string, token: string): Promise<TokenPayload | null> {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [body, signature] = parts;

  try {
    const key = await importKey(secret);
    const valid = await crypto.subtle.verify(
      'HMAC',
      key,
      base64UrlDecode(signature),
      utf8(body),
    );
    if (!valid) return null;

    const payload = JSON.parse(new TextDecoder().decode(base64UrlDecode(body))) as TokenPayload;
    if (typeof payload !== 'object' || payload === null) return null;
    if (typeof payload.exp !== 'number' || payload.exp < Date.now()) return null;
    if (typeof payload.room !== 'string' || typeof payload.k !== 'string') return null;
    return payload;
  } catch {
    return null;
  }
}

export function randomNonce(): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return base64UrlEncode(bytes);
}

/**
 * Constant-time string comparison for operator passwords, so a timing
 * difference cannot be used to guess one character at a time.
 */
export function timingSafeEqual(a: string, b: string): boolean {
  const aBytes = encoder.encode(a);
  const bBytes = encoder.encode(b);
  // Compare a fixed number of bytes regardless of length, then fold the
  // length difference in, so neither length nor content leaks via timing.
  const length = Math.max(aBytes.length, bBytes.length);
  let diff = aBytes.length ^ bBytes.length;
  for (let i = 0; i < length; i++) {
    diff |= (aBytes[i] ?? 0) ^ (bBytes[i] ?? 0);
  }
  return diff === 0;
}

export async function mintHostSession(
  secret: string,
  roomId: string,
  ttlMs: number,
  admin = false,
): Promise<string> {
  return signToken(secret, {
    k: admin ? 'admin' : 'host',
    room: roomId,
    exp: Date.now() + ttlMs,
    n: randomNonce(),
  });
}

export async function mintJoinToken(
  secret: string,
  roomId: string,
  ttlMs: number,
): Promise<{ token: string; nonce: string }> {
  const nonce = randomNonce();
  const token = await signToken(secret, {
    k: 'join',
    room: roomId,
    exp: Date.now() + ttlMs,
    n: nonce,
  });
  return { token, nonce };
}

export async function mintReconnectToken(
  secret: string,
  roomId: string,
  playerId: string,
  seat: number,
  ttlMs: number,
): Promise<string> {
  return signToken(secret, {
    k: 'reconnect',
    room: roomId,
    pid: playerId,
    seat,
    exp: Date.now() + ttlMs,
    n: randomNonce(),
  });
}
