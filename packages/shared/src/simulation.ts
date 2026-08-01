/**
 * The authoritative race simulation.
 *
 * Runs at a fixed 60 Hz step on the server. The client runs the *same* code
 * for its own horse to predict locally, then reconciles against the server's
 * snapshots — but only the server's output is ever written to a race record,
 * a leaderboard or a tournament bracket.
 *
 * Determinism rules for anything added to this file:
 *   • no Math.random — use the seeded Rng
 *   • no Date.now / performance.now — tick numbers only
 *   • no iteration over unordered collections — racers are stepped in seat
 *     order so floating-point results never depend on map insertion order
 */

import {
  ACCEL_BASE,
  ACCEL_LOW_ENERGY_FACTOR,
  BOOST_ACCEL_BONUS,
  BOOST_COOLDOWN_TICKS,
  BOOST_DURATION_TICKS,
  BOOST_SPEED_BONUS,
  CADENCE_CONSISTENCY_TOLERANCE,
  CADENCE_GRACE_BEATS,
  CADENCE_QUALITY_BASE_SHARE,
  CADENCE_QUALITY_DECAY_PER_SEC,
  CADENCE_QUALITY_FLOOR,
  CADENCE_QUALITY_SMOOTHING,
  CADENCE_RESET_INTERVAL_MS,
  CADENCE_SPAM_INTERVAL_MS,
  CADENCE_SPAM_PENALTY,
  CADENCE_TEMPO_CEILING_HZ,
  CADENCE_TEMPO_DECAY_PER_SEC,
  CADENCE_TEMPO_MAX_HZ,
  CADENCE_TEMPO_MIN_HZ,
  CADENCE_TEMPO_SMOOTHING,
  CADENCE_WRONG_FOOT_PENALTY,
  COMBO_MAX_MULTIPLIER,
  DECEL_COAST,
  DECEL_REIN,
  DT,
  ENERGY_BOOST_MINIMUM,
  ENERGY_COST_HEAVY_LANDING,
  ENERGY_COST_STUMBLE,
  ENERGY_COST_TAKEOFF,
  ENERGY_DRAIN_BOOST_PER_SEC,
  ENERGY_DRAIN_PER_SEC_AT_GALLOP,
  ENERGY_EXHAUSTED_THRESHOLD,
  ENERGY_MAX,
  ENERGY_REGEN_PER_SEC_COASTING,
  ENERGY_REGEN_PER_SEC_REIN,
  ENERGY_REGEN_PERFECT_JUMP,
  ENERGY_START,
  ENERGY_SUSTAINABLE_SPEED,
  GRAVITY,
  JUMP_CLIP_TOLERANCE_M,
  JUMP_COOLDOWN_TICKS,
  JUMP_LOOKAHEAD_M,
  JUMP_MOMENTUM,
  LANDING_HEAVY_VY,
  RECOVERY_SPEED_CEILING_FACTOR,
  RECOVERY_TICKS,
  REIN_MAX_SPEED_FACTOR,
  SCORE_CHECKPOINT,
  SCORE_JUMP,
  SCORE_PER_METRE,
  SEVERE_COLLISION_SPEED,
  SPEED_CANTER,
  SPEED_GALLOP,
  SPEED_MAX,
  SPEED_TROT,
  SPEED_WALK,
  STUMBLE_SPEED_FACTOR_HEAVY,
  STUMBLE_SPEED_FACTOR_LIGHT,
  STUMBLE_TICKS_HEAVY,
  STUMBLE_TICKS_LIGHT,
  TICK_HZ,
  TICK_MS,
} from './constants.js';
import { SURFACE_PROPERTIES, terrainAt } from './course.js';
import { evaluateTakeoff, isCleanGrade } from './jump.js';
import { clamp, clamp01, lerp } from './math.js';
import { Rng } from './rng.js';
import { getStage, type StageDefinition } from './stages.js';
import type {
  Course,
  GameMode,
  HorseState,
  InputIntent,
  JumpGrade,
  Obstacle,
  RaceState,
  RacerState,
} from './types.js';

/** Ordering used to encode `HorseState` as an integer on the wire. */
export const HORSE_STATE_ORDER: HorseState[] = [
  'idle',
  'ready',
  'walk',
  'trot',
  'canter',
  'gallop',
  'takeoff',
  'airborne',
  'landing',
  'stumble',
  'recovery',
  'boost',
  'deceleration',
  'finish',
  'victory',
  'defeat',
];

export function encodeHorseState(s: HorseState): number {
  return HORSE_STATE_ORDER.indexOf(s);
}
export function decodeHorseState(i: number): HorseState {
  return HORSE_STATE_ORDER[i] ?? 'idle';
}

// ─── Events ──────────────────────────────────────────────────────────────────

