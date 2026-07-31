/**
 * Result validation.
 *
 * Every row that reaches a leaderboard passes through here first. The checks
 * are deliberately physical rather than statistical: a run is rejected when
 * it describes something the simulation cannot produce, not when it merely
 * looks unusual — a genuinely excellent rider must never be thrown out.
 *
 * This runs on the server against *server-computed* values. It is a
 * defence-in-depth net for simulation bugs, desynced deployments and replayed
 * records, not a substitute for server authority.
 */

import { SIM_VERSION, SPEED_MAX, TICK_HZ } from './constants.js';
import { getStage } from './stages.js';
import type { RaceResultRow, StageId } from './types.js';

export interface ValidationVerdict {
  validation: 'validated' | 'rejected' | 'unranked';
  reason: string | null;
}

/** Slowest plausible finish: a walking horse with repeated stumbles. */
const MIN_AVERAGE_SPEED = 1.2; // m/s
/** Small tolerance over SPEED_MAX for floating-point drift in the record. */
const SPEED_EPSILON = 0.35;
/** Nobody taps faster than this by hand; above it, an input script is likely. */
const MAX_PLAUSIBLE_CADENCE_HZ = 22;

export function validateResult(
  row: Omit<RaceResultRow, 'validation' | 'validationReason'>,
  opts: { ranked: boolean; completed?: boolean },
): ValidationVerdict {
  if (!opts.ranked) {
    return { validation: 'unranked', reason: 'mode_not_ranked' };
  }

  // A racer placed by the post-winner grace period or the race timeout never
  // crossed the line, so their time covers less than the full course. Every
  // check below reasons from `stage.length`, which would make their apparent
  // average speed exceed their real top speed and flag an honest slow rider
  // as arithmetically impossible. They are unranked, not rejected.
  if (opts.completed === false) {
    return { validation: 'unranked', reason: 'did_not_finish' };
  }

  if (row.simVersion !== SIM_VERSION) {
    // A record from a different physics build is honest but not comparable.
    return { validation: 'unranked', reason: 'sim_version_mismatch' };
  }

  const stage = safeStage(row.stageId);
  if (!stage) return { validation: 'rejected', reason: 'unknown_stage' };

  if (!Number.isFinite(row.raceTimeMs) || row.raceTimeMs <= 0) {
    return { validation: 'rejected', reason: 'invalid_time' };
  }

  const seconds = row.raceTimeMs / 1000;
  const averageSpeed = stage.length / seconds;

  // Nobody can cover the course faster than the top speed allows, even with
  // a perfect run, every shortcut taken and boost held the whole way.
  const shortcut = stage.mechanicParams.shortcutMetres ?? 0;
  const branches = stage.mechanicParams.branchCount ?? 0;
  const shortestPath = Math.max(stage.length - shortcut * branches, stage.length * 0.75);
  const fastestPossibleSeconds = shortestPath / (SPEED_MAX + SPEED_EPSILON);
  if (seconds < fastestPossibleSeconds) {
    return { validation: 'rejected', reason: 'time_below_physical_minimum' };
  }

  if (averageSpeed < MIN_AVERAGE_SPEED) {
    // Slower than a walk over the whole course: almost certainly an idle
    // session that timed out. Keep the record, keep it off the board.
    return { validation: 'unranked', reason: 'below_minimum_pace' };
  }

  if (row.maxSpeed > SPEED_MAX + SPEED_EPSILON) {
    return { validation: 'rejected', reason: 'max_speed_exceeds_limit' };
  }

  if (row.maxSpeed > 0 && row.maxSpeed < averageSpeed - 0.01) {
    // Peak below the average is arithmetically impossible.
    return { validation: 'rejected', reason: 'max_speed_below_average' };
  }

  if (row.jumpsCleared > row.jumpsAttempted) {
    return { validation: 'rejected', reason: 'cleared_exceeds_attempted' };
  }

  if (row.perfectJumps > row.jumpsCleared) {
    return { validation: 'rejected', reason: 'perfect_exceeds_cleared' };
  }

  if (row.avgCadence > MAX_PLAUSIBLE_CADENCE_HZ) {
    return { validation: 'rejected', reason: 'cadence_above_human_limit' };
  }

  if (row.finishPosition < 0 || row.finishPosition > 64) {
    return { validation: 'rejected', reason: 'invalid_position' };
  }

  if (row.disconnectCount > 0 && row.finishPosition === 1) {
    // A winning run interrupted by a drop is real, but the seat was held by
    // the server for part of it — honest, still not a record.
    return { validation: 'unranked', reason: 'disconnected_during_run' };
  }

  return { validation: 'validated', reason: null };
}

function safeStage(id: StageId) {
  try {
    return getStage(id);
  } catch {
    return null;
  }
}

/** Convert a tick count to the millisecond race time stored in records. */
export function ticksToMs(ticks: number): number {
  return Math.round((ticks / TICK_HZ) * 1000);
}

/** Format a race time for the display and the leaderboard. */
export function formatRaceTime(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '—';
  const totalSeconds = ms / 1000;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = Math.floor(totalSeconds % 60);
  const hundredths = Math.floor((ms % 1000) / 10);
  const ss = String(seconds).padStart(2, '0');
  const hh = String(hundredths).padStart(2, '0');
  return minutes > 0 ? `${minutes}:${ss}.${hh}` : `${seconds}.${hh}`;
}
