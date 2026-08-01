/**
 * Client-side prediction, reconciliation and interpolation.
 *
 * The local horse is predicted so the rider's taps feel immediate; every
 * other horse is interpolated slightly in the past so it moves smoothly.
 * Neither changes the outcome of anything — the server's snapshot is always
 * the truth, and this module's entire job is to converge on it *without a
 * visible teleport*.
 *
 * How the local horse is predicted: the client runs the same deterministic
 * simulation, fed the same intents, scheduled the same way the server
 * schedules them. Divergence therefore comes only from inputs the server
 * clamped, dropped or rate-limited — small and occasional — so a bounded
 * positional correction converges without needing a full rollback of every
 * derived field.
 */

import {
  DT,
  INTERPOLATION_BUFFER_MAX,
  INTERPOLATION_DELAY_MS,
  RECONCILE_BLEND_RATE,
  RECONCILE_HARD_ERROR_M,
  RECONCILE_SOFT_ERROR_M,
  TICK_MS,
  createContext,
  createRacer,
  decodeHorseState,
  launchFromCountdown,
  stepCountdownRacer,
  stepRacer,
  type Course,
  type GameMode,
  type HorseState,
  type InputIntent,
  type RacerState,
  type RoomPhase,
  type SimContext,
  type SimEvent,
  type Snapshot,
} from '@riders/shared';

/** Everything the renderer needs to draw one horse this frame. */
export interface HorseView {
  playerId: string;
  seat: number;
  x: number;
  y: number;
  v: number;
  state: HorseState;
  energy: number;
  combo: number;
  score: number;
  position: number;
  checkpoint: number;
  connected: boolean;
  finishPosition: number;
  /** Distance travelled, used to phase the gait animation. */
  gaitPhase: number;
  isLocal: boolean;
}

interface RemoteSample {
  /** Client clock time this sample should be shown at. */
  renderAt: number;
  x: number;
  y: number;
  v: number;
  state: HorseState;
}

interface RemoteTrack {
  samples: RemoteSample[];
  gaitPhase: number;
  last: HorseView;
}

export class RaceView {
  private ctx: SimContext | null = null;
  private local: RacerState | null = null;
  private localSeat = 0;

  /** Intents this client has issued, keyed by the tick they apply at. */
  private readonly pendingIntents = new Map<number, InputIntent[]>();

  private readonly remotes = new Map<string, RemoteTrack>();
  private readonly localMeta = {
    energy: 100,
    combo: 0,
    score: 0,
    position: 0,
    checkpoint: 0,
    connected: true,
    finishPosition: 0,
  };

  /** Predicted tick the client believes the server is on. */
  tick = 0;
  /**
   * The room phase, mirrored from phase messages and snapshots. Prediction
   * must respect it: the server holds horses at the line during the
   * countdown, and a client that ran the full `stepRacer` there let the local
   * horse creep forward and then opened every race with a hard correction.
   */
  private phase: RoomPhase = 'lobby';
  /** Metres of prediction error still being blended away. */
  private correction = 0;
  /** Diagnostics: how far prediction drifted at the last snapshot. */
  lastError = 0;
  hardSnaps = 0;

  private accumulatorMs = 0;
  private localPlayerId = '';

  /** Set once the course is known, and again for every new heat. */
  setCourse(course: Course, mode: GameMode, localPlayerId: string, seat: number): void {
    this.ctx = createContext(course, mode);
    this.localPlayerId = localPlayerId;
    this.localSeat = seat;
    this.local = localPlayerId ? createRacer(localPlayerId, seat) : null;
    this.pendingIntents.clear();
    this.remotes.clear();
    this.correction = 0;
    this.accumulatorMs = 0;
    this.tick = 0;
  }

  /** Mirror a phase change. The countdown→racing edge applies the same
   *  rolling-start rule the server applies, so the two stay in step. */
  setPhase(next: RoomPhase): void {
    if (next === this.phase) return;
    if (next === 'racing' && this.phase === 'countdown' && this.local) {
      launchFromCountdown(this.local);
    }
    this.phase = next;
  }

  /** Record an intent the client just sent, so prediction can apply it. */
  recordIntent(intent: InputIntent): void {
    // The server schedules an accepted intent on the next tick it has not
    // simulated; predicting with the same rule keeps the two in step.
    const scheduled = Math.max(intent.tick, this.tick + 1);
    const list = this.pendingIntents.get(scheduled);
    if (list) list.push(intent);
    else this.pendingIntents.set(scheduled, [intent]);
  }