export type SimEvent =
  | { type: 'takeoff'; playerId: string; grade: JumpGrade; obstacle: number; error: number; tick: number }
  | { type: 'landing'; playerId: string; heavy: boolean; surface: string; tick: number }
  | { type: 'jump_rejected'; playerId: string; reason: string; tick: number }
  | { type: 'obstacle_missed'; playerId: string; obstacle: number; severe: boolean; tick: number }
  | { type: 'collision'; playerId: string; obstacle: number; severe: boolean; tick: number }
  | { type: 'stumble'; playerId: string; heavy: boolean; tick: number }
  | { type: 'recovered'; playerId: string; tick: number }
  | { type: 'gate'; playerId: string; obstacle: number; bonus: boolean; tick: number }
  | { type: 'checkpoint'; playerId: string; index: number; tick: number }
  | { type: 'boost_start'; playerId: string; tick: number }
  | { type: 'boost_end'; playerId: string; tick: number }
  | { type: 'branch_offer'; playerId: string; branch: number; tick: number }
  | { type: 'branch_taken'; playerId: string; branch: number; tick: number }
  | { type: 'combo'; playerId: string; combo: number; tick: number }
  | { type: 'combo_broken'; playerId: string; tick: number }
  | { type: 'exhausted'; playerId: string; tick: number }
  | { type: 'finish'; playerId: string; position: number; timeMs: number; tick: number }
  | { type: 'eliminated'; playerId: string; tick: number };

// ─── Context ─────────────────────────────────────────────────────────────────

export interface SimContext {
  course: Course;
  stage: StageDefinition;
  mode: GameMode;
  /** Seeded generator for the few stochastic outcomes (slips). */
  rng: Rng;
  /** Elimination modes end a racer's run on a severe collision. */
  eliminationOnSevere: boolean;
  /** Endless mode keeps extending the course instead of finishing. */
  endless: boolean;
}

export function createContext(
  course: Course,
  mode: GameMode,
  opts: { eliminationOnSevere?: boolean } = {},
): SimContext {
  return {
    course,
    stage: getStage(course.stageId),
    mode,
    rng: new Rng(course.seed).fork(0x5111),
    eliminationOnSevere: opts.eliminationOnSevere ?? false,
    endless: mode === 'endless',
  };
}

// ─── State construction ──────────────────────────────────────────────────────

export function createRacer(playerId: string, seat: number): RacerState {
  return {
    playerId,
    seat,
    x: 0,
    v: 0,
    y: 0,
    vy: 0,
    energy: ENERGY_START,
    state: 'ready',
    cadenceQuality: 0,
    cadenceRate: 0,
    lastFoot: null,
    lastCadenceTick: -9999,
    gaitPhase: 0,
    airborne: false,
    jumpsUsedThisAirborne: 0,
    jumpCooldownTicks: 0,
    takeoffX: 0,
    targetObstacle: -1,
    lastGrade: null,
    lastGradeTick: -9999,
    boostTicks: 0,
    boostCooldownTicks: 0,
    reining: false,
    stumbleTicks: 0,
    recoveryTicks: 0,
    combo: 0,
    bestCombo: 0,
    score: 0,
    perfectJumps: 0,
    jumpsAttempted: 0,
    jumpsCleared: 0,
    penalties: 0,
    maxSpeed: 0,
    cadenceSampleSum: 0,
    cadenceSampleCount: 0,
    checkpoint: 0,
    branch: 0,
    obstacleCursor: 0,
    branchOffer: -1,
    finished: false,
    completed: false,
    finishTick: -1,
    finishPosition: 0,
    eliminated: false,
    connected: true,
    disconnectedTicks: 0,
    disconnectCount: 0,
    lastAckSeq: 0,
  };
}

export function createRaceState(): RaceState {
  return {
    tick: 0,
    phase: 'lobby',
    countdownTicks: 0,
    racers: {},
    finishOrder: [],
    winnerId: null,
    firstFinishTick: -1,
  };
}

// ─── Cadence ─────────────────────────────────────────────────────────────────

/**
 * Consume one cadence tap.
 *
 * Two signals come out of the rider's taps and they are deliberately
 * independent:
 *
 *   • **tempo** (`cadenceRate`, taps/second) — the pace being *asked for*.
 *   • **quality** (`cadenceQuality`, 0..1) — how evenly it is being asked.
 *
 * Quality is measured against the rider's own previous interval, not against
 * a speed-derived "correct" tempo. That matters: judging the tap against the
 * horse's current speed would make it impossible to ask for more pace than
 * you already have, and a standing horse could never start galloping.
 *
 * Frantic mashing and same-foot taps are penalised, but never to zero — an
 * unskilled player at a public event still moves forward and still has fun.
 */
function applyCadenceTap(racer: RacerState, foot: 'left' | 'right', tick: number): void {
  const intervalMs = (tick - racer.lastCadenceTick) * TICK_MS;
  const isFreshStart = racer.lastCadenceTick < 0 || intervalMs > CADENCE_RESET_INTERVAL_MS;
  const previousFoot = racer.lastFoot;

  racer.lastFoot = foot;
  racer.lastCadenceTick = tick;

  if (isFreshStart) {
    // An opening beat carries no rhythm information yet.
    racer.cadenceQuality = Math.max(racer.cadenceQuality, 0.5);
    return;
  }

  // Tempo: what the rider is asking for.
  const rate = clamp(1000 / Math.max(intervalMs, 1), 0, CADENCE_TEMPO_CEILING_HZ);

  // Quality: how close this beat is to the previous one.
  const previousInterval = racer.cadenceRate > 0 ? 1000 / racer.cadenceRate : intervalMs;
  const drift =
    Math.abs(intervalMs - previousInterval) /
    Math.max(previousInterval * CADENCE_CONSISTENCY_TOLERANCE, 55);
  let quality = CADENCE_QUALITY_FLOOR + (1 - CADENCE_QUALITY_FLOOR) * clamp01(1 - drift);

  if (previousFoot === foot) quality *= CADENCE_WRONG_FOOT_PENALTY;
  if (intervalMs < CADENCE_SPAM_INTERVAL_MS) quality *= CADENCE_SPAM_PENALTY;

  racer.cadenceRate = lerp(racer.cadenceRate, rate, CADENCE_TEMPO_SMOOTHING);
  racer.cadenceQuality = lerp(racer.cadenceQuality, clamp01(quality), CADENCE_QUALITY_SMOOTHING);

  racer.cadenceSampleSum += rate;
  racer.cadenceSampleCount++;
}

