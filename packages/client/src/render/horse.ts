/**
 * The Arabian horse.
 *
 * Built procedurally rather than loaded from a GLB so the project has no
 * binary asset dependency to ship, license or version — a placeholder GLB can
 * be dropped in later behind the same interface (`HorseModel`), and the
 * animation code will not change.
 *
 * The silhouette is the point. An Arabian reads from a distance by four
 * things: a short, dished head; a high-set, arched neck; a level back; and a
 * high-carried tail. Those proportions are what make a horse recognisable at
 * thirty metres on a stage screen, so they are what the geometry spends its
 * polygons on.
 */

import {
  BoxGeometry,
  CapsuleGeometry,
  Color,
  ConeGeometry,
  Group,
  Mesh,
  MeshStandardMaterial,
  Object3D,
  SphereGeometry,
  type BufferGeometry,
} from 'three';

import type { HorseState } from '@riders/shared';

export interface HorseAppearance {
  coat: string;
  mane: string;
  /** Seat colour, used for the rider silks and the position marker. */
  accent: string;
}

/** Geometry is created once and shared by every horse in the scene. */
interface SharedGeometry {
  body: BufferGeometry;
  barrel: BufferGeometry;
  neck: BufferGeometry;
  head: BufferGeometry;
  muzzle: BufferGeometry;
  ear: BufferGeometry;
  upperLeg: BufferGeometry;
  lowerLeg: BufferGeometry;
  hoof: BufferGeometry;
  maneSegment: BufferGeometry;
  tailSegment: BufferGeometry;
  riderTorso: BufferGeometry;
  riderHead: BufferGeometry;
}

let shared: SharedGeometry | null = null;

function getGeometry(): SharedGeometry {
  if (shared) return shared;
  shared = {
    // A level back and a deep girth: the horse is longer than it is tall.
    body: new CapsuleGeometry(0.42, 1.05, 4, 10),
    barrel: new SphereGeometry(0.44, 12, 10),
    neck: new CapsuleGeometry(0.19, 0.62, 4, 8),
    head: new BoxGeometry(0.22, 0.3, 0.5),
    muzzle: new BoxGeometry(0.16, 0.17, 0.22),
    ear: new ConeGeometry(0.05, 0.16, 6),
    upperLeg: new CapsuleGeometry(0.09, 0.42, 3, 6),
    lowerLeg: new CapsuleGeometry(0.06, 0.44, 3, 6),
    hoof: new BoxGeometry(0.13, 0.1, 0.17),
    maneSegment: new BoxGeometry(0.06, 0.22, 0.14),
    tailSegment: new CapsuleGeometry(0.07, 0.22, 3, 6),
    riderTorso: new CapsuleGeometry(0.15, 0.34, 3, 8),
    riderHead: new SphereGeometry(0.13, 10, 8),
  };
  return shared;
}

interface Leg {
  root: Object3D;
  upper: Mesh;
  lower: Object3D;
  /** Phase offset within the gait cycle, in turns. */
  phase: number;
  /** Front legs and hind legs move differently in every gait. */
  front: boolean;
}

export class HorseModel {
  readonly group = new Group();
  private readonly legs: Leg[] = [];
  private readonly neck: Object3D;
  private readonly head: Object3D;
  private readonly maneSegments: Object3D[] = [];
  private readonly tailSegments: Object3D[] = [];
  private readonly bodyGroup = new Group();
  private readonly rider: Group;
  private readonly materials: MeshStandardMaterial[] = [];

  /** Continuous gait phase in turns, advanced by distance travelled. */
  private phase = 0;
  private lean = 0;
  private bob = 0;

