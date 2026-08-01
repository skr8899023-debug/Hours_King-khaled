/**
 * WebSocket client.
 *
 * Owns the socket lifecycle, the reconnect ladder, ping measurement and the
 * outbound input batching. It knows nothing about gameplay: it hands
 * `ServerMessage` values to a listener and accepts `InputIntent` values to
 * send. That separation is what lets the controller use this file without
 * pulling in a single line of rendering or simulation code.
 */

import {
  HEARTBEAT_INTERVAL_MS,
  MAX_INTENTS_PER_MESSAGE,
  PROTOCOL_VERSION,
  type ClientMessage,
  type HostCommand,
  type InputIntent,
  type InputKind,
  type Locale,
  type ParticipantRole,
  type ServerMessage,
} from '@riders/shared';

import { socketUrl } from '../lib/config.js';

export type ConnectionState =
  | 'idle'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'closed'
  | 'failed';

export interface ConnectionOptions {
  code: string;
  role: ParticipantRole;
  name?: string;
  horseSkin?: string;
  region?: string;
  locale?: Locale;
  joinToken?: string;
  reconnectToken?: string;
  hostToken?: string;
  seat?: number;
  onMessage: (message: ServerMessage) => void;
  onState: (state: ConnectionState, detail?: string) => void;
}

/** Reconnect backoff, in ms. Short first steps: a venue wifi blip is brief. */
const BACKOFF_LADDER = [400, 900, 1800, 3000, 5000, 8000];
/** Inputs are flushed at this interval rather than one message per tap. */
const INPUT_FLUSH_MS = 40;

export class Connection {
  private ws: WebSocket | null = null;
  private state: ConnectionState = 'idle';
  private attempt = 0;
  private closedByUs = false;

  private outbox: InputIntent[] = [];
  private flushTimer: ReturnType<typeof setInterval> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  private seq = 0;
  private pingId = 0;
  private pendingPings = new Map<number, number>();

  /** Smoothed round-trip time in ms, -1 until the first pong. */
  ping = -1;
  /** Estimated server tick right now, driven by welcome/snapshot messages. */
  serverTick = 0;
  /** serverTime − clientTime at the last measurement, for tick alignment. */
  clockOffsetMs = 0;

  private reconnectToken: string | null = null;

  constructor(private readonly options: ConnectionOptions) {
    this.reconnectToken = options.reconnectToken ?? null;
  }

  connect(): void {
    this.closedByUs = false;
    this.open();
  }