/**
 * Tempo and quality bleed away once the rider stops asking. The horse coasts
 * down rather than stopping dead.
 */
function decayCadence(racer: RacerState, tick: number): void {
  const sinceTapMs = (tick - racer.lastCadenceTick) * TICK_MS;
  const beatMs = racer.cadenceRate > 0 ? 1000 / racer.cadenceRate : 500;
  if (sinceTapMs <= beatMs * CADENCE_GRACE_BEATS) return;

  racer.cadenceRate = Math.max(0, racer.cadenceRate - CADENCE_TEMPO_DECAY_PER_SEC * DT);
  racer.cadenceQuality = Math.max(0, racer.cadenceQuality - CADENCE_QUALITY_DECAY_PER_SEC * DT);
}

/**
 * Target speed the current rhythm can sustain: tempo picks the gait, quality
 * decides how much of it the horse actually delivers.
 */
function cadenceTargetSpeed(racer: RacerState, stage: StageDefinition): number {
  const rate = racer.cadenceRate;
  if (rate <= 0.01) return 0;

  let base: number;
  if (rate < CADENCE_TEMPO_MIN_HZ) {
    // Below a walking beat the horse is barely being asked to move.
    base = SPEED_WALK * 0.5 * (rate / CADENCE_TEMPO_MIN_HZ);
  } else {
    const tempo = clamp01(
      (rate - CADENCE_TEMPO_MIN_HZ) / (CADENCE_TEMPO_MAX_HZ - CADENCE_TEMPO_MIN_HZ),
    );
    // Slight curve so the gallop end of the range takes real commitment.
    base = lerp(SPEED_WALK * 0.75, SPEED_GALLOP, Math.pow(tempo, 0.85));
  }

  const efficiency =
    CADENCE_QUALITY_BASE_SHARE + (1 - CADENCE_QUALITY_BASE_SHARE) * racer.cadenceQuality;

  return base * efficiency * stage.paceFactor;
}

// ─── Per-racer step ──────────────────────────────────────────────────────────

/**
 * Advance one racer by exactly one tick.
 *
 * `inputs` are the intents already validated and scheduled for this tick.
 * Mutates `racer` and appends to `events`.
 */
