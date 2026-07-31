/**
 * Deterministic pseudo-random number generation.
 *
 * Course layout must be byte-identical for every racer in a match and for
 * every replay of a stored run, so `Math.random` is never used anywhere in
 * the simulation path. Everything derives from an integer seed.
 */

/** xmur3 string hash → 32-bit seed. Used to turn room codes into seeds. */
export function hashString(str: string): number {
  let h = 1779033703 ^ str.length;
  for (let i = 0; i < str.length; i++) {
    h = Math.imul(h ^ str.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  h = Math.imul(h ^ (h >>> 16), 2246822507);
  h = Math.imul(h ^ (h >>> 13), 3266489909);
  return (h ^= h >>> 16) >>> 0;
}

/**
 * mulberry32 — small, fast, and stable across engines. The exact bit
 * operations matter: they are part of the replay contract.
 */
export class Rng {
  private state: number;

  constructor(seed: number) {
    this.state = seed >>> 0;
  }

  /** Next float in [0, 1). */
  next(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** Float in [min, max). */
  range(min: number, max: number): number {
    return min + this.next() * (max - min);
  }

  /** Integer in [min, max]. */
  int(min: number, max: number): number {
    return Math.floor(this.range(min, max + 1));
  }

  /** True with the given probability. */
  chance(p: number): boolean {
    return this.next() < p;
  }

  pick<T>(items: readonly T[]): T {
    return items[this.int(0, items.length - 1)];
  }

  /**
   * Weighted pick. `weights` must be the same length as `items` and sum > 0.
   */
  weighted<T>(items: readonly T[], weights: readonly number[]): T {
    let total = 0;
    for (const w of weights) total += w;
    let roll = this.next() * total;
    for (let i = 0; i < items.length; i++) {
      roll -= weights[i];
      if (roll <= 0) return items[i];
    }
    return items[items.length - 1];
  }

  /** Fork a child generator so one subsystem cannot desync another. */
  fork(salt: number): Rng {
    return new Rng((Math.imul(this.state ^ salt, 2654435761) >>> 0) + salt);
  }
}

/** Convenience: build a race seed from a room code and a heat number. */
export function makeSeed(roomCode: string, heat = 0): number {
  return (hashString(`${roomCode}#${heat}`) >>> 0) || 1;
}
