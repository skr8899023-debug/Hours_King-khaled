/**
 * Renderer and scene orchestration for the display.
 *
 * Owns the WebGL context, the lighting rig, the horse pool and the effect
 * pool. Horses are pooled rather than created per race: an event runs heats
 * back to back for hours, and allocating eight rigged models every ninety
 * seconds is how a venue machine ends up stuttering by the afternoon.
 */

import {
  ACESFilmicToneMapping,
  AmbientLight,
  Color,
  DirectionalLight,
  Fog,
  FogExp2,
  HemisphereLight,
  PointLight,
  Scene,
  SRGBColorSpace,
  Sprite,
  SpriteMaterial,
  Texture,
  WebGLRenderer,
} from 'three';

import {
  HORSE_SKINS,
  elevationAt,
  getStage,
  type Course,
  type StageDefinition,
} from '@riders/shared';

import type { HorseView } from '../net/prediction.js';
import { CameraDirector, type ShotName } from './camera.js';
import { HorseModel } from './horse.js';
import { qualityFor, type QualitySettings } from './quality.js';
import { World, laneZ } from './world.js';

/** Colours used for the per-seat marker above each horse. */
const SEAT_COLORS = [
  '#f2c66a',
  '#46bd8d',
  '#5b9fd4',
  '#d48e8e',
  '#b98ed4',
  '#e0a53c',
  '#7fd4c4',
  '#d4a17f',
];

interface HorseSlot {
  model: HorseModel;
  marker: Sprite;
  playerId: string;
  inUse: boolean;
}

export class RaceRenderer {
  readonly renderer: WebGLRenderer;
  readonly scene = new Scene();
  readonly director: CameraDirector;

  private world: World;
  private quality: QualitySettings;

  private readonly key: DirectionalLight;
  private readonly fill: HemisphereLight;
  private readonly ambient: AmbientLight;
  private readonly accents: PointLight[] = [];

  private readonly slots = new Map<string, HorseSlot>();
  private readonly freeSlots: HorseSlot[] = [];

  private course: Course | null = null;
  private stage: StageDefinition | null = null;
  private seatCount = 8;

  /** Slow motion factor, 1 = real time. Driven by the perfect-jump cue. */
  private timeScale = 1;
  private slowMotionUntil = 0;

  constructor(canvas: HTMLCanvasElement, quality: QualitySettings) {
    this.quality = quality;

    this.renderer = new WebGLRenderer({
      canvas,
      antialias: quality.antialias,
      powerPreference: 'high-performance',
      // The display is always full-screen and opaque; skipping alpha saves a
      // composite step on the venue machine.
      alpha: false,
      stencil: false,
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, quality.maxPixelRatio));
    this.renderer.outputColorSpace = SRGBColorSpace;
    this.renderer.toneMapping = ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.shadowMap.enabled = quality.shadows;

    this.director = new CameraDirector(window.innerWidth / window.innerHeight);

    this.key = new DirectionalLight(0xffffff, 1);
    this.key.castShadow = quality.shadows;
    this.key.shadow.mapSize.set(quality.shadowMapSize, quality.shadowMapSize);
    // A tight shadow frustum around the action: a course-wide one would waste
    // the whole map on empty track.
    this.key.shadow.camera.near = 1;
    this.key.shadow.camera.far = 120;
    this.key.shadow.camera.left = -40;
    this.key.shadow.camera.right = 40;
    this.key.shadow.camera.top = 30;
    this.key.shadow.camera.bottom = -20;
    this.key.shadow.bias = -0.0008;
    this.scene.add(this.key);
    this.scene.add(this.key.target);

    this.fill = new HemisphereLight(0xffffff, 0x444444, 0.5);
    this.scene.add(this.fill);

    this.ambient = new AmbientLight(0xffffff, 0.5);
    this.scene.add(this.ambient);

    this.world = new World(this.scene, quality);

    window.addEventListener('resize', () => this.resize());
    this.resize();
  }

  resize(): void {
    const width = window.innerWidth;
    const height = window.innerHeight;
    this.renderer.setSize(width, height, false);
    this.director.resize(width / height);
  }