export function stepRacer(
  racer: RacerState,
  ctx: SimContext,
  inputs: InputIntent[],
  tick: number,
  events: SimEvent[],
): void {
  if (racer.finished || racer.eliminated) {
    stepFinishedRacer(racer);
    return;
  }

  const { course, stage } = ctx;
  const params = stage.mechanicParams;

  // 1 ── Consume inputs ------------------------------------------------------
  for (const input of inputs) {
    switch (input.kind) {
      case 'cadence_left':
        if (!racer.airborne && racer.stumbleTicks === 0) applyCadenceTap(racer, 'left', tick);
        break;
      case 'cadence_right':
        if (!racer.airborne && racer.stumbleTicks === 0) applyCadenceTap(racer, 'right', tick);
        break;
      case 'jump':
        tryTakeoff(racer, ctx, tick, events);
        break;
      case 'boost_start':
        tryBoost(racer, ctx, tick, events);
        break;
      case 'boost_end':
        // Boost runs for a fixed duration once committed; releasing early
        // simply stops the *next* one from auto-triggering. No state change.
        break;
      case 'rein_start':
        racer.reining = true;
        break;
      case 'rein_end':
        racer.reining = false;
        break;
    }
    racer.lastAckSeq = Math.max(racer.lastAckSeq, input.seq);
  }

  // 2 ── Rhythm decays without input ----------------------------------------
  decayCadence(racer, tick);

  // 3 ── Timers --------------------------------------------------------------
  if (racer.jumpCooldownTicks > 0) racer.jumpCooldownTicks--;
  if (racer.boostCooldownTicks > 0) racer.boostCooldownTicks--;
  if (racer.boostTicks > 0) {
    racer.boostTicks--;
    if (racer.boostTicks === 0) events.push({ type: 'boost_end', playerId: racer.playerId, tick });
  }
  if (racer.stumbleTicks > 0) {
    racer.stumbleTicks--;
    if (racer.stumbleTicks === 0) {
      racer.recoveryTicks = RECOVERY_TICKS;
      events.push({ type: 'recovered', playerId: racer.playerId, tick });
    }
  } else if (racer.recoveryTicks > 0) {
    racer.recoveryTicks--;
  }

  // 4 ── Terrain -------------------------------------------------------------
  const segment = terrainAt(course, racer.x);
  const surface = SURFACE_PROPERTIES[segment.surface];
  const slope = segment.slope * stage.terrain.slopeInfluence;

  // 5 ── Target speed --------------------------------------------------------
  let target = cadenceTargetSpeed(racer, stage);

  if (racer.boostTicks > 0) target += BOOST_SPEED_BONUS;
  if (racer.reining) target *= REIN_MAX_SPEED_FACTOR;
  if (racer.recoveryTicks > 0) target *= RECOVERY_SPEED_CEILING_FACTOR;
  if (racer.stumbleTicks > 0) {
    target *= racer.lastGrade === 'MISSED' ? STUMBLE_SPEED_FACTOR_HEAVY : STUMBLE_SPEED_FACTOR_LIGHT;
  }

  // Slope: climbing costs speed, descending returns it. Taif and the
  // championship lean on this hardest.
  const descentGain = (params.descentSpeedGain ?? 18) * 0.06;
  target -= slope * descentGain * 10;

  // An exhausted horse cannot hold a gallop, whatever the rider does.
  const energyFactor = lerp(0.55, 1, clamp01(racer.energy / 45));
  target *= energyFactor;

  target = clamp(target, 0, SPEED_MAX);

  // 6 ── Longitudinal dynamics ----------------------------------------------
  let accel = ACCEL_BASE * lerp(ACCEL_LOW_ENERGY_FACTOR, 1, clamp01(racer.energy / 60));
  if (racer.boostTicks > 0) accel += BOOST_ACCEL_BONUS;
  if (racer.airborne) accel *= 0.15; // very little control mid-air

  if (racer.v < target) {
    racer.v = Math.min(target, racer.v + accel * DT);
  } else {
    const decel = racer.reining ? DECEL_REIN : DECEL_COAST;
    racer.v = Math.max(target, racer.v - decel * DT);
  }

  // Drag: surface + stage ambience (wind, spray, altitude).
  const sandDrag = segment.surface === 'sand' ? (params.sandDrag ?? 0) : 0;
  const dragTotal = surface.drag + sandDrag + stage.ambientDrag;
  const dragScale = clamp01(racer.v / SPEED_GALLOP);
  racer.v = Math.max(0, racer.v - dragTotal * dragScale * DT);
  racer.v = clamp(racer.v, 0, SPEED_MAX);

  if (racer.v > racer.maxSpeed) racer.maxSpeed = racer.v;

  // 7 ── Advance along the track --------------------------------------------
  const previousX = racer.x;
  // A committed shortcut is a physically shorter path, expressed as faster
  // progress along the shared distance axis — never as a teleport.
  const distanceScale = branchDistanceScale(racer, ctx);
  racer.x += racer.v * DT * distanceScale;
  racer.gaitPhase += racer.v * DT;

  // 8 ── Airborne integration and obstacle resolution ------------------------
  if (racer.airborne) {
    racer.vy -= GRAVITY * DT;
    racer.y += racer.vy * DT;
    if (racer.y <= 0) {
      resolveLanding(racer, ctx, segment.surface, tick, events);
    }
  }

  resolveObstacles(racer, ctx, previousX, tick, events);
  updateBranchOffer(racer, ctx, tick, events);

  // 9 ── Energy --------------------------------------------------------------
  updateEnergy(racer, slope, stage, tick, events);

  // 10 ── Checkpoints and finish --------------------------------------------
  while (
    racer.checkpoint < course.checkpoints.length &&
    racer.x >= course.checkpoints[racer.checkpoint].x
  ) {
    racer.score += SCORE_CHECKPOINT;
    events.push({ type: 'checkpoint', playerId: racer.playerId, index: racer.checkpoint, tick });
    racer.checkpoint++;
  }

  racer.score += racer.v * DT * SCORE_PER_METRE * comboMultiplier(racer);

  // 11 ── Horse state label --------------------------------------------------
  racer.state = deriveHorseState(racer);
}

function stepFinishedRacer(racer: RacerState): void {
  // A finished horse decelerates down the run-off, it does not stop dead.
  racer.v = Math.max(0, racer.v - DECEL_COAST * 0.8 * DT);
  racer.x += racer.v * DT;
  racer.gaitPhase += racer.v * DT;
  if (racer.y > 0) {
    racer.vy -= GRAVITY * DT;
    racer.y = Math.max(0, racer.y + racer.vy * DT);
    if (racer.y === 0) racer.vy = 0;
  }
}

// ─── Takeoff ─────────────────────────────────────────────────────────────────

