/**
 * Tournament bracket: heats → semi-finals → final.
 *
 * Pure state machine. The room owns an instance, calls `recordRace` after
 * every validated race, and asks `nextHeat()` for the roster of the next one.
 * No timers, no I/O — so the whole bracket is unit-testable and survives a
 * Durable Object restart by being serialised in full.
 */

import { MAX_RACERS } from './constants.js';
import type { StageId } from './types.js';

export type TournamentRound = 'heats' | 'semifinals' | 'final' | 'complete';

export interface TournamentEntrant {
  playerId: string;
  name: string;
  region: string;
  points: number;
  bestTimeMs: number;
  racesRun: number;
  qualified: boolean;
  eliminated: boolean;
}

export interface TournamentHeat {
  round: TournamentRound;
  index: number;
  stageId: StageId;
  playerIds: string[];
  complete: boolean;
}

export interface TournamentConfig {
  tournamentId: string;
  /** Stage played in each round. Falls back to the first entry. */
  stages: StageId[];
  /** Racers per heat, 2..8. */
  heatSize: number;
  /** How many advance out of each heat. */
  advancePerHeat: number;
  /** Finalists in the last race. */
  finalSize: number;
}

export interface TournamentState {
  config: TournamentConfig;
  round: TournamentRound;
  entrants: Record<string, TournamentEntrant>;
  heats: TournamentHeat[];
  currentHeat: number;
  championId: string | null;
}

/** Points awarded by finish position — F1-style, tuned for 8-horse fields. */
export const POINTS_BY_POSITION = [10, 8, 6, 5, 4, 3, 2, 1];

export function createTournament(
  config: Partial<TournamentConfig> & { tournamentId: string },
  players: { playerId: string; name: string; region: string }[],
): TournamentState {
  const full: TournamentConfig = {
    tournamentId: config.tournamentId,
    stages: config.stages?.length ? config.stages : ['taif', 'riyadh', 'championship'],
    heatSize: clampInt(config.heatSize ?? MAX_RACERS, 2, MAX_RACERS),
    advancePerHeat: clampInt(config.advancePerHeat ?? 4, 1, MAX_RACERS),
    finalSize: clampInt(config.finalSize ?? MAX_RACERS, 2, MAX_RACERS),
  };

  const entrants: Record<string, TournamentEntrant> = {};
  for (const p of players) {
    entrants[p.playerId] = {
      playerId: p.playerId,
      name: p.name,
      region: p.region,
      points: 0,
      bestTimeMs: Number.POSITIVE_INFINITY,
      racesRun: 0,
      qualified: false,
      eliminated: false,
    };
  }

  const state: TournamentState = {
    config: full,
    round: 'heats',
    entrants,
    heats: [],
    currentHeat: 0,
    championId: null,
  };

  state.heats = buildHeats(state, 'heats', Object.keys(entrants));
  return state;
}

function clampInt(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.round(v)));
}

/**
 * Split a roster into heats. Entrants are distributed round-robin so heats
 * stay even — an 11-player field becomes 6+5, never 8+3.
 */
function buildHeats(
  state: TournamentState,
  round: TournamentRound,
  playerIds: string[],
): TournamentHeat[] {
  const size = round === 'final' ? state.config.finalSize : state.config.heatSize;
  const heatCount = Math.max(1, Math.ceil(playerIds.length / size));
  const stage = stageForRound(state.config, round);

  const buckets: string[][] = Array.from({ length: heatCount }, () => []);
  playerIds.forEach((id, i) => buckets[i % heatCount].push(id));

  return buckets.map((playerIds, index) => ({
    round,
    index,
    stageId: stage,
    playerIds,
    complete: false,
  }));
}

function stageForRound(config: TournamentConfig, round: TournamentRound): StageId {
  switch (round) {
    case 'heats':
      return config.stages[0];
    case 'semifinals':
      return config.stages[1] ?? config.stages[0];
    case 'final':
      return config.stages[config.stages.length - 1];
    default:
      return config.stages[0];
  }
}

export function currentHeat(state: TournamentState): TournamentHeat | null {
  return state.heats[state.currentHeat] ?? null;
}

export interface HeatResult {
  playerId: string;
  position: number;
  raceTimeMs: number;
}

/**
 * Record a completed heat and advance the bracket. Returns the round that is
 * now active — callers use it to pick the next stage and roster.
 */
