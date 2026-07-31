/**
 * D1 persistence.
 *
 * Every write is parameterised — no string interpolation reaches SQL. Reads
 * used by public leaderboards always filter on `validation = 'validated'`.
 */

import type { GameMode, RaceResultRow, StageId } from '@riders/shared';

export interface RaceRecord {
  raceId: string;
  roomId: string;
  roomCode: string;
  stageId: StageId;
  mode: GameMode;
  seed: number;
  simVersion: number;
  tournamentId: string | null;
  heatLabel: string | null;
  racerCount: number;
  startedAt: number;
  finishedAt: number;
  eventName: string | null;
}

export async function insertRace(db: D1Database, race: RaceRecord): Promise<void> {
  await db
    .prepare(
      `INSERT OR REPLACE INTO races
       (race_id, room_id, room_code, stage_id, mode, seed, sim_version,
        tournament_id, heat_label, racer_count, started_at, finished_at, event_name)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      race.raceId,
      race.roomId,
      race.roomCode,
      race.stageId,
      race.mode,
      race.seed,
      race.simVersion,
      race.tournamentId,
      race.heatLabel,
      race.racerCount,
      race.startedAt,
      race.finishedAt,
      race.eventName,
    )
    .run();
}

export async function insertResults(db: D1Database, rows: RaceResultRow[]): Promise<void> {
  if (rows.length === 0) return;
  const statement = db.prepare(
    `INSERT INTO results
     (race_id, room_id, player_id, player_name, region, stage_id, mode,
      finish_position, race_time_ms, score, perfect_jumps, jumps_attempted,
      jumps_cleared, penalties, max_speed, avg_cadence, best_combo,
      disconnect_count, seed, sim_version, tournament_id, validation,
      validation_reason, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );

  await db.batch(
    rows.map((r) =>
      statement.bind(
        r.raceId,
        r.roomId,
        r.playerId,
        r.playerName,
        r.region,
        r.stageId,
        r.mode,
        r.finishPosition,
        r.raceTimeMs,
        Math.round(r.score),
        r.perfectJumps,
        r.jumpsAttempted,
        r.jumpsCleared,
        r.penalties,
        r.maxSpeed,
        r.avgCadence,
        r.bestCombo,
        r.disconnectCount,
        r.seed,
        r.simVersion,
        r.tournamentId,
        r.validation,
        r.validationReason,
        r.createdAt,
      ),
    ),
  );
}

export async function saveTournament(
  db: D1Database,
  record: {
    tournamentId: string;
    roomId: string;
    eventName: string | null;
    round: string;
    stateJson: string;
    championId: string | null;
    championName: string | null;
  },
): Promise<void> {
  const now = Date.now();
  await db
    .prepare(
      `INSERT INTO tournaments
       (tournament_id, room_id, event_name, round, state_json, champion_id, champion_name, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(tournament_id) DO UPDATE SET
         round = excluded.round,
         state_json = excluded.state_json,
         champion_id = excluded.champion_id,
         champion_name = excluded.champion_name,
         updated_at = excluded.updated_at`,
    )
    .bind(
      record.tournamentId,
      record.roomId,
      record.eventName,
      record.round,
      record.stateJson,
      record.championId,
      record.championName,
      now,
      now,
    )
    .run();
}

export async function logOperatorAction(
  db: D1Database,
  actor: string,
  action: string,
  roomId: string | null,
  detail: string | null,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO operator_log (actor, action, room_id, detail, created_at)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .bind(actor, action, roomId, detail, Date.now())
    .run();
}

// ─── Leaderboard reads ───────────────────────────────────────────────────────

export type LeaderboardKind =
  | 'daily'
  | 'event'
  | 'stage'
  | 'fastest'
  | 'accuracy'
  | 'combo'
  | 'champions';

export interface LeaderboardEntry {
  rank: number;
  playerName: string;
  region: string;
  stageId: string;
  mode: string;
  raceTimeMs: number;
  score: number;
  perfectJumps: number;
  jumpAccuracy: number;
  bestCombo: number;
  maxSpeed: number;
  createdAt: number;
}

const SELECT_COLUMNS = `player_name, region, stage_id, mode, race_time_ms, score,
   perfect_jumps, jumps_attempted, jumps_cleared, best_combo, max_speed, created_at`;

export async function queryLeaderboard(
  db: D1Database,
  kind: LeaderboardKind,
  opts: { stageId?: string; limit?: number; sinceMs?: number } = {},
): Promise<LeaderboardEntry[]> {
  const limit = Math.min(Math.max(opts.limit ?? 20, 1), 100);

  let sql: string;
  const params: unknown[] = [];

  switch (kind) {
    case 'daily': {
      const since = opts.sinceMs ?? Date.now() - 24 * 3600_000;
      sql = `SELECT ${SELECT_COLUMNS} FROM results
             WHERE validation = 'validated' AND created_at >= ?
             ORDER BY score DESC LIMIT ?`;
      params.push(since, limit);
      break;
    }
    case 'event':
      sql = `SELECT ${SELECT_COLUMNS} FROM results
             WHERE validation = 'validated'
             ORDER BY score DESC LIMIT ?`;
      params.push(limit);
      break;
    case 'stage':
      sql = `SELECT ${SELECT_COLUMNS} FROM results
             WHERE validation = 'validated' AND stage_id = ?
             ORDER BY race_time_ms ASC LIMIT ?`;
      params.push(opts.stageId ?? 'taif', limit);
      break;
    case 'fastest':
      sql = `SELECT ${SELECT_COLUMNS} FROM results
             WHERE validation = 'validated' AND race_time_ms > 0
             ORDER BY race_time_ms ASC LIMIT ?`;
      params.push(limit);
      break;
    case 'accuracy':
      // Only runs with a meaningful sample of jumps can hold an accuracy record.
      sql = `SELECT ${SELECT_COLUMNS} FROM results
             WHERE validation = 'validated' AND jumps_attempted >= 5
             ORDER BY (CAST(jumps_cleared AS REAL) / jumps_attempted) DESC,
                      perfect_jumps DESC LIMIT ?`;
      params.push(limit);
      break;
    case 'combo':
      sql = `SELECT ${SELECT_COLUMNS} FROM results
             WHERE validation = 'validated'
             ORDER BY best_combo DESC, score DESC LIMIT ?`;
      params.push(limit);
      break;
    case 'champions':
      sql = `SELECT ${SELECT_COLUMNS} FROM results
             WHERE validation = 'validated' AND finish_position = 1
               AND tournament_id IS NOT NULL
             ORDER BY created_at DESC LIMIT ?`;
      params.push(limit);
      break;
    default:
      throw new Error(`Unknown leaderboard kind: ${kind}`);
  }

  const { results } = await db
    .prepare(sql)
    .bind(...params)
    .all<Record<string, number | string>>();

  return (results ?? []).map((row, i) => ({
    rank: i + 1,
    playerName: String(row.player_name ?? ''),
    region: String(row.region ?? ''),
    stageId: String(row.stage_id ?? ''),
    mode: String(row.mode ?? ''),
    raceTimeMs: Number(row.race_time_ms ?? 0),
    score: Number(row.score ?? 0),
    perfectJumps: Number(row.perfect_jumps ?? 0),
    jumpAccuracy:
      Number(row.jumps_attempted ?? 0) > 0
        ? (Number(row.jumps_cleared ?? 0) / Number(row.jumps_attempted)) * 100
        : 0,
    bestCombo: Number(row.best_combo ?? 0),
    maxSpeed: Number(row.max_speed ?? 0),
    createdAt: Number(row.created_at ?? 0),
  }));
}

export async function queryTournamentStandings(
  db: D1Database,
  tournamentId: string,
): Promise<{ round: string; state: unknown; championName: string | null } | null> {
  const row = await db
    .prepare(`SELECT round, state_json, champion_name FROM tournaments WHERE tournament_id = ?`)
    .bind(tournamentId)
    .first<{ round: string; state_json: string; champion_name: string | null }>();
  if (!row) return null;
  try {
    return {
      round: row.round,
      state: JSON.parse(row.state_json),
      championName: row.champion_name,
    };
  } catch {
    return null;
  }
}

/** Results for one race, used by the host console's CSV export. */
export async function queryRaceResults(
  db: D1Database,
  raceId: string,
): Promise<Record<string, unknown>[]> {
  const { results } = await db
    .prepare(`SELECT * FROM results WHERE race_id = ? ORDER BY finish_position ASC`)
    .bind(raceId)
    .all<Record<string, unknown>>();
  return results ?? [];
}

/** Recent races, used by the admin console. */
export async function queryRecentRaces(
  db: D1Database,
  limit = 25,
): Promise<Record<string, unknown>[]> {
  const { results } = await db
    .prepare(`SELECT * FROM races ORDER BY finished_at DESC LIMIT ?`)
    .bind(Math.min(Math.max(limit, 1), 100))
    .all<Record<string, unknown>>();
  return results ?? [];
}

/**
 * Clearing the board is destructive and irreversible, so it is a named
 * operation with an audit entry rather than an inline DELETE at a call site.
 */
export async function resetLeaderboard(
  db: D1Database,
  actor: string,
  scope: 'all' | 'today',
): Promise<number> {
  const since = scope === 'today' ? Date.now() - 24 * 3600_000 : 0;
  const result = await db
    .prepare(`DELETE FROM results WHERE created_at >= ?`)
    .bind(since)
    .run();
  await logOperatorAction(db, actor, 'reset_leaderboard', null, scope);
  return result.meta?.changes ?? 0;
}

/**
 * Readiness check for the database.
 *
 * `SELECT 1` is not enough: it succeeds against a perfectly reachable
 * database with no schema, which is exactly the state a fresh deployment is
 * in before migrations are applied. That would report "ready" at 08:00 and
 * then silently drop every race result of the day, so the check confirms the
 * tables results are actually written to.
 */
export async function healthCheck(db: D1Database): Promise<boolean> {
  try {
    const row = await db
      .prepare(
        `SELECT COUNT(*) AS n FROM sqlite_master
         WHERE type = 'table' AND name IN ('races', 'results', 'tournaments')`,
      )
      .first<{ n: number }>();
    return (row?.n ?? 0) === 3;
  } catch {
    return false;
  }
}