function tryTakeoff(racer: RacerState, ctx: SimContext, tick: number, events: SimEvent[]): void {
  // The horse does not fly: no mid-air jumps, ever.
  if (racer.airborne) {
    racer.lastGrade = 'REJECTED';
    racer.lastGradeTick = tick;
    events.push({ type: 'jump_rejected', playerId: racer.playerId, reason: 'airborne', tick });
    return;
  }
  if (racer.jumpCooldownTicks > 0) {
    events.push({ type: 'jump_rejected', playerId: racer.playerId, reason: 'cooldown', tick });
    return;
  }
  if (racer.stumbleTicks > 0) {
    events.push({ type: 'jump_rejected', playerId: racer.playerId, reason: 'stumbling', tick });
    return;
  }

  const obstacle = findTargetObstacle(ctx.course, racer);
  racer.jumpCooldownTicks = JUMP_COOLDOWN_TICKS;

  if (!obstacle) {
    // A hop on open track: allowed, costs a little energy, grades nothing.
    // It keeps the button feeling alive without rewarding blind spamming.
    racer.airborne = true;
    racer.jumpsUsedThisAirborne = 1;
    racer.vy = 5.2;
    racer.y = 0.001;
    racer.takeoffX = racer.x;
    racer.targetObstacle = -1;
    racer.energy = Math.max(0, racer.energy - ENERGY_COST_TAKEOFF * 0.6);
    events.push({ type: 'jump_rejected', playerId: racer.playerId, reason: 'no_obstacle', tick });
    return;
  }

  const windowScale = takeoffWindowScale(ctx, racer);
  const distance = obstacle.x - racer.x;
  const evalResult = evaluateTakeoff(obstacle, racer.v, distance, {
    reining: racer.reining,
    windowScale,
  });

  racer.airborne = true;
  racer.jumpsUsedThisAirborne = 1;
  racer.vy = evalResult.impulse;
  racer.y = 0.001;
  racer.takeoffX = racer.x;
  racer.targetObstacle = obstacle.index;
  racer.lastGrade = evalResult.grade;
  racer.lastGradeTick = tick;
  racer.jumpsAttempted++;
  racer.energy = Math.max(0, racer.energy - ENERGY_COST_TAKEOFF);
  racer.state = 'takeoff';

  events.push({
    type: 'takeoff',
    playerId: racer.playerId,
    grade: evalResult.grade,
    obstacle: obstacle.index,
    error: evalResult.error,
    tick,
  });
}

/** The obstacle a takeoff intent is aimed at: the next one within reach. */
function findTargetObstacle(course: Course, racer: RacerState): Obstacle | null {
  for (let i = racer.obstacleCursor; i < course.obstacles.length; i++) {
    const o = course.obstacles[i];
    if (o.x + o.width < racer.x) continue;
    if (o.x > racer.x + JUMP_LOOKAHEAD_M) return null;
    if (o.branch !== 0 && o.branch !== racer.branch) continue;
    if (o.kind === 'gate') continue; // gates are ridden through, not jumped
    return o;
  }
  return null;
}

/**
 * Stage mechanics that widen or tighten the takeoff window.
 * Crosswind gusts vary along the course but are identical for every racer at
 * the same point — the wind is part of the course, not a per-player roll.
 */
function takeoffWindowScale(ctx: SimContext, racer: RacerState): number {
  const p = ctx.stage.mechanicParams;
  let scale = 1;

  const crosswind = p.crosswindStrength ?? 0;
  if (crosswind > 0) {
    const period = p.crosswindPeriod ?? 200;
    const gust = Math.sin((racer.x / period) * Math.PI * 2);
    scale *= 1 - crosswind * 0.12 * Math.abs(gust);
  }

  // Low-traction stages make a clean takeoff harder to place.
  const traction = p.traction ?? 1;
  if (traction < 1) scale *= lerp(0.85, 1, traction);

  return scale;
}

// ─── Landing ─────────────────────────────────────────────────────────────────

function resolveLanding(
  racer: RacerState,
  ctx: SimContext,
  surfaceType: string,
  tick: number,
  events: SimEvent[],
): void {
  const impactVy = Math.abs(racer.vy);
  racer.y = 0;
  racer.vy = 0;
  racer.airborne = false;
  racer.jumpsUsedThisAirborne = 0;

  const surface = SURFACE_PROPERTIES[surfaceType as keyof typeof SURFACE_PROPERTIES];
  const stageTraction = ctx.stage.mechanicParams.traction ?? 1;
  const traction = (surface?.traction ?? 1) * stageTraction;

  const grade = racer.targetObstacle >= 0 ? racer.lastGrade : null;
  const heavy = impactVy > LANDING_HEAVY_VY || (grade !== null && !isCleanGrade(grade));

  events.push({ type: 'landing', playerId: racer.playerId, heavy, surface: surfaceType, tick });

  if (grade) {
    racer.v *= JUMP_MOMENTUM[grade];
    racer.jumpsCleared++;

    if (grade === 'PERFECT') {
      racer.perfectJumps++;
      racer.energy = Math.min(ENERGY_MAX, racer.energy + ENERGY_REGEN_PERFECT_JUMP);
    }
    if (isCleanGrade(grade)) {
      racer.combo = Math.min(COMBO_MAX_MULTIPLIER, racer.combo + 1);
      racer.bestCombo = Math.max(racer.bestCombo, racer.combo);
      events.push({ type: 'combo', playerId: racer.playerId, combo: racer.combo, tick });
    } else {
      breakCombo(racer, tick, events);
    }
    racer.score += SCORE_JUMP[grade] * comboMultiplier(racer);
  }

  if (heavy) {
    racer.energy = Math.max(0, racer.energy - ENERGY_COST_HEAVY_LANDING);
    // Slippery ground turns a heavy landing into a genuine slip. The roll is
    // seeded and consumed in a fixed order, so it replays identically.
    const slipRisk = (ctx.stage.mechanicParams.slipRisk ?? 0) * (1 - traction) * 2.4;
    if (slipRisk > 0 && ctx.rng.chance(clamp01(slipRisk))) {
      applyStumble(racer, false, tick, events);
    }
  }

  racer.targetObstacle = -1;
  racer.state = 'landing';
}

