/**
 * The world around the track: ground, obstacles, landmarks, weather.
 *
 * Everything here is built from the shared `Course` object, so what the
 * display draws and what the server simulates are the same track by
 * construction — an obstacle cannot appear on screen in a place the physics
 * does not have one.
 *
 * Instancing is used everywhere something repeats. A stage with 300 scattered
 * rocks is three draw calls, not three hundred.
 */

import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  Color,
  ConeGeometry,
  CylinderGeometry,
  DoubleSide,
  DynamicDrawUsage,
  Group,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  Object3D,
  PlaneGeometry,
  Points,
  PointsMaterial,
  Quaternion,
  Scene,
  Vector3,
} from 'three';

import {
  SURFACE_PROPERTIES,
  elevationAt,
  type Course,
  type Obstacle,
  type StageDefinition,
} from '@riders/shared';

import { Rng } from '@riders/shared';
import type { QualitySettings } from './quality.js';

/** Lane spacing across the track, metres. Eight lanes fit in ~11 m. */
export const LANE_WIDTH = 1.5;
const TRACK_HALF_WIDTH = 7.5;

export class World {
  readonly group = new Group();

  private trackMesh: Mesh | null = null;
  private readonly obstacleMeshes: InstancedMesh[] = [];
  private readonly decorations: Object3D[] = [];
  private readonly layers: Mesh[] = [];
  private weather: Points | null = null;
  private weatherVelocities: Float32Array | null = null;
  private disposables: { dispose(): void }[] = [];

  constructor(
    private readonly scene: Scene,
    private quality: QualitySettings,
  ) {
    this.scene.add(this.group);
  }

  /** Rebuild the whole world for a new course. */
  build(course: Course, stage: StageDefinition): void {
    this.clear();

    this.buildTrack(course, stage);
    this.buildObstacles(course, stage);
    this.buildCheckpoints(course, stage);
    this.buildFinish(course, stage);
    this.buildScatter(course, stage);
    this.buildBackdrop(stage);
    this.buildWeather(stage);
  }

  setQuality(quality: QualitySettings): void {
    this.quality = quality;
    for (let i = 0; i < this.layers.length; i++) {
      this.layers[i].visible = i < quality.backgroundLayers;
    }
    if (this.weather) this.weather.visible = quality.particleBudget > 0;
  }

  // ── Track ──────────────────────────────────────────────────────────────────

  /**
   * The track is one long ribbon whose vertices follow the course's elevation
   * profile, coloured per-vertex by surface type. One mesh, one draw call, and
   * the surface a rider can see is literally the surface the physics reads.
   */
  private buildTrack(course: Course, stage: StageDefinition): void {
    const step = 4; // metres per quad
    const segments = Math.ceil(course.length / step) + 1;

    const positions = new Float32Array(segments * 2 * 3);
    const colors = new Float32Array(segments * 2 * 3);
    const indices: number[] = [];

    const base = new Color(stage.atmosphere.groundColor);
    const tint = new Color();

    for (let i = 0; i < segments; i++) {
      const x = Math.min(i * step, course.length);
      const y = elevationAt(course, x);
      const surface = surfaceAt(course, x);

      // Each surface gets a distinct, readable shift off the stage's base
      // ground colour — soft sand should look soft before you run onto it.
      tint.copy(base);
      switch (surface) {
        case 'sand':
          tint.lerp(new Color('#d8bd8a'), 0.55);
          break;
        case 'wet':
          tint.lerp(new Color('#4d5f6b'), 0.5);
          break;
        case 'rock':
          tint.lerp(new Color('#7c7268'), 0.45);
          break;
        case 'grass':
          tint.lerp(new Color('#4d6b3e'), 0.55);
          break;
        case 'bridge':
          tint.lerp(new Color('#6b5a45'), 0.6);
          break;
        default:
          break;
      }

      for (const side of [0, 1]) {
        const index = (i * 2 + side) * 3;
        positions[index] = x;
        positions[index + 1] = y;
        positions[index + 2] = side === 0 ? -TRACK_HALF_WIDTH : TRACK_HALF_WIDTH;
        colors[index] = tint.r;
        colors[index + 1] = tint.g;
        colors[index + 2] = tint.b;
      }

      if (i < segments - 1) {
        const a = i * 2;
        indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      }
    }

    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(positions, 3));
    geometry.setAttribute('color', new BufferAttribute(colors, 3));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();

