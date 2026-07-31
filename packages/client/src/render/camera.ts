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

import { PerspectiveCamera, Vector3 } from 'three';

export type ShotName =
  | 'attract'
  | 'start_line'
  | 'follow'
  | 'low_track'
  | 'finish'
  | 'aerial'
  | 'slow_motion'
  | 'winner'
  | 'podium'
  | 'replay';

interface Shot {
  /** Offset from the focus point, in metres. */
  offset: Vector3;
  /** Where the camera looks, relative to the focus point. */
  lookOffset: Vector3;
  fov: number;
  /** How quickly the camera converges on the target, per second. */
  responsiveness: number;
  /** Shots below this priority cannot interrupt this one. */
  priority: number;
  /** Minimum time on screen before another shot may take over, ms. */
  minDurationMs: number;
}

const SHOTS: Record<ShotName, Shot> = {
  attract: {
    offset: new Vector3(-18, 9, 26),
    lookOffset: new Vector3(20, 1.5, 0),
    fov: 42,
    responsiveness: 0.8,
    priority: 0,
    minDurationMs: 0,
  },
  start_line: {
    offset: new Vector3(-13, 4.2, 15),
    lookOffset: new Vector3(3, 1.6, 0),
    fov: 46,
    responsiveness: 2.2,
    priority: 2,
    minDurationMs: 1500,
  },
  // The workhorse: a side-on follow that reads distance to the next obstacle.
  follow: {
    offset: new Vector3(-7.5, 3.4, 18),
    lookOffset: new Vector3(6, 1.5, 0),
    fov: 44,
    responsiveness: 3.4,
    priority: 1,
    minDurationMs: 0,
  },
  low_track: {
    offset: new Vector3(-5, 1.2, 12),
    lookOffset: new Vector3(8, 1.4, 0),
    fov: 50,
    responsiveness: 3.0,
    priority: 2,
    minDurationMs: 2500,
  },
  finish: {
    offset: new Vector3(9, 3.6, 16),
    lookOffset: new Vector3(-4, 1.5, 0),
    fov: 42,
    responsiveness: 2.6,
    priority: 4,
    minDurationMs: 2500,
  },
  aerial: {
    offset: new Vector3(-10, 26, 22),
    lookOffset: new Vector3(14, 0, 0),
    fov: 50,
    responsiveness: 1.4,
    priority: 3,
    minDurationMs: 2600,
  },
  slow_motion: {
    offset: new Vector3(-3.4, 2.1, 8.5),
    lookOffset: new Vector3(2.5, 1.7, 0),
    fov: 36,
    responsiveness: 5.0,
    priority: 5,
    minDurationMs: 900,
  },
  winner: {
    offset: new Vector3(-6, 2.6, 11),
    lookOffset: new Vector3(2, 1.6, 0),
    fov: 38,
    responsiveness: 2.4,
    priority: 6,
    minDurationMs: 3000,
  },
  podium: {
    offset: new Vector3(-2, 3.0, 13),
    lookOffset: new Vector3(0, 1.4, 0),
    fov: 40,
    responsiveness: 1.8,
    priority: 7,
    minDurationMs: 4000,
  },
  replay: {
    offset: new Vector3(-6, 2.4, 13),
    lookOffset: new Vector3(4, 1.5, 0),
    fov: 40,
    responsiveness: 3.0,
    priority: 5,
    minDurationMs: 1800,
  },
};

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

export class CameraDirector {
  readonly camera: PerspectiveCamera;

  private shot: ShotName = 'attract';
  private pendingShot: ShotName | null = null;
  private shotStartedAt = 0;

  private readonly focus = new Vector3();
  private readonly lookAt = new Vector3();
  private readonly desired = new Vector3();
  private currentFov = SHOTS.attract.fov;
  /** Extra distance added to keep a spread-out field in frame. */
  private spreadPullback = 0;
  private shake = 0;

  constructor(aspect: number) {
    this.camera = new PerspectiveCamera(SHOTS.attract.fov, aspect, 0.5, 1200);
    this.camera.position.set(0, 6, 24);
  }

  resize(aspect: number): void {
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
  }

  /**
   * Request a shot. It is honoured only if it outranks the current one and
   * the current one has had its minimum time — and never mid-approach.
   */
  request(shot: ShotName, now = performance.now()): void {
    if (shot === this.shot) return;
    const current = SHOTS[this.shot];
    const next = SHOTS[shot];

    const elapsed = now - this.shotStartedAt;
    if (next.priority < current.priority && elapsed < current.minDurationMs) return;
    if (elapsed < current.minDurationMs && next.priority <= current.priority) {
      this.pendingShot = shot;
      return;
    }
    this.pendingShot = shot;
  }

  /** Force a shot immediately — used for phase changes the operator drives. */
  cut(shot: ShotName, now = performance.now()): void {
    this.shot = shot;
    this.pendingShot = null;
    this.shotStartedAt = now;
  }

  /** A short camera shake, used for heavy landings and severe collisions. */
  impulse(strength: number): void {
    this.shake = Math.min(this.shake + strength, 1);
  }

  update(input: FocusInput, dt: number, now = performance.now()): void {
    // Honour a pending shot only once it is safe to change.
    if (this.pendingShot && !input.criticalWindow) {
      const elapsed = now - this.shotStartedAt;
      if (elapsed >= SHOTS[this.shot].minDurationMs) {
        this.shot = this.pendingShot;
        this.pendingShot = null;
        this.shotStartedAt = now;
      }
    }

    const shot = SHOTS[this.shot];

    // Keep the whole field in frame: the further the pack is spread, the
    // further back and wider the camera sits.
    if (input.positions.length > 1) {
      const min = Math.min(...input.positions);
      const max = Math.max(...input.positions);
      const spread = max - min;
      const targetPullback = Math.min(spread * 0.55, 26);
      this.spreadPullback += (targetPullback - this.spreadPullback) * Math.min(dt * 1.5, 1);
    } else {
      this.spreadPullback += (0 - this.spreadPullback) * Math.min(dt * 1.5, 1);
    }

    // Focus sits slightly behind the leader when the field is spread, so the
    // back markers are not pushed off the edge of the frame.
    const focusX =
      input.positions.length > 1
        ? input.leadX - Math.min(this.spreadPullback * 0.35, 10)
        : input.leadX;

    this.focus.set(focusX, input.elevation, 0);

    this.desired
      .copy(this.focus)
      .add(shot.offset)
      .add(new Vector3(0, this.spreadPullback * 0.12, this.spreadPullback));

    const alpha = 1 - Math.exp(-shot.responsiveness * dt);
    this.camera.position.lerp(this.desired, alpha);

    if (this.shake > 0.001) {
      // Deterministic-free jitter is fine here: the camera is presentation
      // only and never feeds back into the simulation.
      const amount = this.shake * 0.35;
      this.camera.position.x += (Math.random() - 0.5) * amount;
      this.camera.position.y += (Math.random() - 0.5) * amount;
      this.shake = Math.max(0, this.shake - dt * 2.4);
    }

    this.lookAt.copy(this.focus).add(shot.lookOffset);
    this.camera.lookAt(this.lookAt);

    const targetFov = shot.fov + Math.min(this.spreadPullback * 0.25, 12);
    this.currentFov += (targetFov - this.currentFov) * alpha;
    if (Math.abs(this.camera.fov - this.currentFov) > 0.01) {
      this.camera.fov = this.currentFov;
      this.camera.updateProjectionMatrix();
    }
  }

  currentShot(): ShotName {
    return this.shot;
  }
}