// ─── Obstacle resolution ─────────────────────────────────────────────────────

function resolveObstacles(
  racer: RacerState,
  ctx: SimContext,
  previousX: number,
  tick: number,
  events: SimEvent[],
): void {
  const { course } = ctx;

  for (let i = racer.obstacleCursor; i < course.obstacles.length; i++) {
    const o = course.obstacles[i];

    // Not reached yet — stop scanning, the list is sorted.
    if (o.x > racer.x) break;

    // Obstacle belongs to a line this racer is not on.
    if (o.branch !== 0 && o.branch !== racer.branch) {
      racer.obstacleCursor = i + 1;
      continue;
    }

    if (o.kind === 'gate') {
      if (previousX < o.x) resolveGate(racer, ctx, o, tick, events);
      racer.obstacleCursor = i + 1;
      continue;
    }

    // While airborne, the arc decides. Check the height over the obstacle's
    // whole span, not just at its leading edge.
    if (racer.airborne) {
      const clipped = arcClipsObstacle(racer, o);
      if (!clipped) {
        if (racer.x > o.x + o.width) racer.obstacleCursor = i + 1;
        break; // still crossing it, resolve on a later tick
      }
      applyCollision(racer, ctx, o, tick, events);
      racer.obstacleCursor = i + 1;
      continue;
    }

    // Grounded and past the leading edge with nothing but legs: a miss.
    if (racer.x >= o.x) {
      applyMiss(racer, ctx, o, tick, events);
      racer.obstacleCursor = i + 1;
      continue;
    }
  }
}

/**
 * True when the racer's current arc is below the obstacle's top edge.
 * The tolerance is the horse tucking its legs — a brush over the top rail is
 * a clean jump, not a fall.
 */
function arcClipsObstacle(racer: RacerState, o: Obstacle): boolean {
  if (racer.x < o.x || racer.x > o.x + o.width) return false;
  return racer.y < o.height - JUMP_CLIP_TOLERANCE_M;
}

function applyCollision(
  racer: RacerState,
  ctx: SimContext,
  o: Obstacle,
  tick: number,
  events: SimEvent[],
): void {
  const severe = o.solid && racer.v >= SEVERE_COLLISION_SPEED;
  events.push({ type: 'collision', playerId: racer.playerId, obstacle: o.index, severe, tick });

  // The arc is cut short: the horse drops and loses momentum.
  racer.airborne = false;
  racer.y = 0;
  racer.vy = 0;
  racer.targetObstacle = -1;
  racer.lastGrade = 'MISSED';
  racer.lastGradeTick = tick;
  racer.penalties++;

  applyStumble(racer, severe, tick, events);
  breakCombo(racer, tick, events);

  if (severe && ctx.eliminationOnSevere) {
    racer.eliminated = true;
    racer.state = 'defeat';
    events.push({ type: 'eliminated', playerId: racer.playerId, tick });
  }
}

function applyMiss(
  racer: RacerState,
  ctx: SimContext,
  o: Obstacle,
  tick: number,
  events: SimEvent[],
): void {
  // A low obstacle can be brushed through at pace; anything taller stops the
  // run short. Either way the race continues — a missed obstacle costs the
  // rider time, it does not end the race outside elimination modes.
  const severe = o.solid && racer.v >= SEVERE_COLLISION_SPEED;
  racer.lastGrade = 'MISSED';
  racer.lastGradeTick = tick;
  racer.jumpsAttempted++;
  racer.penalties++;

  events.push({ type: 'obstacle_missed', playerId: racer.playerId, obstacle: o.index, severe, tick });
  applyStumble(racer, severe || o.height > 1.15, tick, events);
  breakCombo(racer, tick, events);

  if (severe && ctx.eliminationOnSevere) {
    racer.eliminated = true;
    racer.state = 'defeat';
    events.push({ type: 'eliminated', playerId: racer.playerId, tick });
  }
}

function resolveGate(
  racer: RacerState,
  ctx: SimContext,
  o: Obstacle,
  tick: number,
  events: SimEvent[],
): void {
  const p = ctx.stage.mechanicParams;
  const minSpeed = p.gateMinSpeed ?? 13;
  const bonus = racer.v >= minSpeed && !racer.airborne;
  if (bonus) {
    racer.v = Math.min(SPEED_MAX, racer.v + (p.gateBoost ?? 1.5));
    racer.combo = Math.min(COMBO_MAX_MULTIPLIER, racer.combo + 1);
    racer.bestCombo = Math.max(racer.bestCombo, racer.combo);
    racer.score += 120 * comboMultiplier(racer);
  }
  events.push({ type: 'gate', playerId: racer.playerId, obstacle: o.index, bonus, tick });
}

function applyStumble(
  racer: RacerState,
  heavy: boolean,
  tick: number,
  events: SimEvent[],
): void {
  racer.stumbleTicks = Math.max(
    racer.stumbleTicks,
    heavy ? STUMBLE_TICKS_HEAVY : STUMBLE_TICKS_LIGHT,
  );
  racer.v *= heavy ? STUMBLE_SPEED_FACTOR_HEAVY : STUMBLE_SPEED_FACTOR_LIGHT;
  racer.energy = Math.max(0, racer.energy - ENERGY_COST_STUMBLE * (heavy ? 1 : 0.55));
  // Rhythm is lost in a stumble — the rider has to find the beat again.
  racer.cadenceQuality *= heavy ? 0.35 : 0.6;
  events.push({ type: 'stumble', playerId: racer.playerId, heavy, tick });
}

