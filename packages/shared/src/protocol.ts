/**
 * Wire protocol.
 *
 * One rule governs the whole design: **clients send intentions, servers send
 * facts.** There is no client message that carries a position, a speed, a
 * score, a jump result or a race time. If you find yourself adding one, the
 * feature belongs on the server instead.
 *
 * Validators are hand-written rather than schema-library based so the mobile
 * controller bundle stays small — it ships this file and almost nothing else.
 */

import { DISPLAY_NAME_MAX, DISPLAY_NAME_MIN } from './constants.js';
import type {
  Course,
  GameMode,
  InputIntent,
  InputKind,
  Locale,
  ParticipantRole,
  RoomInfo,
  RoomPhase,
  Snapshot,
  StageId,
} from './types.js';
import type { SimEvent } from './simulation.js';

/** Bumped on any breaking change to the messages below. */
export const PROTOCOL_VERSION = 3;

// ─── Client → Server ─────────────────────────────────────────────────────────

export interface ClientHello {
  t: 'hello';
  protocolVersion: number;
  role: ParticipantRole;
  /** Room code typed by the player, or embedded in the QR link. */
  code: string;
  /** One-time join token from the QR payload. Required for racer seats. */
  joinToken?: string;
  /** Returned by a previous `welcome`; lets a dropped racer reclaim its seat. */
  reconnectToken?: string;
  /** Host/admin session token. Required for the `host` role. */
  hostToken?: string;
  name?: string;
  horseSkin?: string;
  region?: string;
  locale?: Locale;
  /** Requested seat; the server may assign a different one. */
  seat?: number;
}

export interface ClientInput {
  t: 'input';
  /** Batched intents, ascending by seq. Never carries results. */
  intents: InputIntent[];
}

export interface ClientReady {
  t: 'ready';
  ready: boolean;
}

export interface ClientPing {
  t: 'ping';
  /** Client-chosen id echoed back in `pong`. */
  id: number;
  /** Client clock at send time, used only for RTT display. */
  sent: number;
  /**
   * The client's own smoothed round-trip measurement, in ms. Shown on the
   * operator's diagnostics panel and the seat board, and used for nothing
   * else — it is trivially forgeable, so it must never feed scheduling,
   * simulation or fairness decisions.
   */
  rtt?: number;
}

export interface ClientLeave {
  t: 'leave';
}

/** Spectator influence: bounded, fair, and never able to target a player. */
export interface ClientSpectatorVote {
  t: 'spectator_vote';
  /** Poll the vote belongs to. Stale polls are ignored. */
  pollId: string;
  option: string;
}

export type HostCommand =
  | { cmd: 'set_stage'; stageId: StageId }
  | { cmd: 'set_mode'; mode: GameMode }
  | { cmd: 'set_seats'; seats: number }
  | { cmd: 'set_joins_open'; open: boolean }
  | { cmd: 'start_countdown' }
  | { cmd: 'pause' }
  | { cmd: 'resume' }
  | { cmd: 'restart' }
  | { cmd: 'kick'; playerId: string }
  | { cmd: 'free_seat'; seat: number }
  | { cmd: 'skip_stage' }
  | { cmd: 'advance_tournament' }
  | { cmd: 'broadcast'; message: string }
  | { cmd: 'clear_message' }
  | { cmd: 'rotate_join_token' }
  | { cmd: 'open_poll'; question: string; options: string[]; durationMs: number }
  | { cmd: 'close_poll' }
  | { cmd: 'export_results' }
  | { cmd: 'diagnostics' };

export interface ClientHostCommand {
  t: 'host';
  command: HostCommand;
}

export type ClientMessage =
  | ClientHello
  | ClientInput
  | ClientReady
  | ClientPing
  | ClientLeave
  | ClientSpectatorVote
  | ClientHostCommand;

// ─── Server → Client ─────────────────────────────────────────────────────────

export interface ServerWelcome {
  t: 'welcome';
  protocolVersion: number;
  playerId: string;
  role: ParticipantRole;
  seat: number;
  room: RoomInfo;
  /** The course every racer in this match shares, byte for byte. */
  course: Course;
  /** Presented to reclaim this seat after a disconnect. Keep it private. */
  reconnectToken: string;
  /** Server tick at the moment of sending, for clock alignment. */
  tick: number;
  /** Server wall-clock, for skew estimation only — never for simulation. */
  serverTime: number;
}

export interface ServerRoom {
  t: 'room';
  room: RoomInfo;
}

export interface ServerPhase {
  t: 'phase';
  phase: RoomPhase;
  countdownTicks: number;
  tick: number;
}

export interface ServerSnapshot {
  t: 'snap';
  s: Snapshot;
}

export interface ServerEvents {
  t: 'events';
  events: SimEvent[];
}

