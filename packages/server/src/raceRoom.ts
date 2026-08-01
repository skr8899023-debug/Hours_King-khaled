/**
 * RaceRoom — the authoritative race room.
 *
 * One Durable Object instance per room code. It owns the simulation, the
 * seats, the tournament bracket and the record of what happened. Clients hold
 * WebSockets to it and send *intentions*; everything that decides an outcome
 * — speed, energy, takeoff timing, collisions, finish order, race time,
 * score — is computed here and only here.
 *
 * A note on WebSocket hibernation: this object deliberately uses the standard
 * accept() API rather than the hibernation API. A race room is either running
 * a 60 Hz simulation or holding a lobby that a display is watching live, so
 * it is never idle long enough for hibernation to pay for itself, and the
 * in-memory simulation state would have to be serialised on every eviction.
 */

import {
  COUNTDOWN_TICKS,
  CONNECTION_DROP_MS,
  CONNECTION_WARN_MS,
  HEARTBEAT_INTERVAL_MS,
  JOIN_TOKEN_TTL_MS,
  MAX_CLIENT_FRAME_BYTES,
  MAX_RACERS,
  MAX_SPECTATORS,
  POST_WINNER_GRACE_TICKS,
  PROTOCOL_VERSION,
  RACE_TIMEOUT_TICKS,
  RECONNECT_GRACE_MS,
  RECONNECT_TOKEN_TTL_MS,
  RESULTS_HOLD_MS,
  SIM_VERSION,
  SNAPSHOT_INTERVAL_TICKS,
  TICK_HZ,
  TICK_MS,
  averageCadence,
  buildCourse,
  computePositions,
  createContext,
  createRaceState,
  createRacer,
  createTournament,
  encodeHorseState,
  finishRacer,
  formatRaceTime,
  getMode,
  getStage,
  heatLabel,
  isGameMode,
  isStageId,
  jumpAccuracy,
  makeSeed,
  recordRace,
  sanitiseName,
  serverError,
  snapshotTournament,
  stepRace,
  validateClientMessage,
  validateResult,
  currentHeat,
  standings,
  nextStage,
  type ClientMessage,
  type Course,
  type GameMode,
  type HostCommand,
  type InputIntent,
  type Locale,
  type ParticipantRole,
  type RaceResultRow,
  type RaceState,
  type RacerSnapshot,
  type RoomInfo,
  type RoomPhase,
  type SeatInfo,
  type ServerMessage,
  type ServerResultEntry,
  type SimContext,
  type SimEvent,
  type StageId,
  type TournamentState,
} from '@riders/shared';

import { mintJoinToken, mintReconnectToken, verifyToken } from './auth.js';
import { insertRace, insertResults, logOperatorAction, saveTournament } from './db.js';
import type { Env } from './env.js';
import { requireSigningSecret } from './env.js';
import { generatePlayerId, generateRaceId, generateTournamentId } from './ids.js';
import { InputGate } from './ratelimit.js';

/**
 * Ticks simulated per timer fire. Matching the snapshot interval means every
 * batch emits exactly one snapshot, so the 20 Hz broadcast rate falls out of
 * the loop structure instead of needing its own accounting.
 */
const BATCH_TICKS = SNAPSHOT_INTERVAL_TICKS;
const BATCH_MS = Math.round(TICK_MS * BATCH_TICKS);
/** Never simulate more than this many ticks in one catch-up burst. */
const MAX_CATCHUP_TICKS = BATCH_TICKS * 4;

interface Session {
  id: string;
  ws: WebSocket;
  role: ParticipantRole;
  seat: number;
  locale: Locale;
  gate: InputGate;
  ping: number;
  lastSeen: number;
  /** Set once the hello handshake has succeeded. */
  authenticated: boolean;
}

interface Seat {
  seat: number;
  playerId: string | null;
  name: string;
  region: string;
  horseSkin: string;
  locale: Locale;
  ready: boolean;
  connected: boolean;
  /** Epoch ms until which a disconnected racer's seat is held for them. */
  heldUntil: number;
  disconnectCount: number;
  ping: number;
}

interface Poll {
  pollId: string;
  question: string;
  options: { id: string; label: string; votes: number }[];
  endsAt: number;
  closed: boolean;
  /** One vote per spectator connection. */
  voted: Set<string>;
}

interface RoomConfig {
  code: string;
  stageId: StageId;
  mode: GameMode;
  seatCount: number;
  joinsOpen: boolean;
  isPrivate: boolean;
  /** Bumped on every race so each heat gets a fresh, shared course seed. */
  heat: number;
  message: string | null;
  createdAt: number;
}

export class RaceRoom implements DurableObject {
  private readonly sessions = new Map<WebSocket, Session>();
  private readonly seats: Seat[] = [];
  /** Scheduled intents, keyed by player then by the tick they land on. */
  private readonly inputQueue = new Map<string, Map<number, InputIntent[]>>();
  /** Join-token nonces already spent — a QR scan is good for one seat. */
  private readonly usedJoinNonces = new Set<string>();

  private config: RoomConfig = {
    code: '',
    stageId: 'taif',
    mode: 'live_race',
    seatCount: MAX_RACERS,
    joinsOpen: true,
    isPrivate: false,
    heat: 0,
    message: null,
    createdAt: Date.now(),
  };

  private race: RaceState = createRaceState();
  private course: Course | null = null;
  private ctx: SimContext | null = null;
  private tournament: TournamentState | null = null;
  private poll: Poll | null = null;

  private raceId: string | null = null;
  private raceStartedAt = 0;
  private paused = false;
  private loaded = false;

