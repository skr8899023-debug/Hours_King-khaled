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
import { type Course, type GameMode, type HorseState, type InputIntent, type RacerState, type SimEvent, type Snapshot } from '@riders/shared';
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
export declare class RaceView {
    private ctx;
    private local;
    private localSeat;
    /** Intents this client has issued, keyed by the tick they apply at. */
    private readonly pendingIntents;
    private readonly remotes;
    private readonly localMeta;
    /** Predicted tick the client believes the server is on. */
    tick: number;
    /** Metres of prediction error still being blended away. */
    private correction;
    /** Diagnostics: how far prediction drifted at the last snapshot. */
    lastError: number;
    hardSnaps: number;
    private accumulatorMs;
    private localPlayerId;
    /** Set once the course is known, and again for every new heat. */
    setCourse(course: Course, mode: GameMode, localPlayerId: string, seat: number): void;
    /** Record an intent the client just sent, so prediction can apply it. */
    recordIntent(intent: InputIntent): void;
    /**
     * Advance prediction by real elapsed time. Called once per animation frame;
     * the fixed step inside keeps the simulation frame-rate independent.
     */
    advance(deltaMs: number): SimEvent[];
    /** Fold an authoritative snapshot into the view. */
    applySnapshot(snapshot: Snapshot, now?: number): void;
    private reconcileLocal;
    /** Everything the renderer should draw this frame. */
    views(now?: number, deltaMs?: number): HorseView[];
    localView(): HorseView | null;
    /** Raw predicted state, for the controller's obstacle proximity readout. */
    localRacer(): RacerState | null;
    reset(): void;
}
/** Convert a wall-clock offset into ticks — used to timestamp outgoing input. */
export declare function estimateServerTick(baseTick: number, elapsedMs: number): number;
//# sourceMappingURL=prediction.d.ts.map