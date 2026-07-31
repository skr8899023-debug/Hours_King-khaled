-- Riders of the Kingdom — initial schema.
--
-- Only server-computed, server-validated rows ever reach these tables. The
-- `validation` column is the gate: leaderboards read `validated` only, but
-- rejected and unranked rows are kept so an operator can audit what happened
-- during an event instead of finding a gap.

CREATE TABLE IF NOT EXISTS races (
  race_id      TEXT PRIMARY KEY,
  room_id      TEXT NOT NULL,
  room_code    TEXT NOT NULL,
  stage_id     TEXT NOT NULL,
  mode         TEXT NOT NULL,
  seed         INTEGER NOT NULL,
  sim_version  INTEGER NOT NULL,
  tournament_id TEXT,
  heat_label   TEXT,
  racer_count  INTEGER NOT NULL,
  started_at   INTEGER NOT NULL,
  finished_at  INTEGER NOT NULL,
  event_name   TEXT
);

CREATE INDEX IF NOT EXISTS idx_races_finished ON races (finished_at DESC);
CREATE INDEX IF NOT EXISTS idx_races_stage ON races (stage_id, finished_at DESC);
CREATE INDEX IF NOT EXISTS idx_races_tournament ON races (tournament_id);

CREATE TABLE IF NOT EXISTS results (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  race_id          TEXT NOT NULL,
  room_id          TEXT NOT NULL,
  player_id        TEXT NOT NULL,
  player_name      TEXT NOT NULL,
  region           TEXT NOT NULL DEFAULT '',
  stage_id         TEXT NOT NULL,
  mode             TEXT NOT NULL,
  finish_position  INTEGER NOT NULL,
  race_time_ms     INTEGER NOT NULL,
  score            INTEGER NOT NULL,
  perfect_jumps    INTEGER NOT NULL DEFAULT 0,
  jumps_attempted  INTEGER NOT NULL DEFAULT 0,
  jumps_cleared    INTEGER NOT NULL DEFAULT 0,
  penalties        INTEGER NOT NULL DEFAULT 0,
  max_speed        REAL NOT NULL DEFAULT 0,
  avg_cadence      REAL NOT NULL DEFAULT 0,
  best_combo       INTEGER NOT NULL DEFAULT 0,
  disconnect_count INTEGER NOT NULL DEFAULT 0,
  seed             INTEGER NOT NULL,
  sim_version      INTEGER NOT NULL,
  tournament_id    TEXT,
  -- 'validated' | 'rejected' | 'unranked'
  validation       TEXT NOT NULL,
  validation_reason TEXT,
  created_at       INTEGER NOT NULL,
  FOREIGN KEY (race_id) REFERENCES races (race_id)
);

-- Leaderboard read paths. Every one of them filters on validation first, so
-- it leads each index.
CREATE INDEX IF NOT EXISTS idx_results_stage_time
  ON results (validation, stage_id, race_time_ms ASC);
CREATE INDEX IF NOT EXISTS idx_results_daily
  ON results (validation, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_results_score
  ON results (validation, score DESC);
CREATE INDEX IF NOT EXISTS idx_results_player
  ON results (player_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_results_race
  ON results (race_id);
CREATE INDEX IF NOT EXISTS idx_results_tournament
  ON results (tournament_id, validation);

CREATE TABLE IF NOT EXISTS tournaments (
  tournament_id TEXT PRIMARY KEY,
  room_id       TEXT NOT NULL,
  event_name    TEXT,
  round         TEXT NOT NULL,
  -- Full serialised bracket, so a Durable Object restart never loses it.
  state_json    TEXT NOT NULL,
  champion_id   TEXT,
  champion_name TEXT,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_tournaments_updated ON tournaments (updated_at DESC);

-- Stored authoritative runs, replayed as ghosts and as podium highlights.
CREATE TABLE IF NOT EXISTS ghosts (
  ghost_id     TEXT PRIMARY KEY,
  stage_id     TEXT NOT NULL,
  seed         INTEGER NOT NULL,
  sim_version  INTEGER NOT NULL,
  player_name  TEXT NOT NULL,
  race_time_ms INTEGER NOT NULL,
  -- Sampled trajectory: JSON array of [tick, x, y, v, state].
  samples_json TEXT NOT NULL,
  created_at   INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ghosts_stage ON ghosts (stage_id, race_time_ms ASC);

-- Operator audit trail. Anything a host or admin does that changes a live
-- race or the leaderboard is recorded here.
CREATE TABLE IF NOT EXISTS operator_log (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  actor      TEXT NOT NULL,
  action     TEXT NOT NULL,
  room_id    TEXT,
  detail     TEXT,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_operator_log_time ON operator_log (created_at DESC);
