import { describe, expect, it } from 'vitest';

import { COUNTDOWN_TICKS, SPEED_WALK, TICK_HZ } from '../src/constants.js';
import { buildCourse } from '../src/course.js';
import {
  createContext,
  createRaceState,
  createRacer,
  launchFromCountdown,
  stepCountdownRacer,
  stepRace,
} from '../src/simulation.js';
import type { InputIntent } from '../src/types.js';

/** A steady alternating rhythm, as the controller would send it. */
function cadenceAt(tick: number, seq: number, intervalTicks: number): InputIntent[] {
  if (tick % intervalTicks !== 0) return [];
  const foot = Math.floor(tick / intervalTicks) % 2 === 0 ? 'cadence_left' : 'cadence_right';
  return [{ seq, tick, kind: foot }];
}

describe('the countdown holds the horses at the line', () => {
  it('builds rhythm without moving the horse', () => {
    const racer = createRacer('p', 0);
    let seq = 0;

    for (let tick = 1; tick <= COUNTDOWN_TICKS; tick++) {
      stepCountdownRacer(racer, cadenceAt(tick, seq++, 12), tick);
    }

    // The rider found a rhythm...
    expect(racer.cadenceQuality).toBeGreaterThan(0.5);
    expect(racer.cadenceRate).toBeGreaterThan(1);
    // ...and gained no ground for it.
    expect(racer.x).toBe(0);
    expect(racer.v).toBe(0);
    expect(racer.state).toBe('ready');
  });

  it('gives a rolling start capped at a walk', () => {
    const prepared = createRacer('p', 0);
    prepared.cadenceQuality = 1;
    launchFromCountdown(prepared);
    expect(prepared.v).toBeGreaterThan(0);
    expect(prepared.v).toBeLessThanOrEqual(SPEED_WALK);

    // A rider who never tapped starts from a standstill, not a penalty.
    const idle = createRacer('q', 1);
    launchFromCountdown(idle);
    expect(idle.v).toBe(0);
  });

  it('cannot be turned into a launch by mashing', () => {
    const racer = createRacer('p', 0);
    let seq = 0;
    // Every single tick, alternating — the most input physically possible.
    for (let tick = 1; tick <= COUNTDOWN_TICKS; tick++) {
      racer.lastAckSeq = 0;
      stepCountdownRacer(
        racer,
        [{ seq: seq++, tick, kind: tick % 2 === 0 ? 'cadence_left' : 'cadence_right' }],
        tick,
      );
    }
    launchFromCountdown(racer);
    expect(racer.x).toBe(0);
    expect(racer.v).toBeLessThanOrEqual(SPEED_WALK);
  });

  it('matches what the race-level countdown does', () => {
    // The client predicts the countdown with `stepCountdownRacer`; the server
    // reaches it through `stepRace`. If these two ever diverge, every race
    // opens with a visible correction.
    const course = buildCourse('taif', 4242);
    const ctx = createContext(course, 'live_race');

    const state = createRaceState();
    state.phase = 'countdown';
    state.countdownTicks = COUNTDOWN_TICKS;
    state.racers.p = createRacer('p', 0);

    const standalone = createRacer('p', 0);
    let seq = 0;

    for (let tick = 1; tick <= COUNTDOWN_TICKS; tick++) {
      const intents = cadenceAt(tick, seq++, 12);
      // Mirror the server's order exactly: every countdown tick is stepped,
      // including the last one, and only then does the gun fire.
      stepCountdownRacer(standalone, intents, tick);
      stepRace(state, ctx, () => intents);
      if (state.phase === 'racing') launchFromCountdown(standalone);
    }

    expect(state.phase).toBe('racing');
    expect(state.racers.p.x).toBe(standalone.x);
    expect(state.racers.p.v).toBeCloseTo(standalone.v, 12);
    expect(state.racers.p.cadenceQuality).toBeCloseTo(standalone.cadenceQuality, 12);
  });

  it('starts the race after exactly the countdown duration', () => {
    const course = buildCourse('taif', 7);
    const ctx = createContext(course, 'live_race');
    const state = createRaceState();
    state.phase = 'countdown';
    state.countdownTicks = COUNTDOWN_TICKS;
    state.racers.p = createRacer('p', 0);

    for (let i = 0; i < COUNTDOWN_TICKS - 1; i++) stepRace(state, ctx, () => []);
    expect(state.phase).toBe('countdown');

    stepRace(state, ctx, () => []);
    expect(state.phase).toBe('racing');
    expect(state.tick).toBe(COUNTDOWN_TICKS);
    expect(COUNTDOWN_TICKS / TICK_HZ).toBeCloseTo(4, 6);
  });
});
