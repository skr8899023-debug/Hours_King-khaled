/**
 * Tuning constants for the authoritative race simulation.
 *
 * Every value here is part of the deterministic contract between server and
 * client. Changing a number changes replay/ghost compatibility, so the
 * simulation is versioned: bump `SIM_VERSION` whenever behaviour changes and
 * old ghosts/replays become invalid.
 */

export const SIM_VERSION = 4;

/** Fixed simulation step. Server and client prediction both run at this rate. */
export const TICK_HZ = 60;
export const TICK_MS = 1000 / TICK_HZ;
export const DT = 1 / TICK_HZ;

/** Authoritative snapshots are broadcast every N ticks (60 / 3 = 20 Hz). */
export const SNAPSHOT_INTERVAL_TICKS = 3;
export const SNAPSHOT_HZ = TICK_HZ / SNAPSHOT_INTERVAL_TICKS;

/** Heartbeat / liveness. */
export const HEARTBEAT_INTERVAL_MS = 2000;
export const CONNECTION_WARN_MS = 3500;
export const CONNECTION_DROP_MS = 12_000;
/** How long a seat is held for a disconnected racer before it can be replaced. */
export const RECONNECT_GRACE_MS = 45_000;

/** Input validation windows, expressed in ticks. */
export const INPUT_MAX_LAG_TICKS = 30; // 500 ms behind the server: still accepted
export const INPUT_MAX_LEAD_TICKS = 6; // 100 ms ahead: clamped, never trusted
export const INPUT_RATE_LIMIT_PER_SEC = 25; // per connection, all intents combined
export const INPUT_BURST_ALLOWANCE = 40;
export const INPUT_DEDUPE_WINDOW = 256; // sequence numbers remembered per player

// ─── Horse locomotion ────────────────────────────────────────────────────────

/** Base speed the horse holds with no cadence input at all (a tired walk). */
export const SPEED_IDLE = 0.0;
export const SPEED_WALK = 3.2;
export const SPEED_TROT = 7.0;
export const SPEED_CANTER = 11.5;
export const SPEED_GALLOP = 16.5;
/** Hard ceiling including boost and downhill. Identical for every racer. */
export const SPEED_MAX = 21.5;

/** Acceleration is progressive: the horse builds up, it does not snap. */
export const ACCEL_BASE = 6.4; // m/s² toward the cadence target speed
export const ACCEL_LOW_ENERGY_FACTOR = 0.45; // multiplier when energy is empty
export const DECEL_COAST = 3.1; // m/s² when the rider stops asking for pace
export const DECEL_REIN = 9.5; // m/s² while reining in

/**
 * Cadence: alternating left/right taps that simulate a riding rhythm.
 *
 * Two independent quantities come out of the taps, and keeping them separate
 * is what makes the control scheme learnable:
 *
 *   • **tempo** — how fast the rider is asking to go. Maps onto the gait
 *     ladder. Tapping faster asks for more pace.
 *   • **quality** — how *evenly* the rider is doing it. Scales how much of
 *     that pace the horse can actually deliver.
 *
 * A rider who taps slowly but perfectly evenly gets a clean, efficient trot.
 * A rider who mashes gets asked for a gallop and delivers a scrappy canter.
 * Neither is punished with a stop, which matters at a public event.
 */
/** Taps per second that map to the bottom and top of the gait ladder. */
export const CADENCE_TEMPO_MIN_HZ = 1.0;
export const CADENCE_TEMPO_MAX_HZ = 5.2;
/** Beyond this the rider is asking for more than the horse can use. */
export const CADENCE_TEMPO_CEILING_HZ = 12;
/**
 * How far an interval may drift from the previous one, as a fraction of it,
 * before the rhythm stops reading as steady.
 */
export const CADENCE_CONSISTENCY_TOLERANCE = 0.5;
/** Floor under the consistency term: being off-beat slows you, never stops you. */
export const CADENCE_QUALITY_FLOOR = 0.25;
export const CADENCE_WRONG_FOOT_PENALTY = 0.45; // quality multiplier for same-foot taps
export const CADENCE_SPAM_INTERVAL_MS = 70; // faster than this counts as frantic
export const CADENCE_SPAM_PENALTY = 0.5;
/** A pause longer than this many multiples of the current beat starts decay. */
export const CADENCE_GRACE_BEATS = 1.6;
/** Tempo and quality bleed off this fast once the rider stops asking. */
export const CADENCE_TEMPO_DECAY_PER_SEC = 2.2;
export const CADENCE_QUALITY_DECAY_PER_SEC = 0.9;
/** Interval above which a tap counts as a fresh start rather than a beat. */
export const CADENCE_RESET_INTERVAL_MS = 1600;
export const CADENCE_TEMPO_SMOOTHING = 0.4;
export const CADENCE_QUALITY_SMOOTHING = 0.45;
/** How much of the tempo-derived pace an out-of-rhythm horse still delivers. */
export const CADENCE_QUALITY_BASE_SHARE = 0.35;

