import { describe, expect, it } from 'vitest';

import {
  INPUT_BURST_ALLOWANCE,
  INPUT_MAX_LAG_TICKS,
  INPUT_MAX_LEAD_TICKS,
} from '@riders/shared';
import { HttpRateLimiter, InputGate, TokenBucket } from '../src/ratelimit.js';

describe('token bucket', () => {
  it('allows a burst then throttles to the sustained rate', () => {
    const bucket = new TokenBucket(10, 20);
    const now = 1_000_000;
    let allowed = 0;
    for (let i = 0; i < 40; i++) if (bucket.take(now)) allowed++;
    expect(allowed).toBe(20);

    // A second later, ten more tokens have refilled.
    let refilled = 0;
    for (let i = 0; i < 40; i++) if (bucket.take(now + 1000)) refilled++;
    expect(refilled).toBe(10);
  });
});

describe('input gate', () => {
  const serverTick = 1000;

  it('accepts a normal input and schedules it ahead of the server', () => {
    const gate = new InputGate();
    const result = gate.admit(1, serverTick, serverTick);
    expect(result.accepted).toBe(true);
    // Never applied to a tick the server has already simulated.
    expect(result.scheduledTick).toBeGreaterThan(serverTick);
  });

  it('drops a replayed sequence number', () => {
    const gate = new InputGate();
    expect(gate.admit(7, serverTick, serverTick).accepted).toBe(true);
    const replay = gate.admit(7, serverTick, serverTick);
    expect(replay.accepted).toBe(false);
    expect(replay.reason).toBe('duplicate');
    expect(gate.droppedInputs).toBe(1);
  });

  it('drops a wildly regressive sequence number', () => {
    const gate = new InputGate();
    gate.admit(5000, serverTick, serverTick);
    const old = gate.admit(1, serverTick, serverTick);
    expect(old.accepted).toBe(false);
    expect(old.reason).toBe('regressive');
  });

  it('drops an input timestamped before the lag window', () => {
    const gate = new InputGate();
    const stale = gate.admit(1, serverTick - INPUT_MAX_LAG_TICKS - 5, serverTick);
    expect(stale.accepted).toBe(false);
    expect(stale.reason).toBe('stale');
  });

  it('accepts an input inside the lag window', () => {
    const gate = new InputGate();
    const late = gate.admit(1, serverTick - INPUT_MAX_LAG_TICKS + 2, serverTick);
    expect(late.accepted).toBe(true);
  });

  it('clamps a client claiming to be far in the future', () => {
    const gate = new InputGate();
    // A client cannot buy itself an advantage by lying about its tick.
    const result = gate.admit(1, serverTick + 10_000, serverTick);
    expect(result.accepted).toBe(true);
    expect(result.scheduledTick).toBeLessThanOrEqual(serverTick + INPUT_MAX_LEAD_TICKS);
  });

  it('rate limits a flood', () => {
    const gate = new InputGate();
    const now = 2_000_000;
    let accepted = 0;
    let limited = 0;
    for (let seq = 0; seq < 200; seq++) {
      const result = gate.admit(seq, serverTick, serverTick, now);
      if (result.accepted) accepted++;
      else if (result.reason === 'rate_limited') limited++;
    }
    expect(accepted).toBeLessThanOrEqual(INPUT_BURST_ALLOWANCE);
    expect(limited).toBeGreaterThan(0);
    expect(gate.rateLimitedCount).toBe(limited);
  });

  it('bounds the memory it uses for replay protection', () => {
    const gate = new InputGate();
    // Feed far more sequence numbers than the dedupe window holds, spread
    // over enough simulated time that the rate limiter lets them through —
    // otherwise the flood is thrown away before it ever reaches the window.
    let now = 3_000_000;
    for (let seq = 0; seq < 5000; seq++) {
      now += 60;
      gate.admit(seq, serverTick, serverTick, now);
    }
    // The oldest entries have been evicted, so they no longer register as
    // duplicates — but they are still refused, now as regressive.
    const result = gate.admit(0, serverTick, serverTick, now);
    expect(result.accepted).toBe(false);
    expect(result.reason).toBe('regressive');
  });

  it('does not grow its replay memory under a flood it is rejecting', () => {
    const gate = new InputGate();
    const now = 4_000_000;
    for (let seq = 0; seq < 10_000; seq++) gate.admit(seq, serverTick, serverTick, now);
    // Rate-limited inputs are dropped before they are remembered, so an
    // attacker cannot use a flood to exhaust the room's memory.
    expect(gate.rateLimitedCount).toBeGreaterThan(9000);
  });

  it('starts a fresh sequence space on reconnect', () => {
    const gate = new InputGate();
    gate.admit(50, serverTick, serverTick);
    gate.reset();
    expect(gate.admit(50, serverTick, serverTick).accepted).toBe(true);
  });
});

describe('http rate limiter', () => {
  it('limits per key independently', () => {
    const limiter = new HttpRateLimiter(1, 2);
    expect(limiter.allow('a')).toBe(true);
    expect(limiter.allow('a')).toBe(true);
    expect(limiter.allow('a')).toBe(false);
    // A different caller is unaffected.
    expect(limiter.allow('b')).toBe(true);
  });
});
