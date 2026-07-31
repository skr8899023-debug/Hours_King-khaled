import { describe, expect, it } from 'vitest';

import { SIM_VERSION, SPEED_MAX } from '../src/constants.js';
import { getStage } from '../src/stages.js';
import { formatRaceTime, validateResult } from '../src/validation.js';
import type { RaceResultRow } from '../src/types.js';

type Row = Omit<RaceResultRow, 'validation' | 'validationReason'>;

/** A plausible, honest run on Taif. */
function baseRow(over: Partial<Row> = {}): Row {
  const stage = getStage('taif');
  const seconds = stage.length / 12.5;
  return {
    raceId: 'race_1',
    roomId: 'room:K7M2Q',
    playerId: 'p1',
    playerName: 'Rider',
    region: 'riyadh',
    stageId: 'taif',
    mode: 'live_race',
    finishPosition: 1,
    raceTimeMs: Math.round(seconds * 1000),
    score: 24_000,
    perfectJumps: 12,
    jumpsAttempted: 18,
    jumpsCleared: 16,
    penalties: 2,
    maxSpeed: 16.4,
    avgCadence: 5.1,
    bestCombo: 7,
    disconnectCount: 0,
    seed: 12345,
    simVersion: SIM_VERSION,
    tournamentId: null,
    createdAt: Date.now(),
    ...over,
  };
}

describe('result validation', () => {
  it('accepts an honest run', () => {
    const verdict = validateResult(baseRow(), { ranked: true });
    expect(verdict.validation).toBe('validated');
    expect(verdict.reason).toBeNull();
  });

  it('accepts an outstanding but physically possible run', () => {
    // A near-perfect rider must never be thrown out for being good.
    const stage = getStage('taif');
    const verdict = validateResult(
      baseRow({
        raceTimeMs: Math.round((stage.length / 17.5) * 1000),
        maxSpeed: SPEED_MAX - 0.2,
        perfectJumps: 18,
        jumpsAttempted: 18,
        jumpsCleared: 18,
        penalties: 0,
      }),
      { ranked: true },
    );
    expect(verdict.validation).toBe('validated');
  });

  it('rejects a time below the physical minimum', () => {
    const verdict = validateResult(baseRow({ raceTimeMs: 1000 }), { ranked: true });
    expect(verdict.validation).toBe('rejected');
    expect(verdict.reason).toBe('time_below_physical_minimum');
  });

  it('rejects a top speed above the shared ceiling', () => {
    const verdict = validateResult(baseRow({ maxSpeed: SPEED_MAX + 5 }), { ranked: true });
    expect(verdict.validation).toBe('rejected');
    expect(verdict.reason).toBe('max_speed_exceeds_limit');
  });

  it('rejects arithmetically impossible jump counts', () => {
    expect(
      validateResult(baseRow({ jumpsCleared: 20, jumpsAttempted: 18 }), { ranked: true }).reason,
    ).toBe('cleared_exceeds_attempted');
    expect(
      validateResult(baseRow({ perfectJumps: 20, jumpsCleared: 16 }), { ranked: true }).reason,
    ).toBe('perfect_exceeds_cleared');
  });

  it('rejects a peak below the average', () => {
    const stage = getStage('taif');
    const verdict = validateResult(
      baseRow({ raceTimeMs: Math.round((stage.length / 14) * 1000), maxSpeed: 6 }),
      { ranked: true },
    );
    expect(verdict.validation).toBe('rejected');
    expect(verdict.reason).toBe('max_speed_below_average');
  });

  it('rejects a cadence above what a human can tap', () => {
    const verdict = validateResult(baseRow({ avgCadence: 60 }), { ranked: true });
    expect(verdict.validation).toBe('rejected');
    expect(verdict.reason).toBe('cadence_above_human_limit');
  });

  it('keeps unranked modes off the board without calling them cheating', () => {
    const verdict = validateResult(baseRow(), { ranked: false });
    expect(verdict.validation).toBe('unranked');
    expect(verdict.reason).toBe('mode_not_ranked');
  });

  it('marks records from a different physics build as unranked, not rejected', () => {
    const verdict = validateResult(baseRow({ simVersion: SIM_VERSION - 1 }), { ranked: true });
    expect(verdict.validation).toBe('unranked');
    expect(verdict.reason).toBe('sim_version_mismatch');
  });

  it('marks an interrupted winning run as unranked', () => {
    const verdict = validateResult(baseRow({ disconnectCount: 1 }), { ranked: true });
    expect(verdict.validation).toBe('unranked');
    expect(verdict.reason).toBe('disconnected_during_run');
  });

  it('marks an idle timeout as unranked', () => {
    const verdict = validateResult(baseRow({ raceTimeMs: 30 * 60_000, maxSpeed: 3 }), {
      ranked: true,
    });
    expect(verdict.validation).toBe('unranked');
    expect(verdict.reason).toBe('below_minimum_pace');
  });

  it('marks a racer who never crossed the line as unranked, not rejected', () => {
    // Closed out by the post-winner grace period after covering ~70% of the
    // course. Their time is real but it does not describe the whole course.
    const verdict = validateResult(baseRow({ finishPosition: 6, maxSpeed: 11.2 }), {
      ranked: true,
      completed: false,
    });
    expect(verdict.validation).toBe('unranked');
    expect(verdict.reason).toBe('did_not_finish');
  });

  it('does not call an honest slow rider impossible', () => {
    // The trap this guards: every check reasons from the full stage length, so
    // a rider force-finished part-way has an apparent average speed above
    // their real top speed. Before the `completed` flag existed, that was
    // reported as `max_speed_below_average` — an accusation of cheating
    // levelled at someone who was simply slow.
    const stage = getStage('championship');
    const row = baseRow({
      stageId: 'championship',
      raceTimeMs: Math.round((stage.length / 16) * 1000),
      maxSpeed: 11.0,
      finishPosition: 8,
    });
    expect(validateResult(row, { ranked: true, completed: true }).reason).toBe(
      'max_speed_below_average',
    );
    expect(validateResult(row, { ranked: true, completed: false }).validation).toBe('unranked');
  });

  it('rejects an unknown stage', () => {
    const verdict = validateResult(baseRow({ stageId: 'atlantis' as never }), { ranked: true });
    expect(verdict.validation).toBe('rejected');
  });

  it('rejects invalid times outright', () => {
    expect(validateResult(baseRow({ raceTimeMs: 0 }), { ranked: true }).validation).toBe('rejected');
    expect(validateResult(baseRow({ raceTimeMs: -5 }), { ranked: true }).validation).toBe('rejected');
    expect(validateResult(baseRow({ raceTimeMs: NaN }), { ranked: true }).validation).toBe(
      'rejected',
    );
  });
});

describe('race time formatting', () => {
  it('formats sub-minute and over-minute times', () => {
    expect(formatRaceTime(45_230)).toBe('45.23');
    expect(formatRaceTime(95_040)).toBe('1:35.04');
    expect(formatRaceTime(0)).toBe('—');
    expect(formatRaceTime(NaN)).toBe('—');
  });
});