    const material = new MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.95,
      metalness: 0,
    });

    this.trackMesh = new Mesh(geometry, material);
    this.trackMesh.receiveShadow = this.quality.shadows;
    this.group.add(this.trackMesh);
    this.disposables.push(geometry, material);
  }

  // ── Obstacles ──────────────────────────────────────────────────────────────

  /**
   * Obstacles are instanced by kind. Their visual size is taken directly from
   * the course data, so what the rider judges their takeoff against is
   * exactly what the collision check uses.
   */
  private buildObstacles(course: Course, stage: StageDefinition): void {
    const byKind = new Map<string, Obstacle[]>();
    for (const obstacle of course.obstacles) {
      const list = byKind.get(obstacle.kind);
      if (list) list.push(obstacle);
      else byKind.set(obstacle.kind, [obstacle]);
    }

    const matrix = new Matrix4();
    const position = new Vector3();
    const quaternion = new Quaternion();
    const scale = new Vector3();

    for (const [kind, obstacles] of byKind) {
      const { geometry, material } = obstacleAsset(kind, stage);
      const mesh = new InstancedMesh(geometry, material, obstacles.length);
      mesh.castShadow = this.quality.shadows;
      mesh.receiveShadow = this.quality.shadows;
      mesh.instanceMatrix.setUsage(DynamicDrawUsage);

      obstacles.forEach((obstacle, i) => {
        const y = elevationAt(course, obstacle.x);
        // A pass-through gate straddles the whole track; a jump only spans
        // the racing line, which is what makes it readable as jumpable.
        const width = obstacle.kind === 'gate' ? TRACK_HALF_WIDTH * 2 : TRACK_HALF_WIDTH * 1.7;
        const height = Math.max(obstacle.height, obstacle.kind === 'gate' ? 3.2 : 0.14);

        position.set(obstacle.x + obstacle.width / 2, y + height / 2, 0);
        quaternion.identity();
        scale.set(obstacle.width, height, width);
        matrix.compose(position, quaternion, scale);
        mesh.setMatrixAt(i, matrix);
      });

      mesh.instanceMatrix.needsUpdate = true;
      this.group.add(mesh);
      this.obstacleMeshes.push(mesh);
      this.disposables.push(geometry, material);
    }
  }

  private buildCheckpoints(course: Course, stage: StageDefinition): void {
    const geometry = new BoxGeometry(0.25, 4.5, 0.25);
    const material = new MeshStandardMaterial({
      color: new Color(stage.atmosphere.sunColor),
      emissive: new Color(stage.atmosphere.sunColor),
      emissiveIntensity: stage.atmosphere.night ? 1.1 : 0.35,
      roughness: 0.5,
    });
    this.disposables.push(geometry, material);

    for (const checkpoint of course.checkpoints) {
      const y = elevationAt(course, checkpoint.x);
      for (const side of [-1, 1]) {
        const post = new Mesh(geometry, material);
        post.position.set(checkpoint.x, y + 2.25, side * (TRACK_HALF_WIDTH + 0.6));
        this.group.add(post);
        this.decorations.push(post);
      }
    }
  }

  /** The finish gate is the one landmark that must read from any distance. */
  private buildFinish(course: Course, stage: StageDefinition): void {
    const y = elevationAt(course, course.length);
    const gate = new Group();
    gate.position.set(course.length, y, 0);

    const postGeometry = new CylinderGeometry(0.3, 0.36, 7.5, 8);
    const goldMaterial = new MeshStandardMaterial({
      color: new Color('#d9a441'),
      emissive: new Color('#7a5410'),
      emissiveIntensity: stage.atmosphere.night ? 0.9 : 0.25,
      roughness: 0.35,
      metalness: 0.5,
    });
    this.disposables.push(postGeometry, goldMaterial);

    for (const side of [-1, 1]) {
      const post = new Mesh(postGeometry, goldMaterial);
      post.position.set(0, 3.75, side * (TRACK_HALF_WIDTH + 1));
      post.castShadow = this.quality.shadows;
      gate.add(post);
    }

    const beamGeometry = new BoxGeometry(0.8, 1.1, (TRACK_HALF_WIDTH + 1.4) * 2);
    const beam = new Mesh(beamGeometry, goldMaterial);
    beam.position.set(0, 7.3, 0);
    gate.add(beam);
    this.disposables.push(beamGeometry);

    // The finish line itself, painted on the track.
    const lineGeometry = new PlaneGeometry(1.2, TRACK_HALF_WIDTH * 2);
    const lineMaterial = new MeshBasicMaterial({ color: 0xffffff, side: DoubleSide });
    const line = new Mesh(lineGeometry, lineMaterial);
    line.rotation.x = -Math.PI / 2;
    line.position.set(0, 0.02, 0);
    gate.add(line);
    this.disposables.push(lineGeometry, lineMaterial);

    this.group.add(gate);
    this.decorations.push(gate);
  }

  // ── Scatter and backdrop ───────────────────────────────────────────────────

  /**
   * Scattered detail — rocks, vegetation, crowd blocks. Placed from the course
   * seed, so the same course always looks the same, and instanced so the count
   * costs draw calls rather than frames.
   */
  private buildScatter(course: Course, stage: StageDefinition): void {
    const count = this.quality.scatterCount;
    if (count <= 0) return;

    const rng = new Rng(course.seed).fork(0xd3c0);
    const { geometry, material } = scatterAsset(stage);
    const mesh = new InstancedMesh(geometry, material, count);
    mesh.castShadow = false;
    mesh.receiveShadow = false;

    const matrix = new Matrix4();
    const position = new Vector3();
    const quaternion = new Quaternion();
    const scale = new Vector3();

    for (let i = 0; i < count; i++) {
      const x = rng.range(0, course.length);
      const side = rng.chance(0.5) ? -1 : 1;
      // Always outside the racing surface — decoration must never be mistaken
      // for something the rider has to clear.
      const z = side * rng.range(TRACK_HALF_WIDTH + 1.5, TRACK_HALF_WIDTH + 26);
      const y = elevationAt(course, x);
      const size = rng.range(0.5, 2.4);

      position.set(x, y + size * 0.4, z);
      quaternion.setFromAxisAngle(new Vector3(0, 1, 0), rng.range(0, Math.PI * 2));
      scale.set(size, size * rng.range(0.7, 1.8), size);
      matrix.compose(position, quaternion, scale);
      mesh.setMatrixAt(i, matrix);
    }

    mesh.instanceMatrix.needsUpdate = true;
    this.group.add(mesh);
    this.decorations.push(mesh);
    this.disposables.push(geometry, material);
  }

  /**
   * Parallax backdrop. Four flat layers of silhouette, each tinted from the
   * stage palette and moved at a different rate by the camera — cheap, and it
   * is what actually creates the sense of place and depth.
   */
  private buildBackdrop(stage: StageDefinition): void {
    const colors = stage.atmosphere.layerColors;
    for (let i = 0; i < colors.length; i++) {
      const depth = 60 + i * 55;
      const height = 26 + i * 16;
      const geometry = skylineGeometry(stage, i, 900, height);
      const material = new MeshBasicMaterial({
        color: new Color(colors[colors.length - 1 - i]),
        transparent: true,
        opacity: 0.92 - i * 0.06,
        depthWrite: false,
        side: DoubleSide,
      });
      const layer = new Mesh(geometry, material);
      layer.position.set(0, 0, -depth);
      layer.renderOrder = -10 + i;
      layer.visible = i < this.quality.backgroundLayers;
      this.group.add(layer);
      this.layers.push(layer);
      this.disposables.push(geometry, material);
    }
  }

  /** Weather and airborne dust, as a single pooled point cloud. */
  private buildWeather(stage: StageDefinition): void {
    const intensity = stage.atmosphere.weatherIntensity;
    const count = Math.floor(this.quality.particleBudget * intensity);
    if (count <= 0 || stage.atmosphere.weather === 'clear') return;

    const positions = new Float32Array(count * 3);
    const velocities = new Float32Array(count * 3);
    const rng = new Rng(0xfeed).fork(stage.order);

    for (let i = 0; i < count; i++) {
      positions[i * 3] = rng.range(-40, 120);
      positions[i * 3 + 1] = rng.range(0, 30);
      positions[i * 3 + 2] = rng.range(-40, 40);

      switch (stage.atmosphere.weather) {
        case 'light_rain':
          velocities[i * 3] = rng.range(-1, -0.2);
          velocities[i * 3 + 1] = rng.range(-14, -9);
          velocities[i * 3 + 2] = 0;
          break;
        case 'dust':
          velocities[i * 3] = rng.range(-3.5, -1);
          velocities[i * 3 + 1] = rng.range(-0.4, 0.5);
          velocities[i * 3 + 2] = rng.range(-0.3, 0.3);
          break;
        case 'sea_spray':
          velocities[i * 3] = rng.range(-2, 0.5);
          velocities[i * 3 + 1] = rng.range(-1.2, 0.8);
          velocities[i * 3 + 2] = rng.range(-0.5, 0.5);
          break;
        default: // light_fog, night_clear — drifting motes
          velocities[i * 3] = rng.range(-0.8, -0.1);
          velocities[i * 3 + 1] = rng.range(-0.15, 0.25);
          velocities[i * 3 + 2] = rng.range(-0.2, 0.2);
      }
    }

    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(positions, 3));

    const material = new PointsMaterial({
      color: new Color(weatherColor(stage.atmosphere.weather)),
      size: stage.atmosphere.weather === 'light_rain' ? 0.09 : 0.16,
      transparent: true,
      opacity: stage.atmosphere.weather === 'light_rain' ? 0.55 : 0.32,
      depthWrite: false,
      sizeAttenuation: true,
    });

    this.weather = new Points(geometry, material);
    this.weather.frustumCulled = false;
    this.weatherVelocities = velocities;
    this.group.add(this.weather);
    this.disposables.push(geometry, material);
  }

  /** Move the weather with the camera so the field never runs out ahead. */
  update(dt: number, cameraX: number): void {
    if (!this.weather || !this.weatherVelocities) return;
    const attribute = this.weather.geometry.getAttribute('position') as BufferAttribute;
    const positions = attribute.array as Float32Array;
    const velocities = this.weatherVelocities;

    for (let i = 0; i < positions.length; i += 3) {
      positions[i] += velocities[i] * dt;
      positions[i + 1] += velocities[i + 1] * dt;
      positions[i + 2] += velocities[i + 2] * dt;

      // Recycle rather than allocate: the pool is fixed for the whole race.
      if (positions[i + 1] < -2) positions[i + 1] = 30;
      if (positions[i + 1] > 32) positions[i + 1] = 0;
      const relative = positions[i] - cameraX;
      if (relative < -60) positions[i] = cameraX + 120;
      if (relative > 140) positions[i] = cameraX - 40;
    }

    attribute.needsUpdate = true;
  }

  /** Parallax: layers slide against the camera at depth-dependent rates. */
  updateParallax(cameraX: number): void {
    for (let i = 0; i < this.layers.length; i++) {
      const factor = 0.86 - i * 0.16;
      this.layers[i].position.x = cameraX * factor;
    }
  }

  clear(): void {
    for (const mesh of this.obstacleMeshes) {
      this.group.remove(mesh);
      mesh.dispose();
    }
    this.obstacleMeshes.length = 0;

    for (const node of this.decorations) this.group.remove(node);
    this.decorations.length = 0;

    for (const layer of this.layers) this.group.remove(layer);
    this.layers.length = 0;

    if (this.trackMesh) {
      this.group.remove(this.trackMesh);
      this.trackMesh = null;
    }
    if (this.weather) {
      this.group.remove(this.weather);
      this.weather = null;
      this.weatherVelocities = null;
    }

    for (const item of this.disposables) item.dispose();
    this.disposables = [];
  }

  dispose(): void {
    this.clear();
    this.scene.remove(this.group);
  }
}