function breakCombo(racer: RacerState, tick: number, events: SimEvent[]): void {
  if (racer.combo > 0) {
    racer.combo = 0;
    events.push({ type: 'combo_broken', playerId: racer.playerId, tick });
  }
}

export function comboMultiplier(racer: RacerState): number {
  return 1 + racer.combo * 0.25;
}

// ─── Branching ───────────────────────────────────────────────────────────────

/** Metres of real progress per metre travelled. >1 while on a shortcut. */
function branchDistanceScale(racer: RacerState, ctx: SimContext): number {
  if (racer.branch === 0) return 1;
  const branch = ctx.course.branches[racer.branch - 1];
  if (!branch) return 1;
  if (racer.x < branch.entryX || racer.x > branch.exitX) return 1;
  const span = branch.exitX - branch.entryX;
  if (span <= 0) return 1;
  return 1 + branch.shortcutMetres / span;
}

/** Metres before a branch entry during which the rider may commit to it. */
const BRANCH_COMMIT_WINDOW_M = 14;

function updateBranchOffer(
  racer: RacerState,
  ctx: SimContext,
  tick: number,
  events: SimEvent[],
): void {
  const previousOffer = racer.branchOffer;
  racer.branchOffer = -1;

  for (const branch of ctx.course.branches) {
    if (racer.x >= branch.entryX - BRANCH_COMMIT_WINDOW_M && racer.x < branch.entryX) {
      racer.branchOffer = branch.index;
      break;
    }
    // Leaving a branch returns the racer to the main line.
    if (racer.branch === branch.index + 1 && racer.x > branch.exitX) {
      racer.branch = 0;
    }
  }

  if (racer.branchOffer >= 0 && racer.branchOffer !== previousOffer) {
    events.push({ type: 'branch_offer', playerId: racer.playerId, branch: racer.branchOffer, tick });
  }
}

/**
 * Committing to the short line is a boost press inside the offer window: it
 * costs energy and takes on obstacles in exchange for distance.
 */
function tryBoost(racer: RacerState, ctx: SimContext, tick: number, events: SimEvent[]): void {
  if (racer.branchOffer >= 0 && racer.branch === 0) {
    racer.branch = racer.branchOffer + 1;
    events.push({ type: 'branch_taken', playerId: racer.playerId, branch: racer.branchOffer, tick });
    // Committing still starts the boost — the short line needs the speed.
  }

  if (racer.boostTicks > 0 || racer.boostCooldownTicks > 0) return;
  if (racer.energy < ENERGY_BOOST_MINIMUM) return;
  if (racer.airborne || racer.stumbleTicks > 0) return;

  const cooldownFactor = ctx.stage.mechanicParams.boostCooldownFactor ?? 1;
  racer.boostTicks = BOOST_DURATION_TICKS;
  racer.boostCooldownTicks = Math.round(BOOST_COOLDOWN_TICKS * cooldownFactor);
  events.push({ type: 'boost_start', playerId: racer.playerId, tick });
}

// ─── Energy ──────────────────────────────────────────────────────────────────

function updateEnergy(
  racer: RacerState,
  slope: number,
  stage: StageDefinition,
  tick: number,
  events: SimEvent[],
): void {
  const wasExhausted = racer.energy <= ENERGY_EXHAUSTED_THRESHOLD;

  // Effort scales with how far above a sustainable canter the horse is held.
  const effort = clamp01(
    (racer.v - ENERGY_SUSTAINABLE_SPEED) / (SPEED_GALLOP - ENERGY_SUSTAINABLE_SPEED),
  );
  let delta = -ENERGY_DRAIN_PER_SEC_AT_GALLOP * effort;

  if (racer.boostTicks > 0) delta -= ENERGY_DRAIN_BOOST_PER_SEC;

  // Climbing is the stamina story of Taif and the championship.
  if (slope > 0) delta -= (stage.mechanicParams.climbEnergyCost ?? 16) * slope;
  else delta += Math.abs(slope) * 4;

  if (racer.reining) delta += ENERGY_REGEN_PER_SEC_REIN;
  else if (effort < 0.25) delta += ENERGY_REGEN_PER_SEC_COASTING;

  racer.energy = clamp(racer.energy + delta * DT, 0, ENERGY_MAX);

  if (!wasExhausted && racer.energy <= ENERGY_EXHAUSTED_THRESHOLD) {
    events.push({ type: 'exhausted', playerId: racer.playerId, tick });
  }
}

// ─── Horse state machine ─────────────────────────────────────────────────────

