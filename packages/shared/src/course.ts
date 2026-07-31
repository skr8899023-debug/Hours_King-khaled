/**
 * Deterministic course generation.
 *
 * `buildCourse(stageId, seed)` is a pure function: the same arguments always
 * produce the same course, on the server, on every client, and on a replay
 * six months later. Fairness depends on it — every racer in a match receives
 * the same seed and therefore the same obstacles, terrain and checkpoints.
 */

import { SIM_VERSION } from './constants.js';
import { Rng } from './rng.js';
import { getStage } from './stages.js';
import type {
  Checkpoint,
  Course,
  Obstacle,
  ObstacleKind,
  RouteBranch,
  StageId,
  SurfaceType,
  TerrainSegment,
} from './types.js';

/** Physical behaviour of each surface. Read by the simulation every tick. */
export const SURFACE_PROPERTIES: Record<
  SurfaceType,
  { drag: number; traction: number; hoofSound: string }
> = {
  // drag: m/s² of resistance at full gallop. traction: landing stability 0..1.
  firm: { drag: 0.0, traction: 1.0, hoofSound: 'hoof_firm' },
  sand: { drag: 1.9, traction: 0.88, hoofSound: 'hoof_sand' },
  wet: { drag: 0.7, traction: 0.72, hoofSound: 'hoof_wet' },
  rock: { drag: 0.4, traction: 0.94, hoofSound: 'hoof_rock' },
  grass: { drag: 0.6, traction: 0.9, hoofSound: 'hoof_grass' },
  bridge: { drag: 0.1, traction: 0.85, hoofSound: 'hoof_bridge' },
};

/** Metres of clear run-up before the first obstacle, so nobody is ambushed. */
const START_CLEARANCE_M = 90;
/** Metres of clear run-in to the finish line, so the finish is always clean. */
const FINISH_CLEARANCE_M = 70;

export function buildCourse(stageId: StageId, seed: number): Course {
  const stage = getStage(stageId);
  const length = stage.length;

  const terrainRng = new Rng(seed).fork(0x7e12);
  const obstacleRng = new Rng(seed).fork(0x0b57);
  const branchRng = new Rng(seed).fork(0x39a1);

  const terrain = generateTerrain(stage, terrainRng, length);
  const branches = generateBranches(stage, branchRng, length);
  const obstacles = generateObstacles(stage, obstacleRng, length, branches);
  const checkpoints = generateCheckpoints(stage.checkpointCount, length);

  return {
    stageId,
    seed,
    simVersion: SIM_VERSION,
    length,
    obstacles,
    terrain,
    checkpoints,
    branches,
  };
}

function generateTerrain(
  stage: ReturnType<typeof getStage>,
  rng: Rng,
  length: number,
): TerrainSegment[] {
  const profile = stage.terrain;
  const surfaces = profile.surfaces.map((s) => s.surface);
  const weights = profile.surfaces.map((s) => s.weight);

  const segments: TerrainSegment[] = [];
  let x = 0;
  let previousSlope = 0;

  while (x < length) {
    const segLength = Math.min(
      rng.range(profile.segmentMin, profile.segmentMax),
      length - x,
    );

    // Slopes walk rather than jump, so the terrain silhouette reads as a
    // continuous landform instead of a sawtooth.
    const target = rng.range(profile.slopeMin, profile.slopeMax);
    const slope = previousSlope * 0.35 + target * 0.65;

    segments.push({
      x,
      length: segLength,
      slope: x < START_CLEARANCE_M ? slope * 0.25 : slope,
      surface: rng.weighted(surfaces, weights),
    });

    previousSlope = slope;
    x += segLength;
  }

  // The final stretch is always flat and firm: the finish must be fair.
  const last = segments[segments.length - 1];
  if (last) {
    last.slope = 0;
    last.surface = 'firm';
  }
  return segments;
}

function generateBranches(
  stage: ReturnType<typeof getStage>,
  rng: Rng,
  length: number,
): RouteBranch[] {
  const count = Math.floor(stage.mechanicParams.branchCount ?? 0);
  if (count <= 0) return [];

  const shortcut = stage.mechanicParams.shortcutMetres ?? 40;
  const branches: RouteBranch[] = [];
  // Branches are spread evenly through the middle 70% of the course so no
  // branch overlaps the start clearance or the finish run-in.
  const usable = length - START_CLEARANCE_M - FINISH_CLEARANCE_M;
  const slot = usable / count;

  for (let i = 0; i < count; i++) {
    const slotStart = START_CLEARANCE_M + slot * i;
    const entryX = slotStart + rng.range(0.1, 0.35) * slot;
    const branchLength = rng.range(0.3, 0.45) * slot;
    branches.push({
      index: i,
      entryX,
      exitX: entryX + branchLength,
      shortcutMetres: shortcut,
      label: { ar: `مسار ${i + 1}`, en: `Route ${i + 1}` },
    });
  }
  return branches;
}

