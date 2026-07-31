/**
 * Jump geometry and grading.
 *
 * Everything here is a pure function of the racer's speed, the obstacle and
 * the point at which the takeoff intent was consumed by the server. The
 * client runs the identical code for prediction, but only the server's result
 * is ever written to the race record.
 *
 * Design intent: the horse does not fly. One takeoff per airborne phase, a
 * takeoff window measured in metres before the obstacle, and an impulse the
 * horse's legs must actually be able to produce. An approach that is too far
 * out or too late is not silently corrected — it produces a real arc that may
 * clip the obstacle.
 */

import {
  GRAVITY,
  HORSE_BODY_SPAN_M,
  JUMP_CLEARANCE_M,
  JUMP_IMPULSE_MAX,
  JUMP_IMPULSE_MIN,
  JUMP_LAND_MARGIN_M,
  JUMP_MIN_GEOMETRY_SPEED,
  JUMP_WINDOW_EDGE_M,
  JUMP_WINDOW_GOOD_M,
  JUMP_WINDOW_GREAT_M,
  JUMP_WINDOW_PERFECT_M,
  REIN_TAKEOFF_WINDOW_BONUS,
} from './constants.js';
import { clamp } from './math.js';
import type { JumpGrade, Obstacle } from './types.js';

/**
 * Speed floor for the geometry. A horse taking off at a walk still drives
 * forward off its hindquarters, which a point-mass model does not capture;
 * this restores it without handing out free ground speed.
 */
const MIN_TAKEOFF_SPEED = JUMP_MIN_GEOMETRY_SPEED;

/**
 * Ground the arc actually has to span. The horse's body covers part of the
 * obstacle at the apex, so a 1.5 m hurdle is not 1.5 m of air to clear.
 */
function spanToClear(obstacle: Obstacle): number {
  return Math.max(obstacle.width - HORSE_BODY_SPAN_M, 0.25);
}

/**
 * Vertical impulse required to clear `obstacle` when taking off `distance`
 * metres before its leading edge at speed `v`.
 *
 * Three constraints compete and the strictest wins:
 *  1. Height — the apex must sit above the obstacle plus a clearance margin.
 *  2. Reach — the arc must land beyond the obstacle plus a landing margin.
 *  3. Aim — the apex should sit over the middle of the obstacle, which is
 *     what makes a late takeoff steep and an early takeoff long and flat.
 */
export function requiredImpulse(distance: number, obstacle: Obstacle, v: number): number {
  const speed = Math.max(v, MIN_TAKEOFF_SPEED);
  const span = spanToClear(obstacle);

  const forHeight = Math.sqrt(2 * GRAVITY * Math.max(obstacle.height + JUMP_CLEARANCE_M, 0.05));
  const forReach = (GRAVITY * (distance + span + JUMP_LAND_MARGIN_M)) / (2 * speed);
  const forAim = (GRAVITY * (distance + span / 2)) / speed;

  return Math.max(forHeight, forReach, forAim);
}

/**
 * The takeoff point that produces the cleanest arc: the apex lands over the
 * middle of the obstacle using the minimum impulse that clears its height.
 * Scales with speed, so a faster horse has a physically tighter window — that
 * is the skill curve, not an artificial difficulty knob.
 */
export function idealTakeoffDistance(obstacle: Obstacle, v: number): number {
  const speed = Math.max(v, MIN_TAKEOFF_SPEED);
  const span = spanToClear(obstacle);
  const impulse = clamp(
    Math.max(
      Math.sqrt(2 * GRAVITY * Math.max(obstacle.height + JUMP_CLEARANCE_M, 0.05)),
      (GRAVITY * (span + JUMP_LAND_MARGIN_M)) / (2 * speed),
    ),
    JUMP_IMPULSE_MIN,
    JUMP_IMPULSE_MAX,
  );
  // Horizontal distance covered before the apex, minus half the span so the
  // apex sits over the middle of what has to be cleared.
  return Math.max((speed * impulse) / GRAVITY - span / 2, 0.6);
}

export interface TakeoffEvaluation {
  grade: JumpGrade;
  /** Signed metres from the ideal point. Positive = took off too early. */
  error: number;
  /** Absolute error, for UI feedback bars. */
  absError: number;
  idealDistance: number;
  actualDistance: number;
  /** Vertical impulse the simulation should apply, m/s. */
  impulse: number;
  /** True when the required impulse exceeded what the horse can produce. */
  overreach: boolean;
}

/**
 * Grade a takeoff. `distance` is metres from the horse's nose to the
 * obstacle's leading edge at the moment the intent is consumed.
 */
export function evaluateTakeoff(
  obstacle: Obstacle,
  v: number,
  distance: number,
  opts: { reining?: boolean; windowScale?: number } = {},
): TakeoffEvaluation {
  const ideal = idealTakeoffDistance(obstacle, v);
  const error = distance - ideal;
  const absError = Math.abs(error);

  // Reining in widens the window: the skill move for tight combinations.
  const scale = (opts.windowScale ?? 1) * (opts.reining ? REIN_TAKEOFF_WINDOW_BONUS : 1);

  let grade: JumpGrade;
  if (absError <= JUMP_WINDOW_PERFECT_M * scale) grade = 'PERFECT';
  else if (absError <= JUMP_WINDOW_GREAT_M * scale) grade = 'GREAT';
  else if (absError <= JUMP_WINDOW_GOOD_M * scale) grade = 'GOOD';
  else if (absError <= JUMP_WINDOW_EDGE_M * scale) grade = error > 0 ? 'EARLY' : 'LATE';
  else grade = error > 0 ? 'EARLY' : 'LATE';

  const needed = requiredImpulse(distance, obstacle, v);
  const impulse = clamp(needed, JUMP_IMPULSE_MIN, JUMP_IMPULSE_MAX);

  return {
    grade,
    error,
    absError,
    idealDistance: ideal,
    actualDistance: distance,
    impulse,
    // A takeoff that needs more than the horse has will clip the obstacle.
    overreach: needed > JUMP_IMPULSE_MAX + 1e-6,
  };
}

/** Height of the ballistic arc at a horizontal offset from the takeoff point. */
export function arcHeightAt(impulse: number, v: number, dx: number): number {
  const speed = Math.max(v, MIN_TAKEOFF_SPEED);
  const t = dx / speed;
  return impulse * t - 0.5 * GRAVITY * t * t;
}

/** Total horizontal reach of an arc, takeoff to landing. */
export function arcReach(impulse: number, v: number): number {
  return (2 * impulse * Math.max(v, MIN_TAKEOFF_SPEED)) / GRAVITY;
}

/** Grades at or above GOOD keep the combo alive. */
export function isCleanGrade(grade: JumpGrade): boolean {
  return grade === 'PERFECT' || grade === 'GREAT' || grade === 'GOOD';
}

/** Ordering used by the UI and by "best jump accuracy" leaderboards. */
export const GRADE_RANK: Record<JumpGrade, number> = {
  PERFECT: 6,
  GREAT: 5,
  GOOD: 4,
  EARLY: 3,
  LATE: 2,
  MISSED: 1,
  REJECTED: 0,
};