  /**
   * Advance prediction by real elapsed time. Called once per animation frame;
   * the fixed step inside keeps the simulation frame-rate independent.
   */
  advance(deltaMs: number): SimEvent[] {
    if (!this.ctx || !this.local) return [];

    const events: SimEvent[] = [];

    // Outside countdown and racing there is nothing to predict — draining the
    // accumulator stops a burst of stale ticks firing at the next start.
    if (this.phase !== 'racing' && this.phase !== 'countdown') {
      this.accumulatorMs = 0;
      return events;
    }

    this.accumulatorMs += Math.min(deltaMs, 250); // never spiral after a stall

    let steps = 0;
    while (this.accumulatorMs >= TICK_MS && steps < 12) {
      this.accumulatorMs -= TICK_MS;
      this.tick++;
      steps++;

      const intents = this.pendingIntents.get(this.tick) ?? [];
      this.pendingIntents.delete(this.tick);
      if (this.phase === 'countdown') {
        // Identical to the server's countdown step: rhythm builds, x stays 0.
        stepCountdownRacer(this.local, intents, this.tick);
      } else {
        stepRacer(this.local, this.ctx, intents, this.tick, events);
      }
    }

    // Bleed the correction away over several frames instead of snapping.
    if (this.correction !== 0) {
      const step = this.correction * RECONCILE_BLEND_RATE;
      this.correction -= step;
      if (Math.abs(this.correction) < 0.001) this.correction = 0;
    }

    return events;
  }

  /** Fold an authoritative snapshot into the view. */
  applySnapshot(snapshot: Snapshot, now = Date.now()): void {
    this.setPhase(snapshot.phase);
    const renderAt = now + INTERPOLATION_DELAY_MS;

    for (const racer of snapshot.racers) {
      if (racer.id === this.localPlayerId) {
        this.reconcileLocal(racer, snapshot.tick);
        continue;
      }

      let track = this.remotes.get(racer.id);
      if (!track) {
        track = {
          samples: [],
          gaitPhase: 0,
          last: {
            playerId: racer.id,
            seat: racer.st,
            x: racer.x,
            y: racer.y,
            v: racer.v,
            state: decodeHorseState(racer.s),
            energy: racer.e,
            combo: racer.c,
            score: racer.sc,
            position: racer.p,
            checkpoint: racer.cp,
            connected: racer.on,
            finishPosition: racer.fp,
            gaitPhase: 0,
            isLocal: false,
          },
        };
        this.remotes.set(racer.id, track);
      }

      track.samples.push({
        renderAt,
        x: racer.x,
        y: racer.y,
        v: racer.v,
        state: decodeHorseState(racer.s),
      });
      if (track.samples.length > INTERPOLATION_BUFFER_MAX) track.samples.shift();

      // Non-positional fields come straight from the server; there is nothing
      // to predict about a score.
      track.last.seat = racer.st;
      track.last.energy = racer.e;
      track.last.combo = racer.c;
      track.last.score = racer.sc;
      track.last.position = racer.p;
      track.last.checkpoint = racer.cp;
      track.last.connected = racer.on;
      track.last.finishPosition = racer.fp;
    }
  }

  private reconcileLocal(racer: Snapshot['racers'][number], serverTick: number): void {
    if (!this.local) return;

    // The client may be running a little ahead of or behind the server's
    // tick; realign gently rather than jumping, which would replay or skip
    // the rider's own inputs.
    const tickDrift = serverTick - this.tick;
    if (Math.abs(tickDrift) > 30) {
      this.tick = serverTick;
    } else if (Math.abs(tickDrift) > 4) {
      this.tick += Math.sign(tickDrift);
    }

    const error = racer.x - this.local.x;
    this.lastError = error;

    if (Math.abs(error) > RECONCILE_HARD_ERROR_M) {
      // Too far gone to hide — a long stall, a rejected burst of inputs, or a
      // reconnect. Accept the server's state outright and start again from it.
      this.hardSnaps++;
      this.local.x = racer.x;
      this.local.v = racer.v;
      this.local.y = racer.y;
      this.correction = 0;
      this.pendingIntents.clear();
    } else if (Math.abs(error) > RECONCILE_SOFT_ERROR_M) {
      // Move the simulation onto the authoritative value immediately, and
      // carry the difference as a visual offset that decays over a few
      // frames. The horse never teleports; the numbers are never wrong.
      this.local.x = racer.x;
      this.local.v = racer.v;
      this.correction -= error;
    }

    // Authoritative height matters: a client that thinks it is airborne when
    // the server says it landed would show a horse floating over an obstacle.
    if (Math.abs(racer.y - this.local.y) > 0.4) {
      this.local.y = racer.y;
      if (racer.y === 0) {
        this.local.airborne = false;
        this.local.vy = 0;
      }
    }

    this.localMeta.energy = racer.e;
    this.localMeta.combo = racer.c;
    this.localMeta.score = racer.sc;
    this.localMeta.position = racer.p;
    this.localMeta.checkpoint = racer.cp;
    this.localMeta.connected = racer.on;
    this.localMeta.finishPosition = racer.fp;

    // Anything the server has already consumed is no longer pending.
    for (const [tick, intents] of this.pendingIntents) {
      const remaining = intents.filter((i) => i.seq > racer.ack);
      if (remaining.length === 0) this.pendingIntents.delete(tick);
      else this.pendingIntents.set(tick, remaining);
    }
  }