  constructor(appearance: HorseAppearance, detail: 'full' | 'simple' = 'full') {
    const g = getGeometry();

    const coat = this.material(appearance.coat);
    const mane = this.material(appearance.mane);
    const hoofMat = this.material('#1a1614');
    const accent = this.material(appearance.accent);

    // ── Body ────────────────────────────────────────────────────────────────
    const body = new Mesh(g.body, coat);
    body.rotation.z = Math.PI / 2;
    body.position.set(0, 1.02, 0);
    body.castShadow = true;
    this.bodyGroup.add(body);

    const barrel = new Mesh(g.barrel, coat);
    barrel.position.set(-0.18, 1.0, 0);
    barrel.scale.set(1.15, 0.95, 1.0);
    barrel.castShadow = true;
    this.bodyGroup.add(barrel);

    // ── Neck and head: the arch is the Arabian signature ────────────────────
    this.neck = new Object3D();
    this.neck.position.set(0.62, 1.16, 0);
    this.bodyGroup.add(this.neck);

    const neckMesh = new Mesh(g.neck, coat);
    // High-set and arched forward, not a straight tube out of the shoulder.
    neckMesh.rotation.z = -0.62;
    neckMesh.position.set(0.16, 0.28, 0);
    neckMesh.castShadow = true;
    this.neck.add(neckMesh);

    this.head = new Object3D();
    this.head.position.set(0.36, 0.6, 0);
    this.neck.add(this.head);

    const headMesh = new Mesh(g.head, coat);
    headMesh.rotation.z = -0.35;
    headMesh.castShadow = true;
    this.head.add(headMesh);

    // The dished profile — a short, tapered muzzle set below the eye line.
    const muzzle = new Mesh(g.muzzle, coat);
    muzzle.position.set(0.2, -0.16, 0);
    muzzle.rotation.z = -0.3;
    this.head.add(muzzle);

    for (const side of [-1, 1]) {
      const ear = new Mesh(g.ear, coat);
      ear.position.set(-0.06, 0.19, side * 0.08);
      ear.rotation.z = 0.25;
      this.head.add(ear);
    }

    // ── Mane and tail ───────────────────────────────────────────────────────
    if (detail === 'full') {
      const maneCount = 7;
      for (let i = 0; i < maneCount; i++) {
        const segment = new Object3D();
        const t = i / (maneCount - 1);
        segment.position.set(0.06 + t * 0.34, 0.14 + t * 0.5, 0);
        const mesh = new Mesh(g.maneSegment, mane);
        mesh.scale.setScalar(1 - t * 0.25);
        segment.add(mesh);
        this.neck.add(segment);
        this.maneSegments.push(segment);
      }

      const tailRoot = new Object3D();
      // Carried high — an Arabian's tail sits up off the croup.
      tailRoot.position.set(-0.72, 1.16, 0);
      this.bodyGroup.add(tailRoot);
      let parent: Object3D = tailRoot;
      for (let i = 0; i < 5; i++) {
        const segment = new Object3D();
        segment.position.set(-0.16, i === 0 ? 0.06 : -0.04, 0);
        const mesh = new Mesh(g.tailSegment, mane);
        mesh.rotation.z = Math.PI / 2.4;
        mesh.scale.setScalar(1 - i * 0.13);
        segment.add(mesh);
        parent.add(segment);
        this.tailSegments.push(segment);
        parent = segment;
      }
    }

    // ── Legs ────────────────────────────────────────────────────────────────
    // Phases are a four-beat gallop by default; the gait code re-phases them.
    const legLayout: { x: number; z: number; phase: number; front: boolean }[] = [
      { x: 0.42, z: 0.2, phase: 0.0, front: true },
      { x: 0.42, z: -0.2, phase: 0.12, front: true },
      { x: -0.46, z: 0.2, phase: 0.5, front: false },
      { x: -0.46, z: -0.2, phase: 0.62, front: false },
    ];

    for (const layout of legLayout) {
      const root = new Object3D();
      root.position.set(layout.x, 0.92, layout.z);
      this.bodyGroup.add(root);

      const upper = new Mesh(g.upperLeg, coat);
      upper.position.y = -0.24;
      upper.castShadow = true;
      root.add(upper);

      const lower = new Object3D();
      lower.position.y = -0.46;
      root.add(lower);

      const lowerMesh = new Mesh(g.lowerLeg, coat);
      lowerMesh.position.y = -0.24;
      lowerMesh.castShadow = true;
      lower.add(lowerMesh);

      const hoof = new Mesh(g.hoof, hoofMat);
      hoof.position.y = -0.5;
      lower.add(hoof);

      this.legs.push({ root, upper, lower, phase: layout.phase, front: layout.front });
    }

    // ── Rider ───────────────────────────────────────────────────────────────
    this.rider = new Group();
    this.rider.position.set(-0.02, 1.44, 0);
    const torso = new Mesh(g.riderTorso, accent);
    torso.rotation.z = 0.18;
    torso.castShadow = true;
    this.rider.add(torso);
    const riderHead = new Mesh(g.riderHead, this.material('#3a2b22'));
    riderHead.position.set(0.04, 0.34, 0);
    this.rider.add(riderHead);
    this.bodyGroup.add(this.rider);

    this.group.add(this.bodyGroup);
  }

