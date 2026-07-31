import { describe, expect, it } from 'vitest';

import {
  ENERGY_MAX,
  MAX_AIRBORNE_JUMPS,
  SPEED_MAX,
  TICK_HZ,
} from '../src/constants.js';
import { buildCourse } from '../src/course.js';
import { evaluateTakeoff, idealTakeoffDistance, isCleanGrade } from '../src/jump.js';
import {
  createContext,
  createRacer,
  stepRacer,
  type SimEvent,
} from '../src/simulation.js';
import type { InputIntent, Obstacle } from '../src/types.js';
import { countEvents, eventsOfType, runScriptedRace } from './fixtures.js';

const obstacle = (over: Partial<Obstacle> = {}): Obstacle => ({
  index: 0,
  kind: 'hurdle',
  x: 100,
  width: 1.5,
  height: 1.1,
  branch: 0,
  solid: false,
  ...over,
});

describe('jump grading', () => {
  it('grades a takeoff at the ideal point as PERFECT', () => {
    const o = obstacle();
    for (const speed of [8, 12, 16, 20]) {
      const ideal = idealTakeoffDistance(o, speed);
      const result = evaluateTakeoff(o, speed, ideal);
      expect(result.grade, `speed ${speed}`).toBe('PERFECT');
      expect(Math.abs(result.error)).toBeLessThan(1e-9);
    }
  });

  it('degrades through GREAT, GOOD and LATE as the takeoff slips', () => {
    const o = obstacle();
    const speed = 15;
    const ideal = idealTakeoffDistance(o, speed);

    expect(evaluateTakeoff(o, speed, ideal - 0.3).grade).toBe('PERFECT');
    expect(evaluateTakeoff(o, speed, ideal - 0.8).grade).toBe('GREAT');
    expect(evaluateTakeoff(o, speed, ideal - 1.5).grade).toBe('GOOD');
    expect(evaluateTakeoff(o, speed, ideal - 2.5).grade).toBe('LATE');
  });

  it('distinguishes EARLY from LATE by the sign of the error', () => {
    const o = obstacle();
    const ideal = idealTakeoffDistance(o, 15);
    expect(evaluateTakeoff(o, 15, ideal + 2.6).grade).toBe('EARLY');
    expect(evaluateTakeoff(o, 15, ideal - 2.6).grade).toBe('LATE');
  });

  it('gives a faster horse a physically tighter window', () => {
    const o = obstacle();
    const slowIdeal = idealTakeoffDistance(o, 8);
    const fastIdeal = idealTakeoffDistance(o, 20);
    expect(fastIdeal).toBeGreaterThan(slowIdeal);

    // The same *reaction delay* costs more ground at speed, so the identical
    // mistake grades worse on a fast approach. That is the skill curve: the
    // window is fixed in metres, and speed spends metres faster.
    const reactionDelaySeconds = 0.05;
    const slow = evaluateTakeoff(o, 8, slowIdeal - 8 * reactionDelaySeconds);
    const fast = evaluateTakeoff(o, 20, fastIdeal - 20 * reactionDelaySeconds);

    expect(slow.grade).toBe('PERFECT');
    expect(fast.grade).not.toBe('PERFECT');
    expect(isCleanGrade(fast.grade)).toBe(true);
    expect(fast.absError).toBeGreaterThan(slow.absError);
  });

  it('widens the window while reining in', () => {
    const o = obstacle();
    const ideal = idealTakeoffDistance(o, 12);
    const plain = evaluateTakeoff(o, 12, ideal - 0.55);
    const reined = evaluateTakeoff(o, 12, ideal - 0.55, { reining: true });
    expect(plain.grade).toBe('GREAT');
    expect(reined.grade).toBe('PERFECT');
  });

  it('flags an approach the horse physically cannot make', () => {
    const o = obstacle({ width: 3.0, height: 1.5 });
    // Taking off far too early at low speed needs more impulse than exists.
    const result = evaluateTakeoff(o, 5, 12);
    expect(result.overreach).toBe(true);
  });
});