// ─── Assets ──────────────────────────────────────────────────────────────────

function surfaceAt(course: Course, x: number): string {
  let current = course.terrain[0];
  for (const segment of course.terrain) {
    if (segment.x > x) break;
    current = segment;
  }
  return current?.surface ?? 'firm';
}

function obstacleAsset(
  kind: string,
  stage: StageDefinition,
): { geometry: BufferGeometry; material: MeshStandardMaterial } {
  const night = stage.atmosphere.night;

  switch (kind) {
    case 'gate':
      return {
        geometry: new BoxGeometry(1, 1, 1),
        material: new MeshStandardMaterial({
          color: new Color('#5b9fd4'),
          emissive: new Color('#2d6f9e'),
          emissiveIntensity: night ? 1.6 : 0.6,
          transparent: true,
          opacity: 0.32,
          roughness: 0.2,
          side: DoubleSide,
        }),
      };
    case 'rockfall':
      return {
        geometry: new ConeGeometry(0.6, 1, 5),
        material: new MeshStandardMaterial({ color: new Color('#8a6141'), roughness: 0.95 }),
      };
    case 'log':
      return {
        geometry: new CylinderGeometry(0.5, 0.5, 1, 8),
        material: new MeshStandardMaterial({ color: new Color('#5c4327'), roughness: 0.9 }),
      };
    case 'water':
      return {
        geometry: new BoxGeometry(1, 1, 1),
        material: new MeshStandardMaterial({
          color: new Color('#2f7f9e'),
          roughness: 0.15,
          metalness: 0.35,
          transparent: true,
          opacity: 0.75,
        }),
      };
    case 'ditch':
    case 'bridge_gap':
      return {
        geometry: new BoxGeometry(1, 1, 1),
        material: new MeshStandardMaterial({ color: new Color('#241d16'), roughness: 1 }),
      };
    case 'barrier':
      return {
        geometry: new BoxGeometry(1, 1, 1),
        material: new MeshStandardMaterial({
          color: new Color('#e2e6ea'),
          emissive: new Color(night ? '#556' : '#000'),
          emissiveIntensity: night ? 0.5 : 0,
          roughness: 0.55,
        }),
      };
    default: // hurdle — the classic equestrian silhouette
      return {
        geometry: new BoxGeometry(1, 1, 1),
        material: new MeshStandardMaterial({
          color: new Color('#c8452f'),
          emissive: new Color(night ? '#4a1810' : '#000'),
          emissiveIntensity: night ? 0.6 : 0,
          roughness: 0.6,
        }),
      };
  }
}