  /** Everything the renderer should draw this frame. */
  views(now = Date.now(), deltaMs = 16): HorseView[] {
    const out: HorseView[] = [];

    if (this.local) {
      out.push({
        playerId: this.local.playerId,
        seat: this.localSeat,
        // The correction offset is applied here, at render time only.
        x: this.local.x + this.correction,
        y: this.local.y,
        v: this.local.v,
        state: this.local.state,
        energy: this.localMeta.energy,
        combo: this.localMeta.combo,
        score: this.localMeta.score,
        position: this.localMeta.position,
        checkpoint: this.localMeta.checkpoint,
        connected: this.localMeta.connected,
        finishPosition: this.localMeta.finishPosition,
        gaitPhase: this.local.gaitPhase,
        isLocal: true,
      });
    }

    for (const [id, track] of this.remotes) {
      const sample = interpolate(track.samples, now);
      if (!sample) continue;
      track.gaitPhase += sample.v * (deltaMs / 1000);
      track.last = {
        ...track.last,
        playerId: id,
        x: sample.x,
        y: sample.y,
        v: sample.v,
        state: sample.state,
        gaitPhase: track.gaitPhase,
        isLocal: false,
      };
      out.push(track.last);
    }

    return out;
  }

  localView(): HorseView | null {
    const views = this.views();
    return views.find((v) => v.isLocal) ?? null;
  }

  /** Raw predicted state, for the controller's obstacle proximity readout. */
  localRacer(): RacerState | null {
    return this.local;
  }

  reset(): void {
    this.local = null;
    this.remotes.clear();
    this.pendingIntents.clear();
    this.correction = 0;
    this.tick = 0;
  }
}

/**
 * Sample the buffer at `now`, which sits INTERPOLATION_DELAY_MS behind the
 * newest snapshot. Extrapolates briefly when a snapshot is late rather than
 * freezing the horse, but never for long — a horse guessing its own future
 * for half a second looks worse than one that pauses.
 */
function interpolate(samples: RemoteSample[], now: number): RemoteSample | null {
  if (samples.length === 0) return null;
  if (samples.length === 1) return samples[0];

  // Drop samples that are now well in the past.
  while (samples.length > 2 && samples[1].renderAt <= now) samples.shift();

  const a = samples[0];
  const b = samples[1];

  if (now <= a.renderAt) return a;

  if (now >= b.renderAt) {
    // Late snapshot: carry the horse forward at its last known speed for at
    // most two frames' worth of time.
    const overshootMs = Math.min(now - b.renderAt, 2 * TICK_MS * 3);
    return {
      renderAt: now,
      x: b.x + b.v * (overshootMs / 1000),
      y: b.y,
      v: b.v,
      state: b.state,
    };
  }

  const t = (now - a.renderAt) / Math.max(b.renderAt - a.renderAt, 1);
  return {
    renderAt: now,
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
    v: a.v + (b.v - a.v) * t,
    // A discrete state should not be blended: switch at the halfway point.
    state: t < 0.5 ? a.state : b.state,
  };
}

/** Convert a wall-clock offset into ticks — used to timestamp outgoing input. */
export function estimateServerTick(baseTick: number, elapsedMs: number): number {
  return baseTick + Math.round(elapsedMs / (DT * 1000));
}