export interface ServerResultEntry {
  playerId: string;
  name: string;
  region: string;
  position: number;
  raceTimeMs: number;
  score: number;
  perfectJumps: number;
  jumpAccuracy: number;
  bestCombo: number;
  penalties: number;
  maxSpeed: number;
  avgCadence: number;
  validated: boolean;
}

export interface ServerResults {
  t: 'results';
  raceId: string;
  stageId: StageId;
  mode: GameMode;
  entries: ServerResultEntry[];
  /** Highlight clips the display can replay, keyed by event tick. */
  highlights: { playerId: string; tick: number; kind: string }[];
  tournament: TournamentSnapshot | null;
}

export interface TournamentSnapshot {
  tournamentId: string;
  round: 'heats' | 'semifinals' | 'final' | 'complete';
  heatIndex: number;
  heatCount: number;
  /** Ordered standings, best first. */
  standings: {
    playerId: string;
    name: string;
    region: string;
    points: number;
    bestTimeMs: number;
    qualified: boolean;
    eliminated: boolean;
  }[];
  championId: string | null;
}

export interface ServerPong {
  t: 'pong';
  id: number;
  sent: number;
  /** Server wall-clock at the moment of reply. */
  serverTime: number;
  tick: number;
}

export interface ServerError {
  t: 'error';
  code:
    | 'bad_protocol'
    | 'bad_message'
    | 'room_full'
    | 'room_closed'
    | 'joins_locked'
    | 'invalid_token'
    | 'invalid_name'
    | 'not_authorised'
    | 'rate_limited'
    | 'seat_taken'
    | 'race_in_progress'
    | 'internal';
  message: { ar: string; en: string };
  /** True when the client may retry after correcting the request. */
  retryable: boolean;
}

export interface ServerKicked {
  t: 'kicked';
  reason: { ar: string; en: string };
}

export interface ServerPoll {
  t: 'poll';
  pollId: string;
  question: string;
  options: { id: string; label: string; votes: number }[];
  endsAt: number;
  closed: boolean;
}

export interface ServerDiagnostics {
  t: 'diagnostics';
  roomId: string;
  tick: number;
  connections: {
    playerId: string;
    role: ParticipantRole;
    seat: number;
    ping: number;
    lastInputAgeMs: number;
    droppedInputs: number;
    rateLimited: number;
    connected: boolean;
  }[];
  /** Wall-clock ms the last simulation batch took; watch for >8 ms. */
  simCostMs: number;
  droppedSnapshots: number;
}

export type ServerMessage =
  | ServerWelcome
  | ServerRoom
  | ServerPhase
  | ServerSnapshot
  | ServerEvents
  | ServerResults
  | ServerPong
  | ServerError
  | ServerKicked
  | ServerPoll
  | ServerDiagnostics;

// ─── Validation ──────────────────────────────────────────────────────────────

const INPUT_KINDS: ReadonlySet<string> = new Set<InputKind>([
  'cadence_left',
  'cadence_right',
  'jump',
  'boost_start',
  'boost_end',
  'rein_start',
  'rein_end',
]);

const ROLES: ReadonlySet<string> = new Set<ParticipantRole>([
  'racer',
  'spectator',
  'display',
  'host',
]);

/** Largest input batch accepted in one message. */
export const MAX_INTENTS_PER_MESSAGE = 24;
/** Largest client frame accepted, in bytes. */
export const MAX_CLIENT_FRAME_BYTES = 4096;

export type ValidationResult<T> = { ok: true; value: T } | { ok: false; reason: string };

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isFiniteInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && Number.isInteger(v);
}

/**
 * Display names are shown on a large public screen, so they are validated
 * strictly: length-bounded, no control characters, no bidirectional override
 * marks (which can be used to visually spoof another player's name), and
 * collapsed whitespace.
 */
export function sanitiseName(raw: unknown): ValidationResult<string> {
  if (typeof raw !== 'string') return { ok: false, reason: 'name_not_string' };
  const stripped = raw
    // C0/C1 control characters and the bidi override block.
    .replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (stripped.length < DISPLAY_NAME_MIN) return { ok: false, reason: 'name_too_short' };
  return { ok: true, value: stripped.slice(0, DISPLAY_NAME_MAX) };
}

export function validateIntent(raw: unknown): ValidationResult<InputIntent> {
  if (!isObject(raw)) return { ok: false, reason: 'intent_not_object' };
  if (!isFiniteInt(raw.seq) || raw.seq < 0 || raw.seq > 2 ** 31)
    return { ok: false, reason: 'bad_seq' };
  if (!isFiniteInt(raw.tick) || raw.tick < 0 || raw.tick > 2 ** 31)
    return { ok: false, reason: 'bad_tick' };
  if (typeof raw.kind !== 'string' || !INPUT_KINDS.has(raw.kind))
    return { ok: false, reason: 'bad_kind' };
  return { ok: true, value: { seq: raw.seq, tick: raw.tick, kind: raw.kind as InputKind } };
}