  private material(color: string): MeshStandardMaterial {
    const material = new MeshStandardMaterial({
      color: new Color(color),
      roughness: 0.72,
      metalness: 0.04,
    });
    this.materials.push(material);
    return material;
  }

  /**
   * Advance the animation.
   *
   * `distance` is metres travelled — driving the gait from distance rather
   * than from time is what keeps the hooves from skating when the horse
   * speeds up or slows down.
   */
  update(state: HorseState, speed: number, distance: number, height: number, dt: number): void {
    const gait = gaitFor(state, speed);
    this.phase = (distance / gait.strideLength) % 1;

    const airborne = state === 'airborne' || state === 'takeoff';

    for (const leg of this.legs) {
      const offset = leg.front ? gait.frontPhase : gait.hindPhase;
      const p = (this.phase + leg.phase + offset) % 1;

      if (airborne) {
        // Legs tuck in flight — folded front, extended hind.
        const target = leg.front ? -0.95 : 0.5;
        leg.root.rotation.z = damp(leg.root.rotation.z, target, 9, dt);
        leg.lower.rotation.z = damp(leg.lower.rotation.z, leg.front ? 1.5 : 0.3, 9, dt);
        continue;
      }

      // Swing phase is a fast forward reach; stance phase is a slow push back.
      const swing = p < gait.dutyFactor ? 0 : 1;
      const swingT = swing
        ? (p - gait.dutyFactor) / (1 - gait.dutyFactor)
        : p / gait.dutyFactor;

      const reach = gait.reach;
      const angle = swing
        ? -reach + swingT * reach * 2 // reaching forward
        : reach - swingT * reach * 2; // pushing back

      leg.root.rotation.z = damp(leg.root.rotation.z, angle, 22, dt);
      // The lower leg only folds during the swing, which is what reads as
      // "the horse is picking its feet up" rather than sliding them.
      const knee = swing ? Math.sin(swingT * Math.PI) * gait.knee : 0.06;
      leg.lower.rotation.z = damp(leg.lower.rotation.z, knee, 20, dt);
    }

    // Vertical bob, in step with the gait, plus the jump arc from the sim.
    const bobTarget = airborne ? 0 : Math.sin(this.phase * Math.PI * 2 * gait.bobCycles) * gait.bob;
    this.bob = damp(this.bob, bobTarget, 14, dt);
    this.bodyGroup.position.y = this.bob;
    this.group.position.y = height;

    // Body pitch: nose down on takeoff, level in flight, absorbing on landing.
    let pitch = 0;
    if (state === 'takeoff') pitch = 0.42;
    else if (state === 'airborne') pitch = 0.12;
    else if (state === 'landing') pitch = -0.22;
    else if (state === 'stumble') pitch = -0.35;
    else if (state === 'boost') pitch = 0.08;
    else if (state === 'deceleration') pitch = -0.1;
    this.lean = damp(this.lean, pitch, 8, dt);
    this.bodyGroup.rotation.z = this.lean;

    // Neck: extends and lowers at speed, comes up when collected or reining.
    const neckTarget =
      state === 'gallop' || state === 'boost'
        ? -0.3
        : state === 'deceleration' || state === 'idle' || state === 'ready'
          ? 0.22
          : state === 'stumble'
            ? -0.5
            : 0;
    this.neck.rotation.z = damp(this.neck.rotation.z, neckTarget, 6, dt);
    this.head.rotation.z = damp(this.head.rotation.z, -neckTarget * 0.6, 6, dt);

    // Mane and tail trail the motion — the flourish that sells the speed.
    const flow = Math.min(speed / 16, 1.4);
    for (let i = 0; i < this.maneSegments.length; i++) {
      const segment = this.maneSegments[i];
      const wave = Math.sin(this.phase * Math.PI * 2 * 2 + i * 0.6) * 0.14 * flow;
      segment.rotation.z = damp(segment.rotation.z, -0.5 * flow + wave, 10, dt);
    }
    for (let i = 0; i < this.tailSegments.length; i++) {
      const segment = this.tailSegments[i];
      const wave = Math.sin(this.phase * Math.PI * 2 * 1.5 + i * 0.8) * 0.12 * flow;
      // Carried high and streaming back at speed.
      segment.rotation.z = damp(segment.rotation.z, 0.3 * flow + wave, 8, dt);
    }

    // The rider rises to the trot and folds forward at a gallop.
    const riderPitch = state === 'gallop' || state === 'boost' ? 0.4 : 0.15;
    this.rider.rotation.z = damp(this.rider.rotation.z, riderPitch, 7, dt);
    this.rider.position.y = 1.44 + (state === 'trot' ? Math.sin(this.phase * Math.PI * 4) * 0.05 : 0);
  }