// ─── Energy ──────────────────────────────────────────────────────────────────

export const ENERGY_MAX = 100;
export const ENERGY_START = 100;
/**
 * Drain scales with how hard the rider is pushing *above a canter*, which is
 * the sustainable pace. Holding a canter costs nothing; holding a gallop is
 * a decision with a price, and that trade is the stamina game.
 */
export const ENERGY_SUSTAINABLE_SPEED = 11.5; // = SPEED_CANTER
export const ENERGY_DRAIN_PER_SEC_AT_GALLOP = 5.5;
export const ENERGY_DRAIN_BOOST_PER_SEC = 18.0;
export const ENERGY_REGEN_PER_SEC_COASTING = 6.5;
export const ENERGY_REGEN_PER_SEC_REIN = 11.5;
export const ENERGY_REGEN_PERFECT_JUMP = 6.0;
export const ENERGY_COST_TAKEOFF = 2.4;
export const ENERGY_COST_HEAVY_LANDING = 5.5;
export const ENERGY_COST_STUMBLE = 9.0;
/** Below this the horse cannot boost and top speed is capped. */
export const ENERGY_BOOST_MINIMUM = 18;
export const ENERGY_EXHAUSTED_THRESHOLD = 8;

// ─── Boost ───────────────────────────────────────────────────────────────────

export const BOOST_DURATION_TICKS = Math.round(2.2 * TICK_HZ);
export const BOOST_COOLDOWN_TICKS = Math.round(7.0 * TICK_HZ);
export const BOOST_SPEED_BONUS = 3.6; // m/s added to the target speed
export const BOOST_ACCEL_BONUS = 3.0;

// ─── Rein ────────────────────────────────────────────────────────────────────

/** Reining widens the takeoff window — the skill move for tight obstacle runs. */
export const REIN_TAKEOFF_WINDOW_BONUS = 1.35;
export const REIN_MAX_SPEED_FACTOR = 0.72;

// ─── Jumping ─────────────────────────────────────────────────────────────────

export const GRAVITY = 24.0; // m/s², tuned for readable arcs rather than realism
export const JUMP_COOLDOWN_TICKS = 8; // stops jump-button mashing
/** The horse never flies: one takeoff per airborne phase, no mid-air jumps. */
export const MAX_AIRBORNE_JUMPS = 1;
export const JUMP_LOOKAHEAD_M = 14.0; // furthest obstacle a jump intent can target
/**
 * Takeoff impulse is derived from the obstacle and the takeoff point rather
 * than being a fixed value — see `jump.ts`. These bound what a horse's legs
 * can physically produce, so an impossible approach genuinely fails.
 */
export const JUMP_IMPULSE_MIN = 6.2;
export const JUMP_IMPULSE_MAX = 11.2;
/** Vertical margin the arc must keep over the obstacle's top edge. */
export const JUMP_CLEARANCE_M = 0.3;
/** Horizontal margin between the obstacle's trailing edge and the landing. */
export const JUMP_LAND_MARGIN_M = 0.55;
/**
 * The simulation tracks a single point, but a horse is not a point: its body
 * spans part of the obstacle at the apex and its legs tuck. These two values
 * carry that back into a point-mass model, and they are the difference
 * between a jumpable course and one where only a galloping horse can clear
 * anything.
 */
export const HORSE_BODY_SPAN_M = 0.9;
export const JUMP_CLIP_TOLERANCE_M = 0.12;
/** Speed floor used in the jump geometry, so a slow horse can still jump. */
export const JUMP_MIN_GEOMETRY_SPEED = 4.5;
/** Vertical speed (downward) above which the landing counts as heavy. */
export const LANDING_HEAVY_VY = 9.6;