export function validateClientMessage(raw: unknown): ValidationResult<ClientMessage> {
  if (!isObject(raw)) return { ok: false, reason: 'not_object' };
  const t = raw.t;
  if (typeof t !== 'string') return { ok: false, reason: 'missing_type' };

  switch (t) {
    case 'hello': {
      if (!isFiniteInt(raw.protocolVersion)) return { ok: false, reason: 'bad_protocol_version' };
      if (typeof raw.role !== 'string' || !ROLES.has(raw.role))
        return { ok: false, reason: 'bad_role' };
      if (typeof raw.code !== 'string' || raw.code.length > 16)
        return { ok: false, reason: 'bad_code' };
      const hello: ClientHello = {
        t: 'hello',
        protocolVersion: raw.protocolVersion,
        role: raw.role as ParticipantRole,
        code: raw.code.toUpperCase(),
      };
      if (typeof raw.joinToken === 'string' && raw.joinToken.length <= 256)
        hello.joinToken = raw.joinToken;
      if (typeof raw.reconnectToken === 'string' && raw.reconnectToken.length <= 512)
        hello.reconnectToken = raw.reconnectToken;
      if (typeof raw.hostToken === 'string' && raw.hostToken.length <= 512)
        hello.hostToken = raw.hostToken;
      if (typeof raw.name === 'string') {
        const name = sanitiseName(raw.name);
        if (!name.ok) return { ok: false, reason: name.reason };
        hello.name = name.value;
      }
      if (typeof raw.horseSkin === 'string' && raw.horseSkin.length <= 32)
        hello.horseSkin = raw.horseSkin;
      if (typeof raw.region === 'string' && raw.region.length <= 32) hello.region = raw.region;
      if (raw.locale === 'ar' || raw.locale === 'en') hello.locale = raw.locale;
      if (isFiniteInt(raw.seat) && raw.seat >= 0 && raw.seat < 32) hello.seat = raw.seat;
      return { ok: true, value: hello };
    }

    case 'input': {
      if (!Array.isArray(raw.intents)) return { ok: false, reason: 'intents_not_array' };
      if (raw.intents.length === 0) return { ok: false, reason: 'intents_empty' };
      if (raw.intents.length > MAX_INTENTS_PER_MESSAGE)
        return { ok: false, reason: 'intents_too_many' };
      const intents: InputIntent[] = [];
      for (const item of raw.intents) {
        const result = validateIntent(item);
        if (!result.ok) return { ok: false, reason: result.reason };
        intents.push(result.value);
      }
      return { ok: true, value: { t: 'input', intents } };
    }

    case 'ready':
      if (typeof raw.ready !== 'boolean') return { ok: false, reason: 'bad_ready' };
      return { ok: true, value: { t: 'ready', ready: raw.ready } };

    case 'ping': {
      if (!isFiniteInt(raw.id)) return { ok: false, reason: 'bad_ping_id' };
      if (typeof raw.sent !== 'number' || !Number.isFinite(raw.sent))
        return { ok: false, reason: 'bad_ping_sent' };
      const ping: ClientPing = { t: 'ping', id: raw.id, sent: raw.sent };
      // Junk in the optional diagnostic field is dropped rather than failing
      // the ping — losing liveness over a malformed diagnostic is backwards.
      if (typeof raw.rtt === 'number' && Number.isFinite(raw.rtt) && raw.rtt >= 0) {
        ping.rtt = Math.min(Math.round(raw.rtt), 60_000);
      }
      return { ok: true, value: ping };
    }

    case 'leave':
      return { ok: true, value: { t: 'leave' } };

    case 'spectator_vote': {
      if (typeof raw.pollId !== 'string' || raw.pollId.length > 64)
        return { ok: false, reason: 'bad_poll_id' };
      if (typeof raw.option !== 'string' || raw.option.length > 64)
        return { ok: false, reason: 'bad_option' };
      return { ok: true, value: { t: 'spectator_vote', pollId: raw.pollId, option: raw.option } };
    }

    case 'host': {
      const command = validateHostCommand(raw.command);
      if (!command.ok) return { ok: false, reason: command.reason };
      return { ok: true, value: { t: 'host', command: command.value } };
    }

    default:
      return { ok: false, reason: `unknown_type:${t.slice(0, 24)}` };
  }
}