  private tickTimer: ReturnType<typeof setTimeout> | null = null;
  private lastTickAt = 0;
  /** Wall-clock anchor for tick 0 of the current race. */
  private raceClockStart = 0;
  private lastSnapshotTick = -1;
  private pendingEvents: SimEvent[] = [];
  private simCostMs = 0;
  private droppedSnapshots = 0;
  private resultsTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly state: DurableObjectState,
    private readonly env: Env,
  ) {}

  // ─── Entry point ───────────────────────────────────────────────────────────

  async fetch(request: Request): Promise<Response> {
    await this.load();
    const url = new URL(request.url);

    if (url.pathname.endsWith('/ws')) return this.handleUpgrade(request, url);
    if (url.pathname.endsWith('/info')) return this.jsonResponse(this.roomInfo());
    if (url.pathname.endsWith('/configure')) return this.handleConfigure(request);
    if (url.pathname.endsWith('/join-token')) return this.handleMintJoinToken(url);
    if (url.pathname.endsWith('/diagnostics')) return this.jsonResponse(this.diagnostics());

    return new Response('Not found', { status: 404 });
  }

  /** Restore configuration after an eviction. Simulation state is not durable
   *  by design: a race in flight cannot survive an eviction, and pretending
   *  otherwise would produce a subtly wrong race rather than an honest reset. */
  private async load(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;

    const stored = await this.state.storage.get<RoomConfig>('config');
    if (stored) this.config = { ...this.config, ...stored };

    const seats = await this.state.storage.get<Seat[]>('seats');
    this.rebuildSeats(this.config.seatCount, seats);

    const tournament = await this.state.storage.get<TournamentState>('tournament');
    if (tournament) this.tournament = tournament;
  }

  private async persistConfig(): Promise<void> {
    await this.state.storage.put('config', this.config);
  }

  private async persistSeats(): Promise<void> {
    await this.state.storage.put('seats', this.seats);
  }

  // ─── HTTP surface (called by the Worker, never by a browser directly) ──────

  private async handleConfigure(request: Request): Promise<Response> {
    if (request.method !== 'POST') return new Response('Method not allowed', { status: 405 });
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body) return new Response('Bad request', { status: 400 });

    if (typeof body.code === 'string') this.config.code = body.code.toUpperCase();
    if (isStageId(body.stageId)) this.config.stageId = body.stageId;
    if (isGameMode(body.mode)) this.config.mode = body.mode;
    if (typeof body.seatCount === 'number') {
      this.setSeatCount(body.seatCount);
    }
    if (typeof body.isPrivate === 'boolean') this.config.isPrivate = body.isPrivate;
    if (typeof body.joinsOpen === 'boolean') this.config.joinsOpen = body.joinsOpen;

    await this.persistConfig();
    await this.persistSeats();
    this.broadcastRoom();
    return this.jsonResponse(this.roomInfo());
  }

  private async handleMintJoinToken(url: URL): Promise<Response> {
    const secret = requireSigningSecret(this.env);
    const { token } = await mintJoinToken(secret, this.roomId(), JOIN_TOKEN_TTL_MS);
    return this.jsonResponse({
      token,
      code: this.config.code,
      expiresAt: Date.now() + JOIN_TOKEN_TTL_MS,
      joinUrl: `${url.searchParams.get('publicUrl') ?? ''}/join?code=${this.config.code}&k=${token}`,
    });
  }

  private async handleUpgrade(request: Request, url: URL): Promise<Response> {
    if (request.headers.get('Upgrade') !== 'websocket') {
      return new Response('Expected WebSocket upgrade', { status: 426 });
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    server.accept();

    const session: Session = {
      id: '',
      ws: server,
      role: 'spectator',
      seat: -1,
      locale: (url.searchParams.get('locale') as Locale) ?? 'ar',
      gate: new InputGate(),
      ping: -1,
      lastSeen: Date.now(),
      authenticated: false,
    };
    this.sessions.set(server, session);

    server.addEventListener('message', (event) => {
      void this.onMessage(session, event.data);
    });
    server.addEventListener('close', () => this.onClose(session));
    server.addEventListener('error', () => this.onClose(session));

    // A connection that never says hello is dropped rather than held open.
    setTimeout(() => {
      if (!session.authenticated) this.closeSession(session, 1008, 'handshake timeout');
    }, 10_000);

    this.ensureHeartbeat();
    return new Response(null, { status: 101, webSocket: client });
  }

  // ─── Message handling ──────────────────────────────────────────────────────

  private async onMessage(session: Session, data: unknown): Promise<void> {
    session.lastSeen = Date.now();

    if (typeof data !== 'string') {
      // Binary frames are not part of the protocol; refusing them keeps the
      // parser surface to exactly one format.
      this.send(session, serverError('bad_message'));
      return;
    }
    if (data.length > MAX_CLIENT_FRAME_BYTES) {
      this.send(session, serverError('bad_message'));
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(data);
    } catch {
      this.send(session, serverError('bad_message'));
      return;
    }

    const result = validateClientMessage(parsed);
    if (!result.ok) {
      this.send(session, serverError('bad_message'));
      return;
    }

    const message = result.value;
    if (!session.authenticated && message.t !== 'hello') {
      this.send(session, serverError('not_authorised'));
      return;
    }

    switch (message.t) {
      case 'hello':
        await this.handleHello(session, message);
        break;
      case 'input':
        this.handleInput(session, message.intents);
        break;
      case 'ready':
        this.handleReady(session, message.ready);
        break;
      case 'ping':
        // The client's self-measured RTT feeds the operator's diagnostics
        // panel and the seat board, and nothing else — it is forgeable, so
        // it must never influence scheduling or the simulation.
        if (typeof message.rtt === 'number') {
          session.ping = message.rtt;
          if (session.role === 'racer') {
            const seat = this.seats[session.seat];
            if (seat && seat.playerId === session.id) seat.ping = message.rtt;
          }
        }
        this.send(session, {
          t: 'pong',
          id: message.id,
          sent: message.sent,
          serverTime: Date.now(),
          tick: this.race.tick,
        });
        break;
      case 'leave':
        this.closeSession(session, 1000, 'left');
        break;
      case 'spectator_vote':
        this.handleVote(session, message.pollId, message.option);
        break;
      case 'host':
        await this.handleHostCommand(session, message.command);
        break;
    }
  }

  private async handleHello(session: Session, hello: ClientMessage & { t: 'hello' }): Promise<void> {
    if (hello.protocolVersion !== PROTOCOL_VERSION) {
      this.send(session, serverError('bad_protocol'));
      this.closeSession(session, 1002, 'protocol mismatch');
      return;
    }

    const secret = requireSigningSecret(this.env);
    session.locale = hello.locale ?? session.locale;

    // ── Host / admin ───────────────────────────────────────────────────────
    if (hello.role === 'host') {
      const payload = hello.hostToken ? await verifyToken(secret, hello.hostToken) : null;
      if (!payload || (payload.k !== 'host' && payload.k !== 'admin')) {
        this.send(session, serverError('not_authorised'));
        this.closeSession(session, 1008, 'not authorised');
        return;
      }
      session.role = 'host';
      session.id = 'host';
      session.authenticated = true;
      this.sendWelcome(session, '');
      return;
    }

    // ── Display ────────────────────────────────────────────────────────────
    if (hello.role === 'display') {
      session.role = 'display';
      session.id = `display_${Math.random().toString(36).slice(2, 8)}`;
      session.authenticated = true;
      this.sendWelcome(session, '');
      return;
    }

    // ── Reconnecting racer ─────────────────────────────────────────────────
    if (hello.reconnectToken) {
      const payload = await verifyToken(secret, hello.reconnectToken);
      if (payload && payload.k === 'reconnect' && payload.room === this.roomId() && payload.pid) {
        const seat = this.seats.find((s) => s.playerId === payload.pid);
        if (seat) {
          await this.attachToSeat(session, seat, { reconnect: true });
          return;
        }
      }
      // A stale reconnect token is not an error worth blocking on — fall
      // through and let them join as a new racer if a seat is free.
    }

    // ── Spectator ──────────────────────────────────────────────────────────
    if (hello.role === 'spectator') {
      const spectators = this.countSpectators();
      if (spectators >= MAX_SPECTATORS) {
        this.send(session, serverError('room_full'));
        this.closeSession(session, 1013, 'spectator limit');
        return;
      }
      session.role = 'spectator';
      session.id = generatePlayerId();
      session.authenticated = true;
      this.sendWelcome(session, '');
      this.broadcastRoom();
      return;
    }

    // ── New racer ──────────────────────────────────────────────────────────
    if (!this.config.joinsOpen) {
      this.send(session, serverError('joins_locked'));
      this.closeSession(session, 1013, 'joins locked');
      return;
    }

    // The QR join token is single-use: one scan buys exactly one seat.
    const payload = hello.joinToken ? await verifyToken(secret, hello.joinToken) : null;
    if (!payload || payload.k !== 'join' || payload.room !== this.roomId()) {
      this.send(session, serverError('invalid_token'));
      this.closeSession(session, 1008, 'invalid join token');
      return;
    }
    if (this.usedJoinNonces.has(payload.n)) {
      this.send(session, serverError('invalid_token'));
      this.closeSession(session, 1008, 'join token already used');
      return;
    }

    const name = sanitiseName(hello.name ?? '');
    if (!name.ok) {
      this.send(session, serverError('invalid_name'));
      this.closeSession(session, 1008, 'invalid name');
      return;
    }

    const seat = this.findFreeSeat(hello.seat);
    if (!seat) {
      this.send(session, serverError('room_full'));
      this.closeSession(session, 1013, 'room full');
      return;
    }

    // A race already running cannot take a new starter — the course would be
    // unfair and the finish order meaningless. They spectate until it ends.
    if (this.race.phase === 'racing' || this.race.phase === 'countdown') {
      this.send(session, serverError('race_in_progress'));
      session.role = 'spectator';
      session.id = generatePlayerId();
      session.authenticated = true;
      this.sendWelcome(session, '');
      return;
    }

    this.usedJoinNonces.add(payload.n);
    if (this.usedJoinNonces.size > 2000) this.usedJoinNonces.clear();

    seat.playerId = generatePlayerId();
    seat.name = name.value;
    seat.region = hello.region ?? '';
    seat.horseSkin = hello.horseSkin ?? 'kuhaylan';
    seat.locale = hello.locale ?? 'ar';
    seat.ready = false;
    seat.heldUntil = 0;

    await this.attachToSeat(session, seat, { reconnect: false });
    await this.persistSeats();
  }

  private async attachToSeat(
    session: Session,
    seat: Seat,
    opts: { reconnect: boolean },
  ): Promise<void> {
    // Evict any older connection still holding this seat, so a reconnect
    // cannot end up with two live sockets feeding one horse.
    for (const [ws, other] of this.sessions) {
      if (other !== session && other.seat === seat.seat && other.role === 'racer') {
        this.sessions.delete(ws);
        try {
          ws.close(1000, 'replaced by reconnect');
        } catch {
          /* already gone */
        }
      }
    }

    session.role = 'racer';
    session.seat = seat.seat;
    session.id = seat.playerId ?? generatePlayerId();
    session.authenticated = true;
    session.gate.reset();
    seat.playerId = session.id;
    seat.connected = true;
    seat.heldUntil = 0;
    if (opts.reconnect) seat.disconnectCount++;

    const racer = this.race.racers[session.id];
    if (racer) {
      racer.connected = true;
      racer.disconnectCount = seat.disconnectCount;
    }

    const secret = requireSigningSecret(this.env);
    const reconnectToken = await mintReconnectToken(
      secret,
      this.roomId(),
      session.id,
      seat.seat,
      RECONNECT_TOKEN_TTL_MS,
    );

    this.sendWelcome(session, reconnectToken);
    this.broadcastRoom();
  }

  private sendWelcome(session: Session, reconnectToken: string): void {
    this.send(session, {
      t: 'welcome',
      protocolVersion: PROTOCOL_VERSION,
      playerId: session.id,
      role: session.role,
      seat: session.seat,
      room: this.roomInfo(),
      course: this.ensureCourse(),
      reconnectToken,
      tick: this.race.tick,
      serverTime: Date.now(),
    });
  }

  private handleInput(session: Session, intents: InputIntent[]): void {
    if (session.role !== 'racer' || !session.id) return;
    if (this.race.phase !== 'racing' && this.race.phase !== 'countdown') return;
    if (this.paused) return;

    const now = Date.now();
    let rateLimited = false;

    for (const intent of intents) {
      const verdict = session.gate.admit(intent.seq, intent.tick, this.race.tick, now);
      if (!verdict.accepted) {
        if (verdict.reason === 'rate_limited') rateLimited = true;
        continue;
      }
      this.enqueueIntent(session.id, verdict.scheduledTick, {
        seq: intent.seq,
        tick: verdict.scheduledTick,
        kind: intent.kind,
      });
    }

    if (rateLimited) this.send(session, serverError('rate_limited', true));
  }

  private enqueueIntent(playerId: string, tick: number, intent: InputIntent): void {
    let byTick = this.inputQueue.get(playerId);
    if (!byTick) {
      byTick = new Map();
      this.inputQueue.set(playerId, byTick);
    }
    const list = byTick.get(tick);
    if (list) list.push(intent);
    else byTick.set(tick, [intent]);
  }

  private handleReady(session: Session, ready: boolean): void {
    if (session.role !== 'racer') return;
    const seat = this.seats[session.seat];
    if (!seat) return;
    seat.ready = ready;
    this.broadcastRoom();
    void this.persistSeats();
  }

  private handleVote(session: Session, pollId: string, option: string): void {
    const poll = this.poll;
    if (!poll || poll.closed || poll.pollId !== pollId) return;
    if (Date.now() > poll.endsAt) return;
    // One vote per connection: the crowd is influence, not a raffle.
    if (poll.voted.has(session.id)) return;
    const choice = poll.options.find((o) => o.id === option);
    if (!choice) return;
    choice.votes++;
    poll.voted.add(session.id);
    this.broadcastPoll();
  }

  // ─── Host commands ─────────────────────────────────────────────────────────

  private async handleHostCommand(session: Session, command: HostCommand): Promise<void> {
    if (session.role !== 'host') {
      this.send(session, serverError('not_authorised'));
      return;
    }

    switch (command.cmd) {
      case 'set_stage':
        if (!isStageId(command.stageId)) return;
        if (this.race.phase === 'racing' || this.race.phase === 'countdown') return;
        this.config.stageId = command.stageId;
        this.course = null;
        this.ctx = null;
        break;

      case 'set_mode': {
        if (!isGameMode(command.mode)) return;
        if (this.race.phase === 'racing' || this.race.phase === 'countdown') return;
        this.config.mode = command.mode;
        const mode = getMode(command.mode);
        this.setSeatCount(Math.min(this.config.seatCount, mode.maxRacers));
        break;
      }

      case 'set_seats':
        if (this.race.phase === 'racing' || this.race.phase === 'countdown') return;
        this.setSeatCount(command.seats);
        break;

      case 'set_joins_open':
        this.config.joinsOpen = command.open;
        break;

      case 'start_countdown':
        this.startCountdown();
        break;

      case 'pause':
        // Pausing mid-race is for genuine venue emergencies. The clock stops
        // for everyone at the same tick, so the race stays comparable.
        this.paused = true;
        this.stopTickLoop();
        this.broadcastPhase();
        break;

      case 'resume':
        this.paused = false;
        if (this.race.phase === 'racing' || this.race.phase === 'countdown') this.startTickLoop();
        this.broadcastPhase();
        break;

      case 'restart':
        await this.resetToLobby({ keepReady: true });
        break;

      case 'kick': {
        const seat = this.seats.find((s) => s.playerId === command.playerId);
        if (seat) {
          this.kickSeat(seat, { ar: 'تمت إزالتك من الغرفة', en: 'You were removed from the room' });
          await this.audit(session, 'kick', command.playerId);
        }
        break;
      }

      case 'free_seat': {
        const seat = this.seats[command.seat];
        if (seat) {
          this.kickSeat(seat, { ar: 'تم تحرير مقعدك', en: 'Your seat was released' });
          await this.audit(session, 'free_seat', String(command.seat));
        }
        break;
      }

      case 'skip_stage':
        if (this.race.phase === 'racing' || this.race.phase === 'countdown') return;
        this.config.stageId = nextStage(this.config.stageId);
        this.course = null;
        this.ctx = null;
        break;

      case 'advance_tournament':
        await this.advanceTournament();
        break;

      case 'broadcast':
        this.config.message = command.message;
        break;

      case 'clear_message':
        this.config.message = null;
        break;

      case 'rotate_join_token':
        // Invalidating every outstanding QR is the recovery path when a code
        // has been photographed and shared beyond the queue.
        this.usedJoinNonces.clear();
        await this.audit(session, 'rotate_join_token', null);
        break;

      case 'open_poll':
        this.openPoll(command.question, command.options, command.durationMs);
        return;

      case 'close_poll':
        this.closePoll();
        return;

      case 'export_results':
        this.send(session, {
          t: 'diagnostics',
          roomId: this.roomId(),
          tick: this.race.tick,
          connections: this.diagnostics().connections,
          simCostMs: this.simCostMs,
          droppedSnapshots: this.droppedSnapshots,
        });
        return;

      case 'diagnostics':
        this.send(session, this.diagnostics());
        return;
    }

    await this.persistConfig();
    await this.persistSeats();
    this.broadcastRoom();
  }

  private async audit(session: Session, action: string, detail: string | null): Promise<void> {
    try {
      await logOperatorAction(this.env.DB, session.id || 'host', action, this.roomId(), detail);
    } catch {
      // An audit failure must never take a live race down with it.
    }
  }

  private kickSeat(seat: Seat, reason: { ar: string; en: string }): void {
    for (const [ws, other] of this.sessions) {
      if (other.seat === seat.seat && other.role === 'racer') {
        this.send(other, { t: 'kicked', reason });
        this.sessions.delete(ws);
        try {
          ws.close(1000, 'removed');
        } catch {
          /* already gone */
        }
      }
    }
    if (seat.playerId) delete this.race.racers[seat.playerId];
    this.clearSeat(seat);
  }

  // ─── Race lifecycle ────────────────────────────────────────────────────────

  private startCountdown(): void {
    if (this.race.phase === 'racing' || this.race.phase === 'countdown') return;

    const occupied = this.seats.filter((s) => s.playerId);
    const mode = getMode(this.config.mode);
    if (occupied.length < mode.minRacers) return;

    // Every racer in a heat shares one seed, so they share one course.
    this.config.heat++;
    const seed = makeSeed(this.config.code || 'ROOM', this.config.heat);
    this.course = buildCourse(this.config.stageId, seed);
    this.ctx = createContext(this.course, this.config.mode, {
      eliminationOnSevere: mode.eliminationOnSevere,
    });

    this.race = createRaceState();
    this.race.phase = 'countdown';
    this.race.countdownTicks = COUNTDOWN_TICKS;
    this.inputQueue.clear();

    occupied.forEach((seat, index) => {
      if (!seat.playerId) return;
      const racer = createRacer(seat.playerId, index);
      racer.connected = seat.connected;
      racer.disconnectCount = seat.disconnectCount;
      this.race.racers[seat.playerId] = racer;
    });

    this.raceId = generateRaceId();
    this.raceStartedAt = Date.now();
    this.paused = false;
    this.lastSnapshotTick = -1;

    for (const session of this.sessions.values()) session.gate.reset();

    // The course goes out before the countdown so every client has the whole
    // track loaded and can predict from tick zero.
    this.broadcastCourse();
    this.broadcastPhase();
    this.startTickLoop();
  }

  /**
   * The simulation loop.
   *
   * Ticks are simulated in fixed batches rather than from a wall-clock
   * accumulator, because the Workers runtime deliberately freezes `Date.now()`
   * between I/O operations: inside a purely computational timer callback the
   * clock does not advance, so an accumulator reads an elapsed time of zero
   * and the race crawls. A batch per timer fire is immune to that.
   *
   * The wall clock is still consulted, but only to *catch up* when it has
   * genuinely advanced — never to decide the baseline. That way an accurate
   * clock corrects timer drift, and a frozen one costs nothing.
   */
  private startTickLoop(): void {
    if (this.tickTimer) return;

    this.lastTickAt = Date.now();
    this.raceClockStart = Date.now();

    const loop = () => {
      this.tickTimer = null;

      const now = Date.now();
      const targetTick = Math.floor((now - this.raceClockStart) / TICK_MS);
      let steps = targetTick - this.race.tick;

      if (steps > MAX_CATCHUP_TICKS) {
        // The room stalled (eviction, GC pause, cold CPU). Catching up the
        // whole gap would fast-forward the race past everyone's inputs, so
        // the deficit is recorded and the clock is re-anchored instead.
        this.droppedSnapshots += steps - MAX_CATCHUP_TICKS;
        steps = MAX_CATCHUP_TICKS;
        this.raceClockStart = now - (this.race.tick + steps) * TICK_MS;
      }

      // Always run at least a full batch, so a frozen clock cannot stall the
      // race and every batch produces exactly one snapshot.
      steps = Math.max(steps, BATCH_TICKS);

      const started = Date.now();
      for (let i = 0; i < steps; i++) {
        this.simulateOneTick();
        if (this.race.phase !== 'racing' && this.race.phase !== 'countdown') break;
      }
      this.lastTickAt = Date.now();
      this.simCostMs = this.lastTickAt - started;

      if (!this.paused && (this.race.phase === 'racing' || this.race.phase === 'countdown')) {
        this.tickTimer = setTimeout(loop, BATCH_MS);
      }
    };

    this.tickTimer = setTimeout(loop, BATCH_MS);
  }

  private stopTickLoop(): void {
    if (this.tickTimer) {
      clearTimeout(this.tickTimer);
      this.tickTimer = null;
    }
  }

  private simulateOneTick(): void {
    const ctx = this.ctx;
    if (!ctx) return;

    const wasCountdown = this.race.phase === 'countdown';

    const { events, complete } = stepRace(this.race, ctx, (playerId, tick) =>
      this.takeIntents(playerId, tick),
    );

    if (events.length > 0) this.pendingEvents.push(...events);

    if (wasCountdown && this.race.phase === 'racing') this.broadcastPhase();

    // A finished winner does not freeze the race: the rest of the field gets
    // a grace period to cross the line, then the remaining places are
    // recorded so the podium and the leaderboard are complete.
    if (
      this.race.firstFinishTick >= 0 &&
      this.race.tick - this.race.firstFinishTick > POST_WINNER_GRACE_TICKS
    ) {
      this.forceFinishRemaining();
    }

    if (this.race.tick > RACE_TIMEOUT_TICKS) this.forceFinishRemaining();

    if (this.race.tick % SNAPSHOT_INTERVAL_TICKS === 0) this.broadcastSnapshot();

    if (complete || this.race.phase === 'results') {
      void this.completeRace();
    }
  }

  private takeIntents(playerId: string, tick: number): InputIntent[] {
    const byTick = this.inputQueue.get(playerId);
    if (!byTick) return [];
    const intents = byTick.get(tick);
    if (!intents) return [];
    byTick.delete(tick);
    return intents;
  }

  private forceFinishRemaining(): void {
    const events: SimEvent[] = [];
    for (const racer of Object.values(this.race.racers).sort((a, b) => b.x - a.x)) {
      if (!racer.finished && !racer.eliminated) finishRacer(this.race, racer, events);
    }
    if (events.length) this.pendingEvents.push(...events);
  }

  private async completeRace(): Promise<void> {
    if (this.race.phase === 'results') return;
    this.race.phase = 'results';
    this.stopTickLoop();
    this.flushEvents();
    this.broadcastPhase();

    const entries = this.buildResults();
    const tournamentSnapshot = await this.applyTournamentResults(entries);

    this.broadcast({
      t: 'results',
      raceId: this.raceId ?? '',
      stageId: this.config.stageId,
      mode: this.config.mode,
      entries,
      highlights: this.buildHighlights(),
      tournament: tournamentSnapshot,
    });

    await this.persistResults(entries);

    // Hold the podium on screen, then return the room to a lobby that is
    // ready for the next heat without an operator touching anything.
    if (this.resultsTimer) clearTimeout(this.resultsTimer);
    this.resultsTimer = setTimeout(() => {
      void this.resetToLobby({ keepReady: false });
    }, RESULTS_HOLD_MS);
  }

  private buildResults(): ServerResultEntry[] {
    const mode = getMode(this.config.mode);
    const racers = Object.values(this.race.racers).sort((a, b) => {
      if (a.finishPosition && b.finishPosition) return a.finishPosition - b.finishPosition;
      if (a.finishPosition) return -1;
      if (b.finishPosition) return 1;
      return b.x - a.x;
    });

    return racers.map((racer) => {
      const seat = this.seats.find((s) => s.playerId === racer.playerId);
      const raceTimeMs = racer.finishTick > 0 ? Math.round((racer.finishTick / TICK_HZ) * 1000) : 0;

      const verdict = validateResult(
        {
          raceId: this.raceId ?? '',
          roomId: this.roomId(),
          playerId: racer.playerId,
          playerName: seat?.name ?? 'Rider',
          region: seat?.region ?? '',
          stageId: this.config.stageId,
          mode: this.config.mode,
          finishPosition: racer.finishPosition,
          raceTimeMs,
          score: racer.score,
          perfectJumps: racer.perfectJumps,
          jumpsAttempted: racer.jumpsAttempted,
          jumpsCleared: racer.jumpsCleared,
          penalties: racer.penalties,
          maxSpeed: racer.maxSpeed,
          avgCadence: averageCadence(racer),
          bestCombo: racer.bestCombo,
          disconnectCount: racer.disconnectCount,
          seed: this.course?.seed ?? 0,
          simVersion: SIM_VERSION,
          tournamentId: this.tournament?.config.tournamentId ?? null,
          createdAt: Date.now(),
        },
        { ranked: mode.ranked, completed: racer.completed },
      );

      return {
        playerId: racer.playerId,
        name: seat?.name ?? 'Rider',
        region: seat?.region ?? '',
        position: racer.finishPosition,
        raceTimeMs,
        score: Math.round(racer.score),
        perfectJumps: racer.perfectJumps,
        jumpAccuracy: jumpAccuracy(racer),
        bestCombo: racer.bestCombo,
        penalties: racer.penalties,
        maxSpeed: racer.maxSpeed,
        avgCadence: averageCadence(racer),
        validated: verdict.validation === 'validated',
      };
    });
  }

  /** Moments the display can cut back to during the results sequence. */
  private buildHighlights(): { playerId: string; tick: number; kind: string }[] {
    const highlights: { playerId: string; tick: number; kind: string }[] = [];
    for (const event of this.recentEvents) {
      if (event.type === 'takeoff' && event.grade === 'PERFECT') {
        highlights.push({ playerId: event.playerId, tick: event.tick, kind: 'perfect_jump' });
      } else if (event.type === 'finish' && event.position === 1) {
        highlights.push({ playerId: event.playerId, tick: event.tick, kind: 'winning_finish' });
      }
    }
    // Keep the last few so the sequence stays short and ends on the winner.
    return highlights.slice(-6);
  }

  private recentEvents: SimEvent[] = [];

  private async persistResults(entries: ServerResultEntry[]): Promise<void> {
    if (!this.raceId || !this.course) return;
    const mode = getMode(this.config.mode);
    const now = Date.now();

    try {
      await insertRace(this.env.DB, {
        raceId: this.raceId,
        roomId: this.roomId(),
        roomCode: this.config.code,
        stageId: this.config.stageId,
        mode: this.config.mode,
        seed: this.course.seed,
        simVersion: SIM_VERSION,
        tournamentId: this.tournament?.config.tournamentId ?? null,
        heatLabel: this.tournament ? heatLabel(this.tournament).en : null,
        racerCount: entries.length,
        startedAt: this.raceStartedAt,
        finishedAt: now,
        eventName: this.env.EVENT_NAME ?? null,
      });

      const rows: RaceResultRow[] = entries.map((entry) => {
        const racer = this.race.racers[entry.playerId];
        const base = {
          raceId: this.raceId as string,
          roomId: this.roomId(),
          playerId: entry.playerId,
          playerName: entry.name,
          region: entry.region,
          stageId: this.config.stageId,
          mode: this.config.mode,
          finishPosition: entry.position,
          raceTimeMs: entry.raceTimeMs,
          score: entry.score,
          perfectJumps: entry.perfectJumps,
          jumpsAttempted: racer?.jumpsAttempted ?? 0,
          jumpsCleared: racer?.jumpsCleared ?? 0,
          penalties: entry.penalties,
          maxSpeed: entry.maxSpeed,
          avgCadence: entry.avgCadence,
          bestCombo: entry.bestCombo,
          disconnectCount: racer?.disconnectCount ?? 0,
          seed: this.course?.seed ?? 0,
          simVersion: SIM_VERSION,
          tournamentId: this.tournament?.config.tournamentId ?? null,
          createdAt: now,
        };
        const verdict = validateResult(base, {
          ranked: mode.ranked,
          completed: racer?.completed ?? false,
        });
        return { ...base, validation: verdict.validation, validationReason: verdict.reason };
      });

      await insertResults(this.env.DB, rows);
    } catch (error) {
      // The race already happened and the podium is already on screen.
      // Losing the database write must not erase it from the room.
      console.error('Failed to persist race results', error);
    }
  }

  // ─── Tournament ────────────────────────────────────────────────────────────

  private ensureTournament(): TournamentState {
    if (this.tournament) return this.tournament;
    const players = this.seats
      .filter((s) => s.playerId)
      .map((s) => ({ playerId: s.playerId as string, name: s.name, region: s.region }));
    this.tournament = createTournament(
      { tournamentId: generateTournamentId(), stages: [this.config.stageId, 'riyadh', 'championship'] },
      players,
    );
    return this.tournament;
  }

  private async applyTournamentResults(entries: ServerResultEntry[]) {
    if (this.config.mode !== 'tournament') return null;
    const tournament = this.ensureTournament();

    recordRace(
      tournament,
      entries.map((e) => ({
        playerId: e.playerId,
        position: e.position,
        raceTimeMs: e.raceTimeMs,
      })),
    );

    const heat = currentHeat(tournament);
    if (heat) this.config.stageId = heat.stageId;

    await this.state.storage.put('tournament', tournament);
    try {
      const champion = tournament.championId
        ? standings(tournament).find((s) => s.playerId === tournament.championId)
        : null;
      await saveTournament(this.env.DB, {
        tournamentId: tournament.config.tournamentId,
        roomId: this.roomId(),
        eventName: this.env.EVENT_NAME ?? null,
        round: tournament.round,
        stateJson: JSON.stringify(tournament),
        championId: tournament.championId,
        championName: champion?.name ?? null,
      });
    } catch (error) {
      console.error('Failed to persist tournament', error);
    }

    return snapshotTournament(tournament);
  }

  private async advanceTournament(): Promise<void> {
    const tournament = this.ensureTournament();
    const heat = currentHeat(tournament);
    if (heat) {
      this.config.stageId = heat.stageId;
      this.course = null;
      this.ctx = null;
    }
    await this.state.storage.put('tournament', tournament);
  }

  // ─── Polls ─────────────────────────────────────────────────────────────────

  private openPoll(question: string, options: string[], durationMs: number): void {
    this.poll = {
      pollId: `poll_${Date.now().toString(36)}`,
      question,
      options: options.map((label, i) => ({ id: `o${i}`, label, votes: 0 })),
      endsAt: Date.now() + durationMs,
      closed: false,
      voted: new Set(),
    };
    this.broadcastPoll();
    setTimeout(() => this.closePoll(), durationMs);
  }

  private closePoll(): void {
    if (!this.poll || this.poll.closed) return;
    this.poll.closed = true;

    // A crowd vote may only pick the next stage. It can never touch a live
    // race or a specific racer — spectator influence must not outweigh skill.
    const winner = [...this.poll.options].sort((a, b) => b.votes - a.votes)[0];
    if (winner && isStageId(winner.id.replace('o', '')) === false) {
      const stageVote = winner.label.toLowerCase();
      if (isStageId(stageVote)) {
        this.config.stageId = stageVote;
        this.course = null;
        this.ctx = null;
      }
    }
    this.broadcastPoll();
    this.broadcastRoom();
  }

  private broadcastPoll(): void {
    if (!this.poll) return;
    this.broadcast({
      t: 'poll',
      pollId: this.poll.pollId,
      question: this.poll.question,
      options: this.poll.options.map((o) => ({ id: o.id, label: o.label, votes: o.votes })),
      endsAt: this.poll.endsAt,
      closed: this.poll.closed,
    });
  }

  // ─── Seats ─────────────────────────────────────────────────────────────────

  private rebuildSeats(count: number, existing?: Seat[]): void {
    const target = Math.min(Math.max(count, 1), MAX_RACERS);
    this.seats.length = 0;
    for (let i = 0; i < target; i++) {
      const previous = existing?.[i];
      this.seats.push(
        previous ?? {
          seat: i,
          playerId: null,
          name: '',
          region: '',
          horseSkin: '',
          locale: 'ar',
          ready: false,
          connected: false,
          heldUntil: 0,
          disconnectCount: 0,
          ping: -1,
        },
      );
    }
    this.config.seatCount = target;
  }

  private setSeatCount(count: number): void {
    const target = Math.min(Math.max(Math.round(count), 1), MAX_RACERS);
    if (target === this.seats.length) return;
    // Shrinking releases the highest seats; the players in them are told why
    // rather than being silently disconnected.
    for (let i = target; i < this.seats.length; i++) {
      const seat = this.seats[i];
      if (seat.playerId) {
        this.kickSeat(seat, {
          ar: 'تم تقليل عدد المقاعد في هذه الجولة',
          en: 'The number of seats was reduced for this round',
        });
      }
    }
    this.rebuildSeats(target, this.seats.slice(0, target));
  }

  private findFreeSeat(preferred?: number): Seat | null {
    const now = Date.now();
    if (
      preferred !== undefined &&
      this.seats[preferred] &&
      !this.seats[preferred].playerId
    ) {
      return this.seats[preferred];
    }
    // A held seat belongs to a racer who dropped and may still come back.
    for (const seat of this.seats) {
      if (!seat.playerId) return seat;
    }
    for (const seat of this.seats) {
      if (seat.playerId && !seat.connected && seat.heldUntil > 0 && now > seat.heldUntil) {
        this.clearSeat(seat);
        return seat;
      }
    }
    return null;
  }

  private clearSeat(seat: Seat): void {
    seat.playerId = null;
    seat.name = '';
    seat.region = '';
    seat.horseSkin = '';
    seat.ready = false;
    seat.connected = false;
    seat.heldUntil = 0;
    seat.ping = -1;
  }

  private async resetToLobby(opts: { keepReady: boolean }): Promise<void> {
    this.stopTickLoop();
    if (this.resultsTimer) {
      clearTimeout(this.resultsTimer);
      this.resultsTimer = null;
    }
    this.race = createRaceState();
    this.race.phase = 'lobby';
    this.inputQueue.clear();
    this.pendingEvents = [];
    this.recentEvents = [];
    this.paused = false;
    this.raceId = null;

    for (const seat of this.seats) {
      if (!opts.keepReady) seat.ready = false;
      // Seats whose hold has expired are freed so the next queue can sit down.
      if (seat.playerId && !seat.connected && seat.heldUntil > 0 && Date.now() > seat.heldUntil) {
        this.clearSeat(seat);
      }
    }

    await this.persistSeats();
    this.broadcastPhase();
    this.broadcastRoom();
  }

  // ─── Connection lifecycle ──────────────────────────────────────────────────

  private onClose(session: Session): void {
    if (!this.sessions.has(session.ws)) return;
    this.sessions.delete(session.ws);

    if (session.role === 'racer' && session.seat >= 0) {
      const seat = this.seats[session.seat];
      if (seat && seat.playerId === session.id) {
        seat.connected = false;
        // The seat is held, not freed: a dropped phone at an event is normal
        // and the rider should get their horse back when they reconnect.
        seat.heldUntil = Date.now() + RECONNECT_GRACE_MS;
        seat.ping = -1;
        const racer = this.race.racers[session.id];
        if (racer) {
          racer.connected = false;
          racer.disconnectCount++;
        }
        void this.persistSeats();
      }
    }

    this.broadcastRoom();
  }

  private closeSession(session: Session, code: number, reason: string): void {
    this.sessions.delete(session.ws);
    try {
      session.ws.close(code, reason);
    } catch {
      /* already closed */
    }
  }

  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;

  private ensureHeartbeat(): void {
    if (this.heartbeatTimer) return;
    this.heartbeatTimer = setInterval(() => {
      const now = Date.now();
      if (this.sessions.size === 0) {
        if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
        this.heartbeatTimer = null;
        return;
      }
      for (const session of [...this.sessions.values()]) {
        const silence = now - session.lastSeen;
        if (silence > CONNECTION_DROP_MS) {
          this.closeSession(session, 1001, 'timeout');
          this.onClose(session);
        }
      }
      this.flushEvents();
    }, HEARTBEAT_INTERVAL_MS);
  }

  // ─── Outbound ──────────────────────────────────────────────────────────────

  private send(session: Session, message: ServerMessage): void {
    try {
      session.ws.send(JSON.stringify(message));
    } catch {
      this.sessions.delete(session.ws);
    }
  }

  private broadcast(message: ServerMessage, filter?: (s: Session) => boolean): void {
    const payload = JSON.stringify(message);
    for (const [ws, session] of this.sessions) {
      if (!session.authenticated) continue;
      if (filter && !filter(session)) continue;
      try {
        ws.send(payload);
      } catch {
        this.sessions.delete(ws);
      }
    }
  }

  private broadcastRoom(): void {
    this.broadcast({ t: 'room', room: this.roomInfo() });
  }

  private broadcastPhase(): void {
    this.broadcast({
      t: 'phase',
      phase: this.race.phase,
      countdownTicks: this.race.countdownTicks,
      tick: this.race.tick,
    });
  }

  private broadcastCourse(): void {
    for (const session of this.sessions.values()) {
      this.sendWelcome(session, '');
    }
  }

  private broadcastSnapshot(): void {
    if (this.race.tick === this.lastSnapshotTick) return;
    this.lastSnapshotTick = this.race.tick;

    const positions = computePositions(this.race);
    const racers: RacerSnapshot[] = Object.values(this.race.racers)
      .sort((a, b) => a.seat - b.seat)
      .map((r) => ({
        id: r.playerId,
        st: r.seat,
        // Rounded to the centimetre: below the resolution of anything the
        // renderer or the rules can distinguish, and it halves the payload.
        x: Math.round(r.x * 100) / 100,
        v: Math.round(r.v * 100) / 100,
        y: Math.round(r.y * 100) / 100,
        e: Math.round(r.energy * 10) / 10,
        s: encodeHorseState(r.state),
        c: r.combo,
        sc: Math.round(r.score),
        cp: r.checkpoint,
        p: positions.get(r.playerId) ?? 0,
        ack: r.lastAckSeq,
        on: r.connected,
        fp: r.finishPosition,
      }));

    this.broadcast({
      t: 'snap',
      s: {
        tick: this.race.tick,
        phase: this.race.phase,
        countdownTicks: this.race.countdownTicks,
        racers,
        t: Date.now(),
      },
    });

    this.flushEvents();
  }

  /** Events are batched with the snapshot cadence rather than sent per tick. */
  private flushEvents(): void {
    if (this.pendingEvents.length === 0) return;
    const events = this.pendingEvents;
    this.pendingEvents = [];
    this.recentEvents.push(...events);
    if (this.recentEvents.length > 400) {
      this.recentEvents = this.recentEvents.slice(-400);
    }
    this.broadcast({ t: 'events', events });
  }

  // ─── Views ─────────────────────────────────────────────────────────────────

  private roomId(): string {
    return `room:${this.config.code}`;
  }

  private ensureCourse(): Course {
    if (!this.course) {
      const seed = makeSeed(this.config.code || 'ROOM', this.config.heat);
      this.course = buildCourse(this.config.stageId, seed);
      this.ctx = createContext(this.course, this.config.mode, {
        eliminationOnSevere: getMode(this.config.mode).eliminationOnSevere,
      });
    }
    return this.course;
  }

  private countSpectators(): number {
    let count = 0;
    for (const session of this.sessions.values()) {
      if (session.role === 'spectator') count++;
    }
    return count;
  }

  private roomInfo(): RoomInfo {
    const seats: SeatInfo[] = this.seats.map((seat) => ({
      seat: seat.seat,
      playerId: seat.playerId,
      name: seat.playerId ? seat.name : null,
      horseSkin: seat.playerId ? seat.horseSkin : null,
      region: seat.playerId ? seat.region : null,
      ready: seat.ready,
      connected: seat.connected,
      ping: seat.ping,
      reserved: Boolean(seat.playerId) && !seat.connected && seat.heldUntil > Date.now(),
    }));

    return {
      roomId: this.roomId(),
      code: this.config.code,
      stageId: this.config.stageId,
      mode: this.config.mode,
      phase: this.race.phase,
      seatCount: this.seats.length,
      seats,
      spectatorCount: this.countSpectators(),
      joinsOpen: this.config.joinsOpen,
      isPrivate: this.config.isPrivate,
      seed: this.course?.seed ?? 0,
      simVersion: SIM_VERSION,
      tournamentId: this.tournament?.config.tournamentId ?? null,
      heatLabel: this.tournament ? heatLabel(this.tournament) : null,
      message: this.config.message,
    };
  }

  private diagnostics() {
    const now = Date.now();
    return {
      t: 'diagnostics' as const,
      roomId: this.roomId(),
      tick: this.race.tick,
      connections: [...this.sessions.values()].map((session) => ({
        playerId: session.id,
        role: session.role,
        seat: session.seat,
        ping: session.ping,
        lastInputAgeMs: session.gate.lastInputAt ? now - session.gate.lastInputAt : -1,
        droppedInputs: session.gate.droppedInputs,
        rateLimited: session.gate.rateLimitedCount,
        connected: now - session.lastSeen < CONNECTION_WARN_MS,
      })),
      simCostMs: this.simCostMs,
      droppedSnapshots: this.droppedSnapshots,
    };
  }

  private jsonResponse(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
    });
  }
}

/** Exposed for the results export path. */
export { formatRaceTime };
export type { RoomPhase };
