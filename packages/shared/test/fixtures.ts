/**
 * Test fixtures: a scripted rider that drives the simulation the way a real
 * player does, so tests exercise cadence, jumping and energy together rather
 * than poking state directly.
 */

import { TICK_HZ } from '../src/constants.js';
import { buildCourse } from '../src/course.js';
import { createContext, createRacer, stepRacer, type SimEvent } from '../src/simulation.js';
import type { Course, GameMode, InputIntent, RacerState, StageId } from '../src/types.js';
import { idealTakeoffDistance } from '../src/jump.js';

export interface RiderOptions {
  /** Milliseconds between cadence taps. ~200 ms is a well-held gallop. */
  cadenceMs?: number;
  /** Jump when an obstacle is within this factor of the ideal distance. */
  jumpSkill?: number;
  /** Never jump — used to test the miss/stumble path. */
  neverJump?: boolean;
  /** Always tap the same foot — used to test the wrong-foot penalty. */
  sameFoot?: boolean;
  useBoost?: boolean;
  maxTicks?: number;
}

export interface RunResult {
  racer: RacerState;
  course: Course;
  events: SimEvent[];
  ticks: number;
  finished: boolean;
}

/**
 * Run one racer through a whole course with a scripted rider.
 *
 * `jumpSkill` of 1 takes off exactly at the ideal point (a machine-perfect
 * rider); lower values introduce a fixed timing error in metres.
 */
export function runScriptedRace(
  stageId: StageId,
  seed: number,
  options: RiderOptions = {},
  mode: GameMode = 'live_race',
): RunResult {
  const {
    cadenceMs = 200,
    jumpSkill = 1,
    neverJump = false,
    sameFoot = false,
    useBoost = false,
    maxTicks = TICK_HZ * 400,
  } = options;

  const course = buildCourse(stageId, seed);
  const ctx = createContext(course, mode);
  const racer = createRacer('rider-1', 0);
  const events: SimEvent[] = [];

  let seq = 0;
  let nextTapTick = 0;
  let foot: 'left' | 'right' = 'left';
  let tick = 0;

  // The rider takes off once per obstacle; this tracks which ones are done.
  let handledObstacle = -1;

  while (tick < maxTicks && !racer.finished && !racer.eliminated) {
    tick++;
    const intents: InputIntent[] = [];

    if (tick >= nextTapTick && !racer.airborne) {
      intents.push({ seq: seq++, tick, kind: foot === 'left' ? 'cadence_left' : 'cadence_right' });
      if (!sameFoot) foot = foot === 'left' ? 'right' : 'left';
      nextTapTick = tick + Math.max(1, Math.round((cadenceMs / 1000) * TICK_HZ));
    }

    if (!neverJump && !racer.airborne) {
      const obstacle = course.obstacles.find(
        (o) =>
          o.index > handledObstacle &&
          o.kind !== 'gate' &&
          (o.branch === 0 || o.branch === racer.branch) &&
          o.x >= racer.x,
      );
      if (obstacle) {
        const ideal = idealTakeoffDistance(obstacle, racer.v);
        // A less skilled rider takes off late by a fixed margin.
        const trigger = ideal * jumpSkill;
        if (obstacle.x - racer.x <= trigger) {
          intents.push({ seq: seq++, tick, kind: 'jump' });
          handledObstacle = obstacle.index;
        }
      }
    }

    if (useBoost && racer.boostCooldownTicks === 0 && racer.energy > 55 && !racer.airborne) {
      intents.push({ seq: seq++, tick, kind: 'boost_start' });
    }

    stepRacer(racer, ctx, intents, tick, events);

    if (!racer.finished && racer.x >= course.length) {
      racer.finished = true;
      racer.finishTick = tick;
      racer.finishPosition = 1;
    }
  }

  return { racer, course, events, ticks: tick, finished: racer.finished };
}

/** Count events of a given type. */
export function countEvents(events: SimEvent[], type: SimEvent['type']): number {
  return events.filter((e) => e.type === type).length;
}

export function eventsOfType<T extends SimEvent['type']>(
  events: SimEvent[],
  type: T,
): Extract<SimEvent, { type: T }>[] {
  return events.filter((e): e is Extract<SimEvent, { type: T }> => e.type === type);
}