export function recordRace(state: TournamentState, results: HeatResult[]): TournamentRound {
  const heat = currentHeat(state);
  if (!heat || state.round === 'complete') return state.round;

  for (const r of results) {
    const entrant = state.entrants[r.playerId];
    if (!entrant) continue;
    entrant.points += POINTS_BY_POSITION[r.position - 1] ?? 0;
    entrant.racesRun++;
    if (r.raceTimeMs > 0 && r.raceTimeMs < entrant.bestTimeMs) {
      entrant.bestTimeMs = r.raceTimeMs;
    }
  }
  heat.complete = true;

  // More heats to run in this round.
  if (state.currentHeat < state.heats.length - 1) {
    state.currentHeat++;
    return state.round;
  }

  // Round complete — promote and build the next one.
  if (state.round === 'heats') {
    const advancing = selectAdvancing(state, state.heats, state.config.advancePerHeat);
    markQualified(state, advancing);
    // With a small field there is no need for semi-finals.
    const nextRound: TournamentRound = advancing.length > state.config.finalSize ? 'semifinals' : 'final';
    state.round = nextRound;
    state.heats = buildHeats(state, nextRound, advancing);
    state.currentHeat = 0;
    return nextRound;
  }

  if (state.round === 'semifinals') {
    const advancing = selectAdvancing(state, state.heats, Math.ceil(state.config.finalSize / state.heats.length));
    markQualified(state, advancing);
    state.round = 'final';
    state.heats = buildHeats(state, 'final', advancing.slice(0, state.config.finalSize));
    state.currentHeat = 0;
    return 'final';
  }

  // The final is done.
  state.round = 'complete';
  const winner = results.find((r) => r.position === 1);
  state.championId = winner?.playerId ?? standings(state)[0]?.playerId ?? null;
  return 'complete';
}

/** Top N from each heat, ranked by points then by best time. */
function selectAdvancing(
  state: TournamentState,
  heats: TournamentHeat[],
  perHeat: number,
): string[] {
  const advancing: string[] = [];
  for (const heat of heats) {
    const ranked = heat.playerIds
      .map((id) => state.entrants[id])
      .filter((e): e is TournamentEntrant => Boolean(e))
      .sort(compareEntrants);
    advancing.push(...ranked.slice(0, perHeat).map((e) => e.playerId));
  }
  return advancing;
}

function markQualified(state: TournamentState, advancing: string[]): void {
  const set = new Set(advancing);
  for (const entrant of Object.values(state.entrants)) {
    if (set.has(entrant.playerId)) entrant.qualified = true;
    else if (!entrant.qualified) entrant.eliminated = true;
  }
  // Qualification is per-round: clear the flag for the next round's cut.
  for (const id of advancing) state.entrants[id].qualified = true;
}

function compareEntrants(a: TournamentEntrant, b: TournamentEntrant): number {
  if (b.points !== a.points) return b.points - a.points;
  return a.bestTimeMs - b.bestTimeMs;
}

/** Full standings, best first. */
export function standings(state: TournamentState): TournamentEntrant[] {
  return Object.values(state.entrants).sort(compareEntrants);
}

/** Everything the display and the host console need in one object. */
export function snapshotTournament(state: TournamentState) {
  return {
    tournamentId: state.config.tournamentId,
    round: state.round,
    heatIndex: state.currentHeat,
    heatCount: state.heats.length,
    standings: standings(state).map((e) => ({
      playerId: e.playerId,
      name: e.name,
      region: e.region,
      points: e.points,
      bestTimeMs: Number.isFinite(e.bestTimeMs) ? e.bestTimeMs : 0,
      qualified: e.qualified,
      eliminated: e.eliminated,
    })),
    championId: state.championId,
  };
}

/** Human-readable heat label for the big screen. */
export function heatLabel(state: TournamentState): { ar: string; en: string } {
  const heat = currentHeat(state);
  const n = (heat?.index ?? 0) + 1;
  switch (state.round) {
    case 'heats':
      return { ar: `التصفية ${n}`, en: `Heat ${n}` };
    case 'semifinals':
      return { ar: `نصف النهائي ${n}`, en: `Semi-final ${n}` };
    case 'final':
      return { ar: 'النهائي', en: 'Final' };
    default:
      return { ar: 'اكتملت البطولة', en: 'Tournament complete' };
  }
}