function scatterAsset(stage: StageDefinition): {
  geometry: BufferGeometry;
  material: MeshStandardMaterial;
} {
  switch (stage.mechanic) {
    case 'low_traction': // Asir — juniper and terrace vegetation
      return {
        geometry: new ConeGeometry(0.5, 1.6, 6),
        material: new MeshStandardMaterial({ color: new Color('#3f5c34'), roughness: 0.95 }),
      };
    case 'branching': // AlUla — sandstone
      return {
        geometry: new BoxGeometry(1, 1, 1),
        material: new MeshStandardMaterial({ color: new Color('#a9764b'), roughness: 1 }),
      };
    case 'speed_gates': // Riyadh — crowd blocks and city furniture
      return {
        geometry: new BoxGeometry(0.6, 1.7, 0.6),
        material: new MeshStandardMaterial({
          color: new Color('#3d4c7a'),
          emissive: new Color('#1a2340'),
          emissiveIntensity: 0.8,
          roughness: 0.7,
        }),
      };
    case 'crosswind':
    case 'mixed_surface': // coastal palms
      return {
        geometry: new ConeGeometry(0.7, 2.2, 5),
        material: new MeshStandardMaterial({ color: new Color('#4b6b3f'), roughness: 0.9 }),
      };
    default:
      return {
        geometry: new ConeGeometry(0.6, 1.4, 5),
        material: new MeshStandardMaterial({ color: new Color('#6b6152'), roughness: 0.95 }),
      };
  }
}