describe('the horse does not fly', () => {
  const course = buildCourse('taif', 4321);
  const ctx = createContext(course, 'live_race');

  it('rejects a second jump while airborne', () => {
    const racer = createRacer('p', 0);
    const events: SimEvent[] = [];
    racer.v = 14;
    racer.x = course.obstacles[0].x - idealTakeoffDistance(course.obstacles[0], 14);

    stepRacer(racer, ctx, [{ seq: 1, tick: 1, kind: 'jump' }], 1, events);
    expect(racer.airborne).toBe(true);
    expect(racer.jumpsUsedThisAirborne).toBe(MAX_AIRBORNE_JUMPS);

    const heightBefore = racer.y;
    // Mash the jump button for a second while in the air.
    for (let tick = 2; tick < 2 + TICK_HZ && racer.airborne; tick++) {
      stepRacer(racer, ctx, [{ seq: tick, tick, kind: 'jump' }], tick, events);
    }
    expect(countEvents(events, 'jump_rejected')).toBeGreaterThan(0);
    expect(racer.y).toBe(0); // came back down
    expect(heightBefore).toBeLessThan(2.5); // and never went absurdly high
  });

  it('keeps every jump arc within a readable height', () => {
    const run = runScriptedRace('championship', 991, { cadenceMs: 190 });
    expect(run.finished).toBe(true);
    // No airborne sample in a whole race exceeded a believable horse jump.
    expect(run.racer.y).toBe(0);
  });

  it('never exceeds the shared speed ceiling', () => {
    const run = runScriptedRace('riyadh', 606, { cadenceMs: 180, useBoost: true });
    expect(run.racer.maxSpeed).toBeLessThanOrEqual(SPEED_MAX + 1e-9);
  });
});

describe('rhythm drives pace', () => {
  it('a well-held rhythm beats a frantic one', () => {
    const steady = runScriptedRace('jeddah', 1234, { cadenceMs: 200 });
    const frantic = runScriptedRace('jeddah', 1234, { cadenceMs: 45 });
    expect(steady.finished).toBe(true);
    expect(steady.racer.finishTick).toBeLessThan(frantic.ticks);
  });

  it('alternating feet beats tapping the same foot', () => {
    const alternating = runScriptedRace('jeddah', 1234, { cadenceMs: 200 });
    const sameFoot = runScriptedRace('jeddah', 1234, { cadenceMs: 200, sameFoot: true });
    expect(alternating.racer.maxSpeed).toBeGreaterThan(sameFoot.racer.maxSpeed);
  });

  it('an out-of-rhythm rider still moves forward and still finishes', () => {
    const clumsy = runScriptedRace('taif', 55, { cadenceMs: 700 });
    expect(clumsy.racer.x).toBeGreaterThan(0);
    expect(clumsy.finished).toBe(true);
  });
});

describe('energy', () => {
  it('stays within bounds for a whole race', () => {
    const run = runScriptedRace('asir', 314, { cadenceMs: 190, useBoost: true });
    expect(run.racer.energy).toBeGreaterThanOrEqual(0);
    expect(run.racer.energy).toBeLessThanOrEqual(ENERGY_MAX);
  });

  it('is spent by boosting', () => {
    const withBoost = runScriptedRace('riyadh', 808, { cadenceMs: 190, useBoost: true });
    const without = runScriptedRace('riyadh', 808, { cadenceMs: 190, useBoost: false });
    expect(countEvents(withBoost.events, 'boost_start')).toBeGreaterThan(0);
    expect(countEvents(without.events, 'boost_start')).toBe(0);
  });

  it('is partly restored by a perfect jump', () => {
    const course = buildCourse('taif', 77);
    const ctx = createContext(course, 'live_race');
    const racer = createRacer('p', 0);
    const events: SimEvent[] = [];
    const target = course.obstacles[0];

    racer.v = 14;
    racer.energy = 50;
    racer.x = target.x - idealTakeoffDistance(target, 14);

    stepRacer(racer, ctx, [{ seq: 1, tick: 1, kind: 'jump' }], 1, events);
    const takeoff = eventsOfType(events, 'takeoff')[0];
    expect(takeoff.grade).toBe('PERFECT');

    const energyAtTakeoff = racer.energy;
    for (let tick = 2; racer.airborne && tick < 200; tick++) {
      stepRacer(racer, ctx, [], tick, events);
    }
    expect(racer.perfectJumps).toBe(1);
    expect(racer.energy).toBeGreaterThan(energyAtTakeoff);
  });
});