/**
 * Takeoff grading windows, in metres of error from the ideal takeoff point.
 * The ideal point scales with speed, these thresholds do not — so a faster
 * horse has a physically tighter window, which is the intended skill curve.
 */
export const JUMP_WINDOW_PERFECT_M = 0.45;
export const JUMP_WINDOW_GREAT_M = 1.05;
export const JUMP_WINDOW_GOOD_M = 1.9;
export const JUMP_WINDOW_EDGE_M = 3.2; // beyond GOOD but still an EARLY/LATE takeoff

/** Momentum multipliers applied on landing, by grade. */
export const JUMP_MOMENTUM = {
  PERFECT: 1.035,
  GREAT: 1.0,
  GOOD: 0.975,
  EARLY: 0.9,
  LATE: 0.88,
  MISSED: 0.55,
  REJECTED: 1.0,
} as const;

// ─── Stumble & recovery ──────────────────────────────────────────────────────

export const STUMBLE_TICKS_LIGHT = Math.round(0.45 * TICK_HZ);
export const STUMBLE_TICKS_HEAVY = Math.round(0.95 * TICK_HZ);
export const STUMBLE_SPEED_FACTOR_LIGHT = 0.72;
export const STUMBLE_SPEED_FACTOR_HEAVY = 0.42;
export const RECOVERY_TICKS = Math.round(0.6 * TICK_HZ);
/** During recovery the horse cannot reach full pace — but it is never stopped. */
export const RECOVERY_SPEED_CEILING_FACTOR = 0.82;
/** Only a collision above this speed into a solid obstacle is a severe hit. */
export const SEVERE_COLLISION_SPEED = 15.0;

// ─── Combo & scoring ─────────────────────────────────────────────────────────

export const COMBO_MAX_MULTIPLIER = 8;
export const SCORE_PER_METRE = 1.0;
export const SCORE_JUMP = {
  PERFECT: 500,
  GREAT: 300,
  GOOD: 150,
  EARLY: 40,
  LATE: 40,
  MISSED: 0,
  REJECTED: 0,
} as const;
export const SCORE_CHECKPOINT = 250;
export const SCORE_FINISH_POSITION = [3000, 2100, 1500, 1100, 800, 600, 450, 350];

// ─── Race flow ───────────────────────────────────────────────────────────────

export const COUNTDOWN_TICKS = Math.round(4.0 * TICK_HZ);
export const MIN_RACERS = 2;
export const MAX_RACERS = 8;
export const MAX_SPECTATORS = 200;
/**
 * After the winner crosses, the rest of the field gets this long to finish.
 *
 * Tuned from an eight-rider field rather than from a round number: a mixed
 * group of visitors spreads 40–50 s across a championship-length course, and
 * anyone still running when this expires is placed without a completed time
 * and recorded unranked. At 20 s that cut off five of eight riders — most of
 * the field finishing "did not finish" is a bad result for a public event.
 * At 45 s the room is still bounded (worst case: winner + 45 s) and almost
 * everyone gets a real time.
 */
export const POST_WINNER_GRACE_TICKS = Math.round(45 * TICK_HZ);
/** Absolute ceiling so a stalled room always terminates. */
export const RACE_TIMEOUT_TICKS = Math.round(8 * 60 * TICK_HZ);
export const RESULTS_HOLD_MS = 25_000;

// ─── Client-side smoothing (never affects authoritative state) ───────────────

/** Prediction error under this is blended away; above it we snap. */
export const RECONCILE_SOFT_ERROR_M = 0.06;
export const RECONCILE_HARD_ERROR_M = 6.0;
/** Fraction of remaining error removed per frame while blending. */
export const RECONCILE_BLEND_RATE = 0.16;
/** Remote horses are rendered this far in the past so interpolation has data. */
export const INTERPOLATION_DELAY_MS = 110;
export const INTERPOLATION_BUFFER_MAX = 32;

// ─── Room / identity ─────────────────────────────────────────────────────────

export const ROOM_CODE_LENGTH = 5;
/** Ambiguous glyphs (0/O, 1/I/L) removed: operators read these aloud at events. */
export const ROOM_CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
export const JOIN_TOKEN_TTL_MS = 10 * 60_000;
export const RECONNECT_TOKEN_TTL_MS = 30 * 60_000;
export const HOST_SESSION_TTL_MS = 12 * 60 * 60_000;
export const DISPLAY_NAME_MAX = 14;
export const DISPLAY_NAME_MIN = 2;