/**
 * A skyline silhouette for one parallax layer, generated from the stage's
 * landmark list so Riyadh reads as towers and AlUla reads as sandstone —
 * deterministic, so the horizon does not reshuffle between heats.
 */
function skylineGeometry(
  stage: StageDefinition,
  layer: number,
  width: number,
  height: number,
): BufferGeometry {
  const rng = new Rng(stage.order * 1000 + layer).fork(0x51ee);
  const positions: number[] = [];
  const step = 18;
  const columns = Math.ceil(width / step);
  const startX = -width / 2;

  let previousTop = height * 0.4;

  for (let i = 0; i < columns; i++) {
    const x0 = startX + i * step;
    const x1 = x0 + step;

    let top: number;
    switch (stage.mechanic) {
      case 'speed_gates':
        // City: sharp, varied tower heights.
        top = rng.chance(0.3) ? height * rng.range(0.7, 1.05) : height * rng.range(0.25, 0.6);
        break;
      case 'branching':
        // Canyon: broad mesas with flat tops.
        top = previousTop * 0.6 + height * rng.range(0.45, 0.95) * 0.4;
        break;
      case 'elevation':
      case 'low_traction':
        // Mountains: continuous ridgelines.
        top = previousTop * 0.7 + height * rng.range(0.35, 1.0) * 0.3;
        break;
      default:
        // Coast: low, gentle horizon.
        top = previousTop * 0.75 + height * rng.range(0.12, 0.4) * 0.25;
    }
    previousTop = top;

    // Two triangles per column, from the ground up to the silhouette.
    positions.push(x0, 0, 0, x1, 0, 0, x1, top, 0);
    positions.push(x0, 0, 0, x1, top, 0, x0, top, 0);
  }

  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
  return geometry;
}

function weatherColor(weather: string): string {
  switch (weather) {
    case 'light_rain':
      return '#c3d4dd';
    case 'dust':
      return '#d8b98a';
    case 'sea_spray':
      return '#dbeaf2';
    case 'night_clear':
      return '#9fc4ff';
    default:
      return '#e2e8ee';
  }
}

/** Re-exported so the scene can place lane offsets consistently. */
export function laneZ(seat: number, seatCount: number): number {
  const span = (seatCount - 1) * LANE_WIDTH;
  return seat * LANE_WIDTH - span / 2;
}

export { SURFACE_PROPERTIES };
