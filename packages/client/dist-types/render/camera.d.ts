/**
 * Camera director.
 *
 * One rule governs every shot in this file: **never cut to a confusing angle
 * during a critical input window.** A rider approaching an obstacle is
 * reading distance off the screen, so the director refuses to change shot
 * while any tracked horse is inside its takeoff approach — the cut waits,
 * however good it would have looked.
 *
 * The second rule: every active horse stays in frame. The follow camera
 * widens rather than dropping the back marker, because a spectator watching
 * their friend in last place should still be able to see them.
 */
import { PerspectiveCamera } from 'three';
export type ShotName = 'attract' | 'start_line' | 'follow' | 'low_track' | 'finish' | 'aerial' | 'slow_motion' | 'winner' | 'podium' | 'replay';
export interface FocusInput {
    /** Track positions of every horse still racing. */
    positions: number[];
    /** Position of the horse the shot should favour. */
    leadX: number;
    /** Track elevation under the focus point. */
    elevation: number;
    /**
     * True when any tracked horse is inside its takeoff approach. While this
     * holds, the director will not change shot.
     */
    criticalWindow: boolean;
}
export declare class CameraDirector {
    readonly camera: PerspectiveCamera;
    private shot;
    private pendingShot;
    private shotStartedAt;
    private readonly focus;
    private readonly lookAt;
    private readonly desired;
    private currentFov;
    /** Extra distance added to keep a spread-out field in frame. */
    private spreadPullback;
    private shake;
    constructor(aspect: number);
    resize(aspect: number): void;
    /**
     * Request a shot. It is honoured only if it outranks the current one and
     * the current one has had its minimum time — and never mid-approach.
     */
    request(shot: ShotName, now?: number): void;
    /** Force a shot immediately — used for phase changes the operator drives. */
    cut(shot: ShotName, now?: number): void;
    /** A short camera shake, used for heavy landings and severe collisions. */
    impulse(strength: number): void;
    update(input: FocusInput, dt: number, now?: number): void;
    currentShot(): ShotName;
}
//# sourceMappingURL=camera.d.ts.map