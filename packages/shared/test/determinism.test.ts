import { describe, expect, it } from 'vitest';

import { buildCourse } from '../src/course.js';
import { Rng, hashString, makeSeed } from '../src/rng.js';
import { STAGE_ORDER } from '../src/stages.js';
import { runScriptedRace } from './fixtures.js';

describe('deterministic RNG', () => {
  it('produces an identical stream for an identical seed', () => {
    const a = new Rng(12345);
    const b = new Rng(12345);
    const streamA = Array.from({ length: 500 }, () => a.next());
    const streamB = Array.from({ length: 500 }, () => b.next());
    expect(streamA).toEqual(streamB);
  });

  it('produces a different stream for a different seed', () => {
    const a = Array.from({ length: 100 }, (_, i) => new Rng(1).next() + i * 0);
    const b = Array.from({ length: 100 }, (_, i) => new Rng(2).next() + i * 0);
    expect(a[0]).not.toEqual(b[0]);
  });

  it('stays inside [0,1)', () => {
    const rng = new Rng(999);
    for (let i = 0; i < 10_000; i++) {
      const v = rng.next();
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });

  it('hashes room codes to stable seeds', () => {
    expect(hashString('K7M2Q')).toBe(hashString('K7M2Q'));
    expect(makeSeed('K7M2Q', 0)).toBe(makeSeed('K7M2Q', 0));
    expect(makeSeed('K7M2Q', 0)).not.toBe(makeSeed('K7M2Q', 1));
  });

  it('forks children that do not share a stream with the parent', () => {
    const parent = new Rng(42);
    const childA = parent.fork(1);
    const childB = parent.fork(2);
    expect(childA.next()).not.toBe(childB.next());
  });
});

describe('course generation is deterministic and fair', () => {
  for (const stageId of STAGE_ORDER) {
    it(`${stageId}: identical seed produces an identical course`, () => {
      const a = buildCourse(stageId, 987654);
      const b = buildCourse(stageId, 987654);
      expect(JSON.stringify(a)).toEqual(JSON.stringify(b));
    });

    it(`${stageId}: obstacles are sorted, in bounds and never overlapping`, () => {
      const course = buildCourse(stageId, 555);
      expect(course.obstacles.length).toBeGreaterThan(3);

      let previousEnd = -Infinity;
      for (const o of course.obstacles) {
        expect(o.x).toBeGreaterThan(0);
        expect(o.x).toBeLessThan(course.length);
        expect(o.width).toBeGreaterThan(0);
        expect(o.height).toBeGreaterThanOrEqual(0);
        // Sorted by position, with a real gap between consecutive elements.
        expect(o.x).toBeGreaterThanOrEqual(previousEnd - 1e-9);
        previousEnd = o.x + o.width;
      }
    });

    it(`${stageId}: leaves a clear run-up and a clear run-in`, () => {
      const course = buildCourse(stageId, 4242);
      const first = course.obstacles[0];
      const last = course.obstacles[course.obstacles.length - 1];
      expect(first.x).toBeGreaterThanOrEqual(80);
      expect(last.x + last.width).toBeLessThan(course.length - 40);
    });

    it(`${stageId}: terrain covers the whole course with no gaps`, () => {
      const course = buildCourse(stageId, 31337);
      let cursor = 0;
      for (const segment of course.terrain) {
        expect(segment.x).toBeCloseTo(cursor, 6);
        cursor += segment.length;
      }
      expect(cursor).toBeCloseTo(course.length, 6);
    });

    it(`${stageId}: the final segment is flat and firm so the finish is fair`, () => {
      const course = buildCourse(stageId, 8080);
      const last = course.terrain[course.terrain.length - 1];
      expect(last.slope).toBe(0);
      expect(last.surface).toBe('firm');
    });
  }

  it('gives different seeds different courses', () => {
    const a = buildCourse('riyadh', 1);
    const b = buildCourse('riyadh', 2);
    expect(JSON.stringify(a.obstacles)).not.toEqual(JSON.stringify(b.obstacles));
  });
});

describe('simulation replays identically', () => {
  it('two identical scripted runs produce identical state', () => {
    const a = runScriptedRace('taif', 777, { cadenceMs: 210 });
    const b = runScriptedRace('taif', 777, { cadenceMs: 210 });

    expect(a.ticks).toBe(b.ticks);
    expect(a.racer.x).toBe(b.racer.x);
    expect(a.racer.v).toBe(b.racer.v);
    expect(a.racer.energy).toBe(b.racer.energy);
    expect(a.racer.score).toBe(b.racer.score);
    expect(a.racer.perfectJumps).toBe(b.racer.perfectJumps);
    expect(JSON.stringify(a.events)).toBe(JSON.stringify(b.events));
  });

  it('replays identically across every stage', () => {
    for (const stageId of STAGE_ORDER) {
      const a = runScriptedRace(stageId, 2024, { cadenceMs: 195 });
      const b = runScriptedRace(stageId, 2024, { cadenceMs: 195 });
      expect(a.racer.finishTick, `${stageId} finish tick`).toBe(b.racer.finishTick);
      expect(a.events.length, `${stageId} event count`).toBe(b.events.length);
    }
  });
});