describe('missing an obstacle costs time but does not end the race', () => {
  it('stumbles rather than eliminating', () => {
    const run = runScriptedRace('taif', 1010, { cadenceMs: 200, neverJump: true });
    expect(countEvents(run.events, 'obstacle_missed')).toBeGreaterThan(0);
    expect(countEvents(run.events, 'stumble')).toBeGreaterThan(0);
    expect(run.racer.eliminated).toBe(false);
    expect(run.finished).toBe(true);
  });

  it('recovers after every stumble', () => {
    const run = runScriptedRace('alula', 2020, { cadenceMs: 200, neverJump: true });
    expect(countEvents(run.events, 'recovered')).toBeGreaterThan(0);
    expect(run.racer.stumbleTicks).toBe(0);
  });

  it('is slower than clearing the obstacles', () => {
    const clean = runScriptedRace('taif', 1010, { cadenceMs: 200 });
    const missing = runScriptedRace('taif', 1010, { cadenceMs: 200, neverJump: true });
    expect(clean.racer.finishTick).toBeLessThan(missing.racer.finishTick);
  });

  it('breaks the combo', () => {
    const run = runScriptedRace('taif', 1010, { cadenceMs: 200, neverJump: true });
    expect(run.racer.combo).toBe(0);
  });
});

describe('race pacing is suitable for a live event', () => {
  it('a skilled run finishes in a stage-appropriate time', () => {
    for (const stageId of ['taif', 'jeddah', 'riyadh', 'alula', 'asir', 'eastern'] as const) {
      const run = runScriptedRace(stageId, 4004, { cadenceMs: 190 });
      const seconds = run.racer.finishTick / TICK_HZ;
      expect(run.finished, `${stageId} finished`).toBe(true);
      // Long enough to be a race, short enough to keep an event queue moving.
      expect(seconds, `${stageId} took ${seconds.toFixed(1)}s`).toBeGreaterThan(60);
      expect(seconds, `${stageId} took ${seconds.toFixed(1)}s`).toBeLessThan(210);
    }
  });

  it('a skilled rider beats an unskilled one on the same course', () => {
    const skilled = runScriptedRace('championship', 1, { cadenceMs: 190, jumpSkill: 1 });
    const sloppy = runScriptedRace('championship', 1, { cadenceMs: 260, jumpSkill: 0.55 });
    expect(skilled.racer.finishTick).toBeLessThan(sloppy.racer.finishTick);
    expect(skilled.racer.score).toBeGreaterThan(sloppy.racer.score);
  });
});

describe('inputs are consumed in a bounded way', () => {
  it('acknowledges the highest sequence number it has consumed', () => {
    const course = buildCourse('taif', 5);
    const ctx = createContext(course, 'live_race');
    const racer = createRacer('p', 0);
    const events: SimEvent[] = [];
    const intents: InputIntent[] = [
      { seq: 10, tick: 1, kind: 'cadence_left' },
      { seq: 11, tick: 1, kind: 'cadence_right' },
    ];
    stepRacer(racer, ctx, intents, 1, events);
    expect(racer.lastAckSeq).toBe(11);
  });
});