function generateObstacles(
  stage: ReturnType<typeof getStage>,
  rng: Rng,
  length: number,
  branches: RouteBranch[],
): Obstacle[] {
  const profile = stage.obstacles;
  const kinds = profile.kinds.map((k) => k.kind);
  const weights = profile.kinds.map((k) => k.weight);
  const shortcutDensity = stage.mechanicParams.shortcutDensity ?? 1;

  const obstacles: Obstacle[] = [];
  let x = START_CLEARANCE_M;
  const limit = length - FINISH_CLEARANCE_M;

  while (x < limit) {
    const branch = branches.find((b) => x >= b.entryX && x < b.exitX);
    const densityFactor = branch ? shortcutDensity : 1;
    const branchIndex = branch ? branch.index + 1 : 0;

    const kind = rng.weighted(kinds, weights);
    const first = sizeObstacle(kind, profile, rng);
    push(obstacles, kind, x, first.width, first.height, branchIndex);

    // Combinations: a second (and rarely third) element close behind the
    // first. They share the same approach, so clearing them is one decision
    // made well rather than two decisions made separately.
    let comboX = x;
    let comboWidth = first.width;
    if (rng.chance(profile.comboChance * densityFactor)) {
      const gap = rng.range(11.5, 16.0);
      comboX = comboX + comboWidth + gap;
      if (comboX < limit) {
        const second = sizeObstacle(kind, profile, rng);
        push(obstacles, kind, comboX, second.width, second.height, branchIndex);
        comboWidth = second.width;
      }
      if (rng.chance(0.25 * densityFactor)) {
        const gap2 = rng.range(11.5, 15.0);
        comboX = comboX + comboWidth + gap2;
        if (comboX < limit) {
          const third = sizeObstacle(kind, profile, rng);
          push(obstacles, kind, comboX, third.width, third.height, branchIndex);
          comboWidth = third.width;
        }
      }
    }

    const spacing = rng.range(profile.spacingMin, profile.spacingMax) / densityFactor;
    x = comboX + comboWidth + spacing;
  }

  obstacles.sort((a, b) => a.x - b.x);
  obstacles.forEach((o, i) => (o.index = i));
  return obstacles;
}

/**
 * Obstacle silhouettes. Height and width are not interchangeable knobs: a
 * ditch is a *reach* problem and a hurdle is a *height* problem, and they ask
 * the rider for different things on the approach. Sizing them from one shared
 * range would flatten that difference into a single generic wall.
 */
function sizeObstacle(
  kind: ObstacleKind,
  profile: ReturnType<typeof getStage>['obstacles'],
  rng: Rng,
): { width: number; height: number } {
  switch (kind) {
    case 'gate':
      // Ridden through, never jumped.
      return { width: rng.range(1.0, 1.6), height: 0 };
    case 'ditch':
      return { width: rng.range(1.9, 3.2), height: rng.range(0.12, 0.3) };
    case 'water':
      return { width: rng.range(1.6, 2.8), height: rng.range(0.1, 0.25) };
    case 'bridge_gap':
      return { width: rng.range(1.7, 2.6), height: rng.range(0.08, 0.2) };
    case 'log':
      return { width: rng.range(0.9, 1.5), height: rng.range(profile.heightMin, profile.heightMax) };
    default:
      return {
        width: rng.range(profile.widthMin, Math.min(profile.widthMax, 2.0)),
        height: rng.range(profile.heightMin, profile.heightMax),
      };
  }
}

const SOLID_KINDS = new Set(['rockfall', 'log']);

function push(
  out: Obstacle[],
  kind: Obstacle['kind'],
  x: number,
  width: number,
  height: number,
  branch: number,
): void {
  out.push({
    index: out.length,
    kind,
    x,
    width,
    height,
    branch,
    solid: SOLID_KINDS.has(kind),
  });
}

function generateCheckpoints(count: number, length: number): Checkpoint[] {
  const checkpoints: Checkpoint[] = [];
  for (let i = 1; i <= count; i++) {
    checkpoints.push({ index: i - 1, x: (length * i) / (count + 1) });
  }
  return checkpoints;
}

// ─── Course queries used by the simulation (hot path) ────────────────────────

/** Terrain segment containing `x`. Falls back to the nearest edge segment. */
export function terrainAt(course: Course, x: number): TerrainSegment {
  const segments = course.terrain;
  // Linear scan is fine: courses have <40 segments and racers move forward,
  // but we binary-search anyway so replays that seek stay cheap.
  let lo = 0;
  let hi = segments.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (segments[mid].x <= x) lo = mid;
    else hi = mid - 1;
  }
  return segments[lo];
}

/**
 * First obstacle at or ahead of `x` on the racer's branch, within `maxAhead`.
 * Returns null when the track ahead is clear.
 */
export function nextObstacle(
  course: Course,
  x: number,
  branch: number,
  maxAhead: number,
): Obstacle | null {
  for (const o of course.obstacles) {
    if (o.x + o.width < x) continue;
    if (o.x > x + maxAhead) return null;
    if (o.branch !== 0 && o.branch !== branch) continue;
    if (o.branch === 0 || o.branch === branch) return o;
  }
  return null;
}

/** Index of the first obstacle whose trailing edge is at or beyond `x`. */
export function firstObstacleIndexFrom(course: Course, x: number): number {
  let lo = 0;
  let hi = course.obstacles.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (course.obstacles[mid].x + course.obstacles[mid].width < x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Cumulative elevation at `x`, used by the renderer to place the track. */
export function elevationAt(course: Course, x: number): number {
  let elevation = 0;
  for (const seg of course.terrain) {
    if (seg.x >= x) break;
    const span = Math.min(seg.length, x - seg.x);
    elevation += span * seg.slope;
  }
  return elevation;
}