  setQuality(quality: QualitySettings): void {
    this.quality = quality;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, quality.maxPixelRatio));
    this.renderer.shadowMap.enabled = quality.shadows;
    this.key.castShadow = quality.shadows;
    this.key.shadow.mapSize.set(quality.shadowMapSize, quality.shadowMapSize);
    this.world.setQuality(quality);

    // Accent lights are the first thing to go when the machine is struggling.
    for (let i = 0; i < this.accents.length; i++) {
      this.accents[i].visible = i < quality.extraLights;
    }
  }

  /** Load a course: rebuild the world and apply the stage's lighting. */
  loadCourse(course: Course, seatCount: number): void {
    this.course = course;
    this.stage = getStage(course.stageId);
    this.seatCount = Math.max(seatCount, 1);

    this.world.build(course, this.stage);
    this.applyAtmosphere(this.stage);
  }

  private applyAtmosphere(stage: StageDefinition): void {
    const a = stage.atmosphere;

    this.scene.background = new Color(a.skyHorizon);
    // Exponential fog reads better than linear on a long track: the horizon
    // fades continuously instead of hitting a visible wall.
    this.scene.fog = new FogExp2(new Color(a.fogColor), a.fogDensity);

    this.key.color = new Color(a.sunColor);
    this.key.intensity = a.sunIntensity;

    const elevation = (a.sunElevation * Math.PI) / 180;
    const azimuth = (a.sunAzimuth * Math.PI) / 180;
    this.key.position.set(
      Math.cos(elevation) * Math.cos(azimuth) * 60,
      Math.sin(elevation) * 60,
      Math.cos(elevation) * Math.sin(azimuth) * 60,
    );

    this.ambient.color = new Color(a.ambientColor);
    this.ambient.intensity = a.ambientIntensity;

    this.fill.color = new Color(a.skyTop);
    this.fill.groundColor = new Color(a.groundColor);
    this.fill.intensity = a.night ? 0.3 : 0.55;

    // Night stages get warm accent lights along the track; day stages do not
    // need them and should not pay for them.
    for (const light of this.accents) this.scene.remove(light);
    this.accents.length = 0;
    if (a.night) {
      for (let i = 0; i < this.quality.extraLights; i++) {
        const light = new PointLight(new Color(a.sunColor), 12, 70, 2);
        this.scene.add(light);
        this.accents.push(light);
      }
    }
  }

  // ── Horses ─────────────────────────────────────────────────────────────────

  private acquireSlot(view: HorseView): HorseSlot {
    const existing = this.slots.get(view.playerId);
    if (existing) return existing;

    let slot = this.freeSlots.pop();
    if (!slot) {
      const skin = HORSE_SKINS[view.seat % HORSE_SKINS.length];
      const accent = SEAT_COLORS[view.seat % SEAT_COLORS.length];
      const model = new HorseModel({ coat: skin.coat, mane: skin.mane, accent });
      const marker = makeSeatMarker(accent, view.seat + 1);
      this.scene.add(model.group);
      this.scene.add(marker);
      slot = { model, marker, playerId: view.playerId, inUse: true };
    }

    slot.playerId = view.playerId;
    slot.inUse = true;
    slot.model.group.visible = true;
    slot.marker.visible = true;
    this.slots.set(view.playerId, slot);
    return slot;
  }

  /** Release horses that are no longer in the race, back to the pool. */
  private releaseMissing(views: HorseView[]): void {
    const present = new Set(views.map((v) => v.playerId));
    for (const [playerId, slot] of this.slots) {
      if (present.has(playerId)) continue;
      slot.model.group.visible = false;
      slot.marker.visible = false;
      slot.inUse = false;
      this.slots.delete(playerId);
      this.freeSlots.push(slot);
    }
  }

  /** Update and draw one frame. */
  render(views: HorseView[], dt: number, now = performance.now()): void {
    if (!this.course || !this.stage) return;

    // Slow motion is a presentation effect only: the simulation on the server
    // never slows down, so the race clock is unaffected.
    if (now > this.slowMotionUntil && this.timeScale < 1) {
      this.timeScale = Math.min(1, this.timeScale + dt * 1.6);
    }
    const scaledDt = dt * this.timeScale;

    this.releaseMissing(views);

    // The leader anchors the camera, the shadow frustum and the LOD cull, so
    // it is computed *before* any per-horse work. Folding it into the same
    // loop was a real bug: horses processed early measured their distance
    // against a stale leadX of 0, and the whole field vanished the moment the
    // race passed the draw distance.
    const positions: number[] = [];
    let leadX = 0;
    for (const view of views) {
      positions.push(view.x);
      if (view.x > leadX) leadX = view.x;
    }
    const leadElevation = elevationAt(this.course, leadX);

    for (const view of views) {
      const slot = this.acquireSlot(view);
      const elevation = elevationAt(this.course, view.x);
      const z = laneZ(view.seat, this.seatCount);

      slot.model.group.position.x = view.x;
      slot.model.group.position.z = z;
      slot.model.update(view.state, view.v, view.gaitPhase, elevation + view.y, scaledDt);

      // Level of detail: horses far behind the leader stop being drawn.
      const distance = Math.abs(view.x - leadX);
      slot.model.group.visible = distance < this.quality.drawDistance;

      slot.marker.position.set(view.x, elevation + view.y + 2.7, z);
      slot.marker.visible = slot.model.group.visible && view.connected;
      // A disconnected rider's horse is dimmed so spectators can see at a
      // glance that the seat is being held, not that the rider gave up.
      slot.model.setOpacity(view.connected ? 1 : 0.45);
    }

    // The camera must not cut while anyone is judging a takeoff.
    const criticalWindow = views.some((v) => this.isApproachingObstacle(v));

    this.director.update(
      { positions, leadX, elevation: leadElevation, criticalWindow },
      scaledDt,
      now,
    );

    // Follow the action with the shadow frustum and the accent lights.
    this.key.position.x = leadX + 40;
    this.key.target.position.set(leadX, leadElevation, 0);
    this.key.target.updateMatrixWorld();

    for (let i = 0; i < this.accents.length; i++) {
      this.accents[i].position.set(
        leadX + (i - 1) * 28,
        elevationAt(this.course, leadX) + 7,
        i % 2 === 0 ? 11 : -11,
      );
    }

    this.world.update(scaledDt, this.director.camera.position.x);
    this.world.updateParallax(this.director.camera.position.x);

    this.renderer.render(this.scene, this.director.camera);
  }

  /** True when this horse is inside the window where it must judge a takeoff. */
  private isApproachingObstacle(view: HorseView): boolean {
    if (!this.course || view.y > 0) return false;
    for (const obstacle of this.course.obstacles) {
      if (obstacle.kind === 'gate') continue;
      const distance = obstacle.x - view.x;
      if (distance < -2) continue;
      if (distance > 16) return false;
      return distance > -2 && distance < 16;
    }
    return false;
  }

  /** Brief slow motion, used for a perfect jump. */
  triggerSlowMotion(durationMs = 700, scale = 0.35): void {
    this.timeScale = scale;
    this.slowMotionUntil = performance.now() + durationMs;
    this.director.request('slow_motion');
  }

  requestShot(shot: ShotName): void {
    this.director.request(shot);
  }

  cutTo(shot: ShotName): void {
    this.director.cut(shot);
  }

  shake(strength: number): void {
    this.director.impulse(strength);
  }

  dispose(): void {
    for (const slot of [...this.slots.values(), ...this.freeSlots]) {
      slot.model.dispose();
      this.scene.remove(slot.model.group);
      this.scene.remove(slot.marker);
      slot.marker.material.map?.dispose();
      slot.marker.material.dispose();
    }
    this.slots.clear();
    this.freeSlots.length = 0;
    this.world.dispose();
    this.renderer.dispose();
  }
}

/**
 * The floating seat marker above each horse. Drawn to a canvas once and used
 * as a sprite — cheap, and it stays readable at any camera distance because
 * sprites do not foreshorten.
 */
function makeSeatMarker(color: string, number: number): Sprite {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(64, 64, 46, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#0a0f1c';
    ctx.font = 'bold 62px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(number), 64, 68);
  }

  const texture = new Texture(canvas);
  texture.needsUpdate = true;
  texture.colorSpace = SRGBColorSpace;

  const sprite = new Sprite(new SpriteMaterial({ map: texture, depthTest: false, transparent: true }));
  sprite.scale.set(1.1, 1.1, 1);
  sprite.renderOrder = 100;
  return sprite;
}

export { qualityFor, Fog };
