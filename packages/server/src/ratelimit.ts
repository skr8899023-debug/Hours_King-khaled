/**
 * Per-connection input rate limiting and replay protection.
 *
 * These run before an intent is allowed anywhere near the simulation. They
 * are cheap on purpose: eight of them run every tick during a live race.
 */

import {
  INPUT_BURST_ALLOWANCE,
  INPUT_DEDUPE_WINDOW,
  INPUT_MAX_LAG_TICKS,
  INPUT_MAX_LEAD_TICKS,
  INPUT_RATE_LIMIT_PER_SEC,
} from '@riders/shared';

/** Classic token bucket: sustained rate with a burst allowance. */
export class TokenBucket {
  private tokens: number;
  /** Unset until the first `take`, so the bucket adopts the caller's clock. */
  private lastRefill = -1;

  constructor(
    private readonly ratePerSec = INPUT_RATE_LIMIT_PER_SEC,
    private readonly capacity = INPUT_BURST_ALLOWANCE,
  ) {
    this.tokens = capacity;
  }

  /** Consume one token. False means the caller is over budget. */
  take(now = Date.now()): boolean {
    if (this.lastRefill < 0) this.lastRefill = now;
    const elapsed = (now - this.lastRefill) / 1000;
    if (elapsed > 0) {
      this.tokens = Math.min(this.capacity, this.tokens + elapsed * this.ratePerSec);
      this.lastRefill = now;
    }
    if (this.tokens < 1) return false;
    this.tokens -= 1;
    return true;
  }
}

export interface InputGateResult {
  accepted: boolean;
  reason?: 'duplicate' | 'stale' | 'rate_limited' | 'regressive';
  /** Tick the intent should actually be applied at. */
  scheduledTick: number;
}

/**
 * Guards one player's input stream.
 *
 * Rejects, in order: replays (a sequence number already seen), regressive
 * sequence numbers, intents timestamped outside the accepted window, and
 * anything over the rate budget. Surviving intents are scheduled at a tick
 * the server chooses — a client's own tick number is a hint, never a command.
 */
export class InputGate {
  private readonly bucket = new TokenBucket();
  private readonly seen = new Set<number>();
  private seenOrder: number[] = [];
  private highestSeq = -1;

  droppedInputs = 0;
  rateLimitedCount = 0;
  lastInputAt = 0;

  admit(seq: number, clientTick: number, serverTick: number, now = Date.now()): InputGateResult {
    // Replay protection: a sequence number is only ever consumed once.
    if (this.seen.has(seq)) {
      this.droppedInputs++;
      return { accepted: false, reason: 'duplicate', scheduledTick: serverTick };
    }

    // A sequence number far below the high-water mark is a replayed or
    // reordered batch from an old connection, not a live input.
    if (seq < this.highestSeq - INPUT_DEDUPE_WINDOW) {
      this.droppedInputs++;
      return { accepted: false, reason: 'regressive', scheduledTick: serverTick };
    }

    if (!this.bucket.take(now)) {
      this.rateLimitedCount++;
      this.droppedInputs++;
      return { accepted: false, reason: 'rate_limited', scheduledTick: serverTick };
    }

    // Anything older than the lag window has missed its moment. Applying it
    // now would rewrite a past the other racers have already seen.
    if (clientTick < serverTick - INPUT_MAX_LAG_TICKS) {
      this.droppedInputs++;
      this.remember(seq);
      return { accepted: false, reason: 'stale', scheduledTick: serverTick };
    }

    this.remember(seq);
    this.lastInputAt = now;

    // A client running ahead is clamped, never trusted: the intent lands on
    // the next tick the server has not yet simulated.
    const earliest = serverTick + 1;
    const latest = serverTick + INPUT_MAX_LEAD_TICKS;
    const scheduledTick = Math.min(Math.max(clientTick, earliest), latest);

    return { accepted: true, scheduledTick };
  }

  private remember(seq: number): void {
    this.seen.add(seq);
    this.seenOrder.push(seq);
    if (seq > this.highestSeq) this.highestSeq = seq;
    // Bounded memory: the window is far wider than any legitimate reorder.
    if (this.seenOrder.length > INPUT_DEDUPE_WINDOW) {
      const evicted = this.seenOrder.shift();
      if (evicted !== undefined) this.seen.delete(evicted);
    }
  }

  /** Called on reconnect: a new connection starts a fresh sequence space. */
  reset(): void {
    this.seen.clear();
    this.seenOrder = [];
    this.highestSeq = -1;
  }
}

/** Coarse per-IP limiter for the HTTP surface (room creation, host login). */
export class HttpRateLimiter {
  private readonly buckets = new Map<string, TokenBucket>();

  constructor(
    private readonly ratePerSec: number,
    private readonly capacity: number,
  ) {}

  allow(key: string): boolean {
    let bucket = this.buckets.get(key);
    if (!bucket) {
      bucket = new TokenBucket(this.ratePerSec, this.capacity);
      this.buckets.set(key, bucket);
    }
    // Keep the map from growing without bound across a long event.
    if (this.buckets.size > 5000) this.buckets.clear();
    return bucket.take();
  }
}
