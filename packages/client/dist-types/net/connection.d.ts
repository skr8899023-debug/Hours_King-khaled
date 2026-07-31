/**
 * WebSocket client.
 *
 * Owns the socket lifecycle, the reconnect ladder, ping measurement and the
 * outbound input batching. It knows nothing about gameplay: it hands
 * `ServerMessage` values to a listener and accepts `InputIntent` values to
 * send. That separation is what lets the controller use this file without
 * pulling in a single line of rendering or simulation code.
 */
import { type HostCommand, type InputIntent, type InputKind, type Locale, type ParticipantRole, type ServerMessage } from '@riders/shared';
export type ConnectionState = 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'closed' | 'failed';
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
export declare class Connection {
    private readonly options;
    private ws;
    private state;
    private attempt;
    private closedByUs;
    private outbox;
    private flushTimer;
    private pingTimer;
    private reconnectTimer;
    private seq;
    private pingId;
    private pendingPings;
    /** Smoothed round-trip time in ms, -1 until the first pong. */
    ping: number;
    /** Estimated server tick right now, driven by welcome/snapshot messages. */
    serverTick: number;
    /** serverTime − clientTime at the last measurement, for tick alignment. */
    clockOffsetMs: number;
    private reconnectToken;
    constructor(options: ConnectionOptions);
    connect(): void;
    private open;
    private handle;
    private startTimers;
    private stopTimers;
    private scheduleReconnect;
    private setState;
    getState(): ConnectionState;
    /**
     * Queue one control intent. The tick is the client's best estimate of the
     * server's current tick; the server clamps it and decides when it lands.
     */
    queueInput(kind: InputKind, tick: number): InputIntent;
    private flush;
    setReady(ready: boolean): void;
    sendHostCommand(command: HostCommand): void;
    vote(pollId: string, option: string): void;
    private sendPing;
    private sendRaw;
    close(): void;
}
//# sourceMappingURL=connection.d.ts.map