/** Core domain types shared by server, client and tooling. */

export type Locale = 'ar' | 'en';

export type StageId =
  | 'taif'
  | 'jeddah'
  | 'riyadh'
  | 'alula'
  | 'asir'
  | 'eastern'
  | 'championship';

export type GameMode =
  | 'live_race'
  | 'tournament'
  | 'time_trial'
  | 'ghost_race'
  | 'team_relay'
  | 'endless'
  | 'spectator_challenge';

export type SurfaceType = 'firm' | 'sand' | 'wet' | 'rock' | 'grass' | 'bridge';

export type ObstacleKind =
  | 'hurdle' // classic equestrian hurdle — forgiving
  | 'gate' // illuminated speed gate — pass through, bonus for centre timing
  | 'barrier' // lightweight coastal barrier — knocks over, light penalty
  | 'ditch' // wide, low: needs distance not height
  | 'rockfall' // solid canyon debris — severe collision possible
  | 'log' // fallen trunk
  | 'water' // wet section, slippery landing
  | 'bridge_gap'; // short bridge jump

export type HorseState =
  | 'idle'
  | 'ready'
  | 'walk'
  | 'trot'
  | 'canter'
  | 'gallop'
  | 'takeoff'
  | 'airborne'
  | 'landing'
  | 'stumble'
  | 'recovery'
  | 'boost'
  | 'deceleration'
  | 'finish'
  | 'victory'
  | 'defeat';

export type JumpGrade =
  | 'PERFECT'
  | 'GREAT'
  | 'GOOD'
  | 'EARLY'
  | 'LATE'
  | 'MISSED'
  | 'REJECTED';

export type RoomPhase =
  | 'lobby'
  | 'countdown'
  | 'racing'
  | 'results'
  | 'intermission'
  | 'closed';

export type ParticipantRole = 'racer' | 'spectator' | 'display' | 'host';

export type InputKind =
  | 'cadence_left'
  | 'cadence_right'
  | 'jump'
  | 'boost_start'
  | 'boost_end'
  | 'rein_start'
  | 'rein_end';

/** One timestamped intention from a client. Never trusted as a result. */
export interface InputIntent {
  /** Monotonic per-connection sequence number. Duplicates are dropped. */
  seq: number;
  /** Tick the client believed it was on. Clamped into the accepted window. */
  tick: number;
  kind: InputKind;
}

/** A single obstacle placed on the course by the seeded generator. */
export interface Obstacle {
  index: number;
  kind: ObstacleKind;
  /** Distance along the track, in metres, of the obstacle's leading edge. */
  x: number;
  /** Horizontal extent that must be cleared. */
  width: number;
  /** Height that must be cleared. `gate` obstacles use 0 (pass-through). */
  height: number;
  /** Route branch this obstacle belongs to. 0 = main line. */
  branch: number;
  /** Solid obstacles can produce a severe collision; soft ones never do. */
  solid: boolean;
}

/** A stretch of track with uniform slope and surface. */
export interface TerrainSegment {
  x: number;
  length: number;
  /** Rise over run. Positive climbs, negative descends. */
  slope: number;
  surface: SurfaceType;
}

export interface Checkpoint {
  index: number;
  x: number;
}

/** An optional shortcut: shorter but denser with obstacles. */
export interface RouteBranch {
  index: number;
  entryX: number;
  exitX: number;
  /** Metres saved versus the main line when taken cleanly. */
  shortcutMetres: number;
  label: { ar: string; en: string };
}

/** The fully-resolved course every racer in a match shares, byte for byte. */
export interface Course {
  stageId: StageId;
  seed: number;
  simVersion: number;
  /** Total race distance in metres along the main line. */
  length: number;
  obstacles: Obstacle[];
  terrain: TerrainSegment[];
  checkpoints: Checkpoint[];
  branches: RouteBranch[];
}

/** Per-racer authoritative state. This is the only source of truth. */
export interface RacerState {
  playerId: string;
  seat: number;
  /** Distance travelled along the track, metres. */
  x: number;
  /** Forward speed, m/s. */
  v: number;
  /** Height above the track, metres. 0 while grounded. */
  y: number;
  vy: number;
  energy: number;
  state: HorseState;
  /** Smoothed rhythm quality in [0,1]. Drives achievable speed. */
  cadenceQuality: number;
  /** Taps per second, smoothed — reported to the controller UI. */
  cadenceRate: number;
  lastFoot: 'left' | 'right' | null;
  lastCadenceTick: number;
  /** Ticks of animation phase, used by the renderer for gait sync. */
  gaitPhase: number;

  airborne: boolean;
  jumpsUsedThisAirborne: number;
  jumpCooldownTicks: number;
  takeoffX: number;
  /** Obstacle the current jump was aimed at, -1 when none. */
  targetObstacle: number;
  lastGrade: JumpGrade | null;
  lastGradeTick: number;