export function validateHostCommand(raw: unknown): ValidationResult<HostCommand> {
  if (!isObject(raw)) return { ok: false, reason: 'command_not_object' };
  const cmd = raw.cmd;
  if (typeof cmd !== 'string') return { ok: false, reason: 'missing_cmd' };

  switch (cmd) {
    case 'set_stage':
      if (typeof raw.stageId !== 'string') return { ok: false, reason: 'bad_stage' };
      return { ok: true, value: { cmd: 'set_stage', stageId: raw.stageId as StageId } };
    case 'set_mode':
      if (typeof raw.mode !== 'string') return { ok: false, reason: 'bad_mode' };
      return { ok: true, value: { cmd: 'set_mode', mode: raw.mode as GameMode } };
    case 'set_seats':
      if (!isFiniteInt(raw.seats)) return { ok: false, reason: 'bad_seats' };
      return { ok: true, value: { cmd: 'set_seats', seats: raw.seats } };
    case 'set_joins_open':
      if (typeof raw.open !== 'boolean') return { ok: false, reason: 'bad_open' };
      return { ok: true, value: { cmd: 'set_joins_open', open: raw.open } };
    case 'kick':
      if (typeof raw.playerId !== 'string' || raw.playerId.length > 64)
        return { ok: false, reason: 'bad_player_id' };
      return { ok: true, value: { cmd: 'kick', playerId: raw.playerId } };
    case 'free_seat':
      if (!isFiniteInt(raw.seat)) return { ok: false, reason: 'bad_seat' };
      return { ok: true, value: { cmd: 'free_seat', seat: raw.seat } };
    case 'broadcast': {
      if (typeof raw.message !== 'string') return { ok: false, reason: 'bad_message' };
      const message = raw.message
        .replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
        .trim()
        .slice(0, 160);
      if (!message) return { ok: false, reason: 'empty_message' };
      return { ok: true, value: { cmd: 'broadcast', message } };
    }
    case 'open_poll': {
      if (typeof raw.question !== 'string' || raw.question.length > 120)
        return { ok: false, reason: 'bad_question' };
      if (!Array.isArray(raw.options) || raw.options.length < 2 || raw.options.length > 4)
        return { ok: false, reason: 'bad_options' };
      const options: string[] = [];
      for (const o of raw.options) {
        if (typeof o !== 'string' || o.length > 48) return { ok: false, reason: 'bad_option' };
        options.push(o);
      }
      const durationMs =
        isFiniteInt(raw.durationMs) && raw.durationMs > 3000 && raw.durationMs <= 120_000
          ? raw.durationMs
          : 20_000;
      return {
        ok: true,
        value: { cmd: 'open_poll', question: raw.question, options, durationMs },
      };
    }
    case 'start_countdown':
    case 'pause':
    case 'resume':
    case 'restart':
    case 'skip_stage':
    case 'advance_tournament':
    case 'clear_message':
    case 'rotate_join_token':
    case 'close_poll':
    case 'export_results':
    case 'diagnostics':
      return { ok: true, value: { cmd } as HostCommand };
    default:
      return { ok: false, reason: `unknown_cmd:${cmd.slice(0, 24)}` };
  }
}

// ─── Error helpers ───────────────────────────────────────────────────────────

const ERROR_TEXT: Record<ServerError['code'], { ar: string; en: string }> = {
  bad_protocol: {
    ar: 'إصدار اللعبة لديك غير متوافق. حدّث الصفحة.',
    en: 'Your game version is out of date. Please refresh.',
  },
  bad_message: { ar: 'رسالة غير صالحة.', en: 'Invalid message.' },
  room_full: { ar: 'الغرفة ممتلئة. يمكنك المشاهدة.', en: 'The room is full. You can spectate.' },
  room_closed: { ar: 'انتهت هذه الجلسة.', en: 'This session has ended.' },
  joins_locked: { ar: 'الانضمام مغلق حالياً.', en: 'Joining is currently locked.' },
  invalid_token: { ar: 'رمز الدخول غير صالح أو منتهي.', en: 'Invalid or expired join token.' },
  invalid_name: { ar: 'الاسم غير صالح.', en: 'That name is not valid.' },
  not_authorised: { ar: 'غير مصرّح.', en: 'Not authorised.' },
  rate_limited: { ar: 'إدخال سريع جداً. تمهّل قليلاً.', en: 'Too many inputs. Slow down.' },
  seat_taken: { ar: 'هذا المقعد محجوز.', en: 'That seat is taken.' },
  race_in_progress: { ar: 'السباق جارٍ. انتظر الجولة القادمة.', en: 'A race is in progress.' },
  internal: { ar: 'حدث خطأ. جارٍ إعادة المحاولة.', en: 'Something went wrong. Retrying.' },
};

export function serverError(code: ServerError['code'], retryable = false): ServerError {
  return { t: 'error', code, message: ERROR_TEXT[code], retryable };
}