function deriveHorseState(racer: RacerState): HorseState {
  if (racer.eliminated) return 'defeat';
  if (racer.finished) return 'finish';
  if (racer.stumbleTicks > 0) return 'stumble';
  if (racer.airborne) return racer.y < 0.35 && racer.vy > 0 ? 'takeoff' : 'airborne';
  if (racer.state === 'landing' && racer.recoveryTicks === 0 && racer.v > 0) {
    // `landing` is a one-tick pose; fall through to the gait below.
  }
  if (racer.recoveryTicks > 0) return 'recovery';
  if (racer.boostTicks > 0) return 'boost';
  if (racer.reining && racer.v > 0.5) return 'deceleration';
  if (racer.v < 0.25) return 'idle';
  if (racer.v < SPEED_WALK * 1.15) return 'walk';
  if (racer.v < SPEED_TROT * 1.1) return 'trot';
  if (racer.v < SPEED_CANTER * 1.08) return 'canter';
  return 'gallop';
}

// ─── Countdown ───────────────────────────────────────────────────────────────

/**
 * One countdown tick for one racer: rhythm may build, the horse may not move.
 *
 * Exported because the client predicts the countdown with exactly this
 * function. If the two sides disagree about what a countdown tap does, the
 * local horse either creeps off the line before the gun or opens the race
 * with a visible correction — both were happening before the client stopped
 * running the full `stepRacer` during the countdown.
 */
export function stepCountdownRacer(
  racer: RacerState,
  intents: InputIntent[],
  tick: number,
): void {
  for (const input of intents) {
    if (input.kind === 'cadence_left') applyCadenceTap(racer, 'left', tick);
    if (input.kind === 'cadence_right') applyCadenceTap(racer, 'right', tick);
    racer.lastAckSeq = Math.max(racer.lastAckSeq, input.seq);
  }
  decayCadence(racer, tick);
  racer.state = 'ready';
}

/**
 * The gun. A rider already in rhythm gets a legitimate rolling start, capped
 * at a walk so it can never become a launch.
 */
export function launchFromCountdown(racer: RacerState): void {
  racer.v = Math.min(SPEED_WALK, racer.cadenceQuality * SPEED_WALK);
}

// ─── Race-level step ─────────────────────────────────────────────────────────

export interface StepResult {
  events: SimEvent[];
  /** True when every racer has finished, been eliminated, or timed out. */
  complete: boolean;
}

/**
 * Advance the whole race by one tick.
 *
 * `inputsFor` returns the validated intents scheduled for a given player at
 * this tick. Racers are stepped in seat order so results never depend on the
 * iteration order of a hash map.
 */
export function stepRace(
  state: RaceState,
  ctx: SimContext,
  inputsFor: (playerId: string, tick: number) => InputIntent[],
): StepResult {
  const events: SimEvent[] = [];
  state.tick++;

  const racers = Object.values(state.racers).sort((a, b) => a.seat - b.seat);

  if (state.phase === 'countdown') {
    state.countdownTicks--;
    // Riders may find their rhythm during the countdown, but the horses are
    // held at the line: no distance is gained before the start.
    for (const racer of racers) {
      stepCountdownRacer(racer, inputsFor(racer.playerId, state.tick), state.tick);
    }
    if (state.countdownTicks <= 0) {
      state.phase = 'racing';
      for (const racer of racers) launchFromCountdown(racer);
    }
    return { events, complete: false };
  }

  if (state.phase !== 'racing') return { events, complete: false };

  for (const racer of racers) {
    const inputs = racer.connected ? inputsFor(racer.playerId, state.tick) : [];
    stepRacer(racer, ctx, inputs, state.tick, events);

    if (!racer.finished && !racer.eliminated && !ctx.endless && racer.x >= ctx.course.length) {
      racer.completed = true;
      finishRacer(state, racer, events);
    }
  }

  const complete = racers.every((r) => r.finished || r.eliminated);
  return { events, complete };
}

export function finishRacer(state: RaceState, racer: RacerState, events: SimEvent[]): void {
  racer.finished = true;
  racer.finishTick = state.tick;
  state.finishOrder.push(racer.playerId);
  racer.finishPosition = state.finishOrder.length;

  if (state.firstFinishTick < 0) {
    state.firstFinishTick = state.tick;
    state.winnerId = racer.playerId;
  }

  racer.state = racer.finishPosition === 1 ? 'victory' : 'finish';
  events.push({
    type: 'finish',
    playerId: racer.playerId,
    position: racer.finishPosition,
    timeMs: Math.round((racer.finishTick / TICK_HZ) * 1000),
    tick: state.tick,
  });
}

/**
 * Live race position, 1-based, computed from progress. Finished racers keep
 * the position they crossed the line in.
 */
export function computePositions(state: RaceState): Map<string, number> {
  const racers = Object.values(state.racers);
  const running = racers
    .filter((r) => !r.finished)
    .sort((a, b) => (b.x - a.x) || a.seat - b.seat);

  const positions = new Map<string, number>();
  for (const r of racers) {
    if (r.finished) positions.set(r.playerId, r.finishPosition);
  }
  let next = state.finishOrder.length + 1;
  for (const r of running) positions.set(r.playerId, next++);
  return positions;
}

/** Average taps per second across the whole run, used for race records. */
export function averageCadence(racer: RacerState): number {
  if (racer.cadenceSampleCount === 0) return 0;
  return racer.cadenceSampleSum / racer.cadenceSampleCount;
}

/** Jump accuracy as a percentage of attempts that were clean. */
export function jumpAccuracy(racer: RacerState): number {
  if (racer.jumpsAttempted === 0) return 0;
  return (racer.jumpsCleared / racer.jumpsAttempted) * 100;
}
