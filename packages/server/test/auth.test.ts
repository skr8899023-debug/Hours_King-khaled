import { describe, expect, it } from 'vitest';

import {
  mintJoinToken,
  mintReconnectToken,
  signToken,
  timingSafeEqual,
  verifyToken,
} from '../src/auth.js';

const SECRET = 'test-secret-that-is-long-enough-32-bytes';

describe('signed tokens', () => {
  it('round-trips a valid token', async () => {
    const token = await signToken(SECRET, {
      k: 'join',
      room: 'room:K7M2Q',
      exp: Date.now() + 60_000,
      n: 'nonce1',
    });
    const payload = await verifyToken(SECRET, token);
    expect(payload).not.toBeNull();
    expect(payload?.room).toBe('room:K7M2Q');
    expect(payload?.k).toBe('join');
  });

  it('rejects a token signed with a different secret', async () => {
    const token = await signToken(SECRET, {
      k: 'host',
      room: '*',
      exp: Date.now() + 60_000,
      n: 'n',
    });
    expect(await verifyToken('a-completely-different-secret-value', token)).toBeNull();
  });

  it('rejects a tampered payload', async () => {
    const token = await signToken(SECRET, {
      k: 'join',
      room: 'room:AAAAA',
      exp: Date.now() + 60_000,
      n: 'n',
    });
    const [body, signature] = token.split('.');
    // Swap in a payload claiming a different room, keeping the signature.
    const forgedBody = btoa(
      JSON.stringify({ k: 'host', room: '*', exp: Date.now() + 60_000, n: 'n' }),
    )
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
    expect(await verifyToken(SECRET, `${forgedBody}.${signature}`)).toBeNull();
    expect(body).not.toBe(forgedBody);
  });

  it('rejects an expired token', async () => {
    const token = await signToken(SECRET, {
      k: 'join',
      room: 'room:K7M2Q',
      exp: Date.now() - 1,
      n: 'n',
    });
    expect(await verifyToken(SECRET, token)).toBeNull();
  });

  it('rejects malformed input without throwing', async () => {
    for (const bad of ['', 'nope', 'a.b.c', '....', 'ë.ë', '!!!.???']) {
      expect(await verifyToken(SECRET, bad)).toBeNull();
    }
  });

  it('gives each join token a distinct nonce so it can be spent once', async () => {
    const a = await mintJoinToken(SECRET, 'room:K7M2Q', 60_000);
    const b = await mintJoinToken(SECRET, 'room:K7M2Q', 60_000);
    expect(a.nonce).not.toBe(b.nonce);
    expect(a.token).not.toBe(b.token);
  });

  it('scopes a reconnect token to one player and one room', async () => {
    const token = await mintReconnectToken(SECRET, 'room:K7M2Q', 'p_abc', 3, 60_000);
    const payload = await verifyToken(SECRET, token);
    expect(payload?.k).toBe('reconnect');
    expect(payload?.pid).toBe('p_abc');
    expect(payload?.seat).toBe(3);
    expect(payload?.room).toBe('room:K7M2Q');
  });

  it('never puts a secret inside a token', async () => {
    const token = await mintJoinToken(SECRET, 'room:K7M2Q', 60_000);
    expect(token.token).not.toContain(SECRET);
    const decoded = atob(token.token.split('.')[0].replace(/-/g, '+').replace(/_/g, '/'));
    expect(decoded).not.toContain(SECRET);
  });
});

describe('password comparison', () => {
  it('matches identical strings and rejects everything else', () => {
    expect(timingSafeEqual('correct-horse', 'correct-horse')).toBe(true);
    expect(timingSafeEqual('correct-horse', 'correct-hors')).toBe(false);
    expect(timingSafeEqual('correct-horse', 'Correct-horse')).toBe(false);
    expect(timingSafeEqual('', '')).toBe(true);
    expect(timingSafeEqual('a', '')).toBe(false);
  });

  it('handles multi-byte characters', () => {
    expect(timingSafeEqual('كلمة السر', 'كلمة السر')).toBe(true);
    expect(timingSafeEqual('كلمة السر', 'كلمة الس')).toBe(false);
  });
});
