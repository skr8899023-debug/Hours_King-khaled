import { describe, expect, it } from 'vitest';

import {
  createTournament,
  currentHeat,
  heatLabel,
  recordRace,
  snapshotTournament,
  standings,
  type HeatResult,
} from '../src/tournament.js';

function entrants(count: number) {
  return Array.from({ length: count }, (_, i) => ({
    playerId: `p${i}`,
    name: `Rider ${i}`,
    region: 'riyadh',
  }));
}

/** Finish a heat with the given player order, fastest first. */
function finishHeat(playerIds: string[], baseTimeMs = 90_000): HeatResult[] {
  return playerIds.map((playerId, i) => ({
    playerId,
    position: i + 1,
    raceTimeMs: baseTimeMs + i * 1500,
  }));
}

describe('tournament bracket', () => {
  it('splits a field into even heats', () => {
    const state = createTournament({ tournamentId: 't1', heatSize: 8 }, entrants(11));
    expect(state.heats.length).toBe(2);
    // 11 players become 6 + 5, never 8 + 3.
    const sizes = state.heats.map((h) => h.playerIds.length).sort();
    expect(sizes).toEqual([5, 6]);
  });

  it('runs every heat before promoting anyone', () => {
    const state = createTournament({ tournamentId: 't2', heatSize: 4 }, entrants(8));
    expect(state.heats.length).toBe(2);
    expect(state.round).toBe('heats');

    recordRace(state, finishHeat(state.heats[0].playerIds));
    expect(state.round).toBe('heats');
    expect(state.currentHeat).toBe(1);

    const round = recordRace(state, finishHeat(state.heats[1].playerIds));
    expect(round).not.toBe('heats');
  });

  it('awards points by finish position', () => {
    const state = createTournament({ tournamentId: 't3', heatSize: 4 }, entrants(4));
    const heat = currentHeat(state);
    expect(heat).not.toBeNull();
    recordRace(state, finishHeat(heat!.playerIds));

    const ranked = standings(state);
    expect(ranked[0].points).toBeGreaterThan(ranked[1].points);
    expect(ranked[0].playerId).toBe(heat!.playerIds[0]);
  });

  it('breaks a points tie on best time', () => {
    const state = createTournament({ tournamentId: 't4', heatSize: 2 }, entrants(4));
    // Two heats, each winner takes 10 points; the faster winner ranks first.
    recordRace(state, [
      { playerId: state.heats[0].playerIds[0], position: 1, raceTimeMs: 95_000 },
      { playerId: state.heats[0].playerIds[1], position: 2, raceTimeMs: 99_000 },
    ]);
    recordRace(state, [
      { playerId: state.heats[1].playerIds[0], position: 1, raceTimeMs: 91_000 },
      { playerId: state.heats[1].playerIds[1], position: 2, raceTimeMs: 98_000 },
    ]);

    const ranked = standings(state);
    expect(ranked[0].bestTimeMs).toBe(91_000);
    expect(ranked[0].points).toBe(ranked[1].points);
  });

  it('reaches a final and crowns exactly one champion', () => {
    const state = createTournament(
      { tournamentId: 't5', heatSize: 4, advancePerHeat: 2, finalSize: 4 },
      entrants(8),
    );

    // Heats.
    while (state.round === 'heats') {
      const heat = currentHeat(state);
      if (!heat) break;
      recordRace(state, finishHeat(heat.playerIds));
    }

    // Whatever round follows, run it to completion.
    let guard = 0;
    while (state.round !== 'complete' && guard++ < 20) {
      const heat = currentHeat(state);
      if (!heat) break;
      recordRace(state, finishHeat(heat.playerIds));
    }

    expect(state.round).toBe('complete');
    expect(state.championId).not.toBeNull();
    expect(snapshotTournament(state).championId).toBe(state.championId);
  });

  it('survives a round-trip through JSON so a restart loses nothing', () => {
    const state = createTournament({ tournamentId: 't6', heatSize: 4 }, entrants(8));
    recordRace(state, finishHeat(state.heats[0].playerIds));

    const restored = JSON.parse(JSON.stringify(state));
    expect(restored.currentHeat).toBe(state.currentHeat);
    expect(Object.keys(restored.entrants).length).toBe(8);
    // Infinity does not survive JSON; the snapshot is what gets persisted and
    // it maps unset best times to 0 rather than null.
    expect(snapshotTournament(state).standings.every((s) => Number.isFinite(s.bestTimeMs))).toBe(
      true,
    );
  });

  it('labels rounds in both languages', () => {
    const state = createTournament({ tournamentId: 't7', heatSize: 8 }, entrants(8));
    const label = heatLabel(state);
    expect(label.ar.length).toBeGreaterThan(0);
    expect(label.en).toContain('Heat');
  });

  it('ignores results for players who are not entrants', () => {
    const state = createTournament({ tournamentId: 't8', heatSize: 4 }, entrants(4));
    expect(() =>
      recordRace(state, [{ playerId: 'ghost', position: 1, raceTimeMs: 90_000 }]),
    ).not.toThrow();
    expect(standings(state).every((e) => e.points === 0)).toBe(true);
  });
});