  setOpacity(opacity: number): void {
    for (const material of this.materials) {
      material.transparent = opacity < 1;
      material.opacity = opacity;
    }
  }

  dispose(): void {
    for (const material of this.materials) material.dispose();
    this.materials.length = 0;
    // The geometry is shared across every horse, so it is not disposed here.
  }
}

interface Gait {
  /** Metres per complete stride — drives the phase from distance. */
  strideLength: number;
  /** Fraction of the cycle a leg spends on the ground. */
  dutyFactor: number;
  /** Peak fore/aft swing, radians. */
  reach: number;
  /** Peak knee fold during the swing, radians. */
  knee: number;
  bob: number;
  bobCycles: number;
  frontPhase: number;
  hindPhase: number;
}

/**
 * Gaits are distinguished by *rhythm*, not just by speed: a trot is a
 * two-beat diagonal gait and a gallop is a four-beat one, and getting that
 * wrong is the single most obvious way a horse animation reads as fake.
 */
function gaitFor(state: HorseState, speed: number): Gait {
  switch (state) {
    case 'idle':
    case 'ready':
      return {
        strideLength: 1.6,
        dutyFactor: 0.75,
        reach: 0.06,
        knee: 0.1,
        bob: 0.01,
        bobCycles: 1,
        frontPhase: 0,
        hindPhase: 0.5,
      };
    case 'walk':
      // Four-beat, each foot falling separately.
      return {
        strideLength: 1.9,
        dutyFactor: 0.65,
        reach: 0.3,
        knee: 0.45,
        bob: 0.025,
        bobCycles: 2,
        frontPhase: 0,
        hindPhase: 0.25,
      };
    case 'trot':
      // Two-beat diagonal: the pairs move together.
      return {
        strideLength: 2.9,
        dutyFactor: 0.5,
        reach: 0.5,
        knee: 0.85,
        bob: 0.07,
        bobCycles: 2,
        frontPhase: 0,
        hindPhase: 0.5,
      };
    case 'canter':
      // Three-beat, with a moment of suspension.
      return {
        strideLength: 4.4,
        dutyFactor: 0.42,
        reach: 0.62,
        knee: 1.0,
        bob: 0.1,
        bobCycles: 1,
        frontPhase: 0,
        hindPhase: 0.34,
      };
    case 'gallop':
    case 'boost':
      // Four-beat with a long suspension: the fastest, flattest gait.
      return {
        strideLength: 5.6 + Math.min(speed - 14, 4) * 0.1,
        dutyFactor: 0.34,
        reach: 0.78,
        knee: 1.15,
        bob: 0.12,
        bobCycles: 1,
        frontPhase: 0,
        hindPhase: 0.42,
      };
    case 'stumble':
      return {
        strideLength: 1.4,
        dutyFactor: 0.7,
        reach: 0.55,
        knee: 1.3,
        bob: 0.16,
        bobCycles: 3,
        frontPhase: 0,
        hindPhase: 0.2,
      };
    case 'recovery':
    case 'landing':
      return {
        strideLength: 3.4,
        dutyFactor: 0.55,
        reach: 0.45,
        knee: 0.8,
        bob: 0.08,
        bobCycles: 2,
        frontPhase: 0,
        hindPhase: 0.4,
      };
    case 'deceleration':
      return {
        strideLength: 3.0,
        dutyFactor: 0.62,
        reach: 0.38,
        knee: 0.6,
        bob: 0.05,
        bobCycles: 2,
        frontPhase: 0,
        hindPhase: 0.45,
      };
    default:
      return {
        strideLength: 4.4,
        dutyFactor: 0.45,
        reach: 0.55,
        knee: 0.9,
        bob: 0.08,
        bobCycles: 1,
        frontPhase: 0,
        hindPhase: 0.4,
      };
  }
}

function damp(current: number, target: number, rate: number, dt: number): number {
  return current + (target - current) * (1 - Math.exp(-rate * Math.max(dt, 0.0001)));
}