  private open(): void {
    this.setState(this.attempt === 0 ? 'connecting' : 'reconnecting');

    const url = socketUrl(this.options.code, { locale: this.options.locale ?? 'ar' });
    let socket: WebSocket;
    try {
      socket = new WebSocket(url);
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.ws = socket;

    socket.addEventListener('open', () => {
      this.attempt = 0;
      const hello: ClientMessage = {
        t: 'hello',
        protocolVersion: PROTOCOL_VERSION,
        role: this.options.role,
        code: this.options.code,
        ...(this.options.joinToken ? { joinToken: this.options.joinToken } : {}),
        ...(this.reconnectToken ? { reconnectToken: this.reconnectToken } : {}),
        ...(this.options.hostToken ? { hostToken: this.options.hostToken } : {}),
        ...(this.options.name ? { name: this.options.name } : {}),
        ...(this.options.horseSkin ? { horseSkin: this.options.horseSkin } : {}),
        ...(this.options.region ? { region: this.options.region } : {}),
        ...(this.options.locale ? { locale: this.options.locale } : {}),
        ...(this.options.seat !== undefined ? { seat: this.options.seat } : {}),
      };
      this.sendRaw(hello);
      this.startTimers();
    });

    socket.addEventListener('message', (event) => {
      if (typeof event.data !== 'string') return;
      let message: ServerMessage;
      try {
        message = JSON.parse(event.data) as ServerMessage;
      } catch {
        return;
      }
      this.handle(message);
    });

    socket.addEventListener('close', (event) => {
      this.stopTimers();
      this.ws = null;
      if (this.closedByUs) {
        this.setState('closed');
        return;
      }
      // 1008 is our "you are not allowed here" close code; retrying it would
      // just loop against the same refusal.
      if (event.code === 1008 || event.code === 1002) {
        this.setState('failed', event.reason);
        return;
      }
      this.scheduleReconnect();
    });

    socket.addEventListener('error', () => {
      // The close handler runs next and owns the retry decision.
    });
  }

  private handle(message: ServerMessage): void {
    switch (message.t) {
      case 'welcome':
        if (message.reconnectToken) this.reconnectToken = message.reconnectToken;
        this.serverTick = message.tick;
        this.clockOffsetMs = message.serverTime - Date.now();
        this.setState('connected');
        break;
      case 'snap':
        this.serverTick = message.s.tick;
        break;
      case 'pong': {
        const sentAt = this.pendingPings.get(message.id);
        this.pendingPings.delete(message.id);
        if (sentAt !== undefined) {
          const rtt = Date.now() - sentAt;
          this.ping = this.ping < 0 ? rtt : this.ping * 0.7 + rtt * 0.3;
          // Estimate the clock offset assuming a symmetric path. It is only
          // used for display alignment — never for simulation timing.
          this.clockOffsetMs = message.serverTime - (sentAt + rtt / 2);
        }
        this.serverTick = message.tick;
        break;
      }
      case 'kicked':
        this.closedByUs = true;
        break;
    }
    this.options.onMessage(message);
  }

  private startTimers(): void {
    this.stopTimers();
    this.flushTimer = setInterval(() => this.flush(), INPUT_FLUSH_MS);
    this.pingTimer = setInterval(() => this.sendPing(), HEARTBEAT_INTERVAL_MS);
    this.sendPing();
  }

  private stopTimers(): void {
    if (this.flushTimer) clearInterval(this.flushTimer);
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.flushTimer = null;
    this.pingTimer = null;
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer) return;
    const delay = BACKOFF_LADDER[Math.min(this.attempt, BACKOFF_LADDER.length - 1)];
    this.attempt++;
    this.setState('reconnecting');
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.open();
    }, delay);
  }

  private setState(state: ConnectionState, detail?: string): void {
    if (this.state === state) return;
    this.state = state;
    this.options.onState(state, detail);
  }

  getState(): ConnectionState {
    return this.state;
  }

  // ── Outbound ──────────────────────────────────────────────────────────────

  /**
   * Queue one control intent. The tick is the client's best estimate of the
   * server's current tick; the server clamps it and decides when it lands.
   */
  queueInput(kind: InputKind, tick: number): InputIntent {
    const intent: InputIntent = { seq: this.seq++, tick, kind };
    this.outbox.push(intent);
    // A jump is the one input where 40 ms of batching is visible, so it goes
    // out immediately rather than waiting for the next flush.
    if (kind === 'jump') this.flush();
    return intent;
  }

  private flush(): void {
    if (this.outbox.length === 0) return;
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      // Inputs that could not be sent are dropped rather than replayed: a
      // stale intent arriving after a reconnect would be a lie about when
      // the rider acted, and the server would reject it anyway.
      this.outbox = [];
      return;
    }
    while (this.outbox.length > 0) {
      const batch = this.outbox.splice(0, MAX_INTENTS_PER_MESSAGE);
      this.sendRaw({ t: 'input', intents: batch });
    }
  }

  setReady(ready: boolean): void {
    this.sendRaw({ t: 'ready', ready });
  }

  sendHostCommand(command: HostCommand): void {
    this.sendRaw({ t: 'host', command });
  }

  vote(pollId: string, option: string): void {
    this.sendRaw({ t: 'spectator_vote', pollId, option });
  }

  private sendPing(): void {
    const id = this.pingId++;
    this.pendingPings.set(id, Date.now());
    // Forget unanswered pings so the map cannot grow across a long event.
    if (this.pendingPings.size > 16) {
      const oldest = this.pendingPings.keys().next().value;
      if (oldest !== undefined) this.pendingPings.delete(oldest);
    }
    this.sendRaw({
      t: 'ping',
      id,
      sent: Date.now(),
      // Diagnostic only: lets the operator's panel show a real per-seat RTT.
      ...(this.ping >= 0 ? { rtt: Math.round(this.ping) } : {}),
    });
  }

  private sendRaw(message: ClientMessage): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    try {
      this.ws.send(JSON.stringify(message));
    } catch {
      /* the close handler will pick this up */
    }
  }

  close(): void {
    this.closedByUs = true;
    this.stopTimers();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    try {
      this.sendRaw({ t: 'leave' });
      this.ws?.close(1000, 'left');
    } catch {
      /* already gone */
    }
    this.ws = null;
    this.setState('closed');
  }
}