  boostTicks: number;
  boostCooldownTicks: number;
  reining: boolean;

  stumbleTicks: number;
  recoveryTicks: number;

  combo: number;
  bestCombo: number;
  score: number;
  perfectJumps: number;
  jumpsAttempted: number;
  jumpsCleared: number;
  penalties: number;
  maxSpeed: number;
  cadenceSampleSum: number;
  cadenceSampleCount: number;

  checkpoint: number;
  branch: number;
  /** Index of the next obstacle that still has to be resolved for this racer. */
  obstacleCursor: number;
  /** Branch the racer may commit to right now, -1 when no choice is open. */
  branchOffer: number;
  finished: boolean;
  /**
   * True only when the racer actually crossed the finish line. A racer whose
   * run is closed out by the post-winner grace period is `finished` but not
   * `completed`, and the two must not be confused: their race time covers
   * less than the full course.
   */
  completed: boolean;
  finishTick: number;
  /** Position 1..N once finished, 0 while racing. */
  finishPosition: number;
  /** Set when a racer is eliminated in an elimination-style mode. */
  eliminated: boolean;
  connected: boolean;
  /** Ticks accumulated while disconnected — mirrors a bot-held seat. */
  disconnectedTicks: number;
  disconnectCount: number;
  /** Last input sequence the server has consumed, echoed for reconciliation. */
  lastAckSeq: number;
}

/** Full authoritative race state at a given tick. */
export interface RaceState {
  tick: number;
  phase: RoomPhase;
  countdownTicks: number;
  racers: Record<string, RacerState>;
  /** Player ids in finish order. */
  finishOrder: string[];
  winnerId: string | null;
  /** Tick at which the first racer crossed the line, -1 before that. */
  firstFinishTick: number;
}

/** Compact per-racer payload sent on the wire 20× a second. */
export interface RacerSnapshot {
  id: string;
  /**
   * Seat index. This must be on the wire: the renderer derives the lane, the
   * marker colour and the rider-card colour from it, and without it every
   * remote horse defaulted to seat 0 — the whole field drawn in one lane.
   */
  st: number;
  x: number;
  v: number;
  y: number;
  e: number;
  /** HorseState encoded as an index into HORSE_STATE_ORDER. */
  s: number;
  /** Combo. */
  c: number;
  /** Score. */
  sc: number;
  /** Checkpoint index. */
  cp: number;
  /** Live race position, 1-based. */
  p: number;
  /** Last acknowledged input sequence for this racer. */
  ack: number;
  /** Connection flag. */
  on: boolean;
  /** Finish position, 0 while racing. */
  fp: number;
}

export interface Snapshot {
  tick: number;
  phase: RoomPhase;
  countdownTicks: number;
  racers: RacerSnapshot[];
  /** Server wall-clock at send time, for ping/skew estimation. */
  t: number;
}

export interface PlayerProfile {
  id: string;
  name: string;
  /** Cosmetic only — never affects performance. */
  horseSkin: string;
  /** Region badge shown on the podium. */
  region: string;
  locale: Locale;
}

export interface SeatInfo {
  seat: number;
  playerId: string | null;
  name: string | null;
  horseSkin: string | null;
  region: string | null;
  ready: boolean;
  connected: boolean;
  /** Round-trip time in ms, or -1 when unknown. */
  ping: number;
  reserved: boolean;
}

export interface RoomInfo {
  roomId: string;
  code: string;
  stageId: StageId;
  mode: GameMode;
  phase: RoomPhase;
  seatCount: number;
  seats: SeatInfo[];
  spectatorCount: number;
  joinsOpen: boolean;
  isPrivate: boolean;
  seed: number;
  simVersion: number;
  tournamentId: string | null;
  heatLabel: { ar: string; en: string } | null;
  message: string | null;
}

/** Result row persisted after a validated race. */
export interface RaceResultRow {
  raceId: string;
  roomId: string;
  playerId: string;
  playerName: string;
  region: string;
  stageId: StageId;
  mode: GameMode;
  finishPosition: number;
  raceTimeMs: number;
  score: number;
  perfectJumps: number;
  jumpsAttempted: number;
  jumpsCleared: number;
  penalties: number;
  maxSpeed: number;
  avgCadence: number;
  bestCombo: number;
  disconnectCount: number;
  /** Only `validated` rows are eligible for leaderboards. */
  validation: 'validated' | 'rejected' | 'unranked';
  validationReason: string | null;
  seed: number;
  simVersion: number;
  tournamentId: string | null;
  createdAt: number;
}

/** A recorded authoritative run, replayable for ghost races and highlights. */
export interface GhostRun {
  ghostId: string;
  playerName: string;
  stageId: StageId;
  seed: number;
  simVersion: number;
  raceTimeMs: number;
  /** Sampled every SNAPSHOT_INTERVAL_TICKS: [tick, x, y, v, state]. */
  samples: number[][];
}
