/**
 * Render quality tiers.
 *
 * `event` is the tier the main venue machine runs: it assumes a real GPU and
 * a fixed 1080p/4K display, and spends its budget on shadow quality and
 * particle count rather than on resolution scaling. `auto` measures the
 * device once at startup and then watches the frame time, stepping down if
 * the machine cannot hold the target — a race that drops frames at the
 * finish is worse than one that ran a tier lower throughout.
 */

export type QualityTier = 'low' | 'medium' | 'high' | 'event';

export interface QualitySettings {
  tier: QualityTier;
  /** Device pixel ratio ceiling. */
  maxPixelRatio: number;
  shadows: boolean;
  shadowMapSize: number;
  /** Real-time lights beyond the key/fill pair. */
  extraLights: number;
  /** Parallax background layers drawn. */
  backgroundLayers: number;
  /** Instanced scatter (rocks, vegetation, crowd) per stage. */
  scatterCount: number;
  /** Live particles in the weather and effect pools. */
  particleBudget: number;
  antialias: boolean;
  /** Draw distance along the track, metres. */
  drawDistance: number;
  /** Level-of-detail distance for full-detail horses, metres. */
  horseLodDistance: number;
}

const TIERS: Record<QualityTier, QualitySettings> = {
  low: {
    tier: 'low',
    maxPixelRatio: 1,
    shadows: false,
    shadowMapSize: 512,
    extraLights: 0,
    backgroundLayers: 2,
    scatterCount: 40,
    particleBudget: 120,
    antialias: false,
    drawDistance: 120,
    horseLodDistance: 25,
  },
  medium: {
    tier: 'medium',
    maxPixelRatio: 1.25,
    shadows: true,
    shadowMapSize: 1024,
    extraLights: 1,
    backgroundLayers: 3,
    scatterCount: 110,
    particleBudget: 320,
    antialias: true,
    drawDistance: 180,
    horseLodDistance: 45,
  },
  high: {
    tier: 'high',
    maxPixelRatio: 1.75,
    shadows: true,
    shadowMapSize: 2048,
    extraLights: 2,
    backgroundLayers: 4,
    scatterCount: 220,
    particleBudget: 700,
    antialias: true,
    drawDistance: 260,
    horseLodDistance: 80,
  },
  event: {
    tier: 'event',
    maxPixelRatio: 2,
    shadows: true,
    shadowMapSize: 2048,
    extraLights: 3,
    backgroundLayers: 4,
    scatterCount: 320,
    particleBudget: 1100,
    antialias: true,
    drawDistance: 320,
    horseLodDistance: 120,
  },
};

export function qualityFor(tier: QualityTier): QualitySettings {
  return { ...TIERS[tier] };
}

/** One-off capability probe, used when the quality setting is `auto`. */
export function detectQuality(): QualityTier {
  const cores = navigator.hardwareConcurrency ?? 4;
  const memory = (navigator as { deviceMemory?: number }).deviceMemory ?? 4;
  const isMobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
  const wide = window.screen.width >= 1920;

  if (isMobile) return cores >= 6 && memory >= 4 ? 'medium' : 'low';
  if (cores >= 8 && memory >= 8 && wide) return 'event';
  if (cores >= 6 && memory >= 8) return 'high';
  if (cores >= 4) return 'medium';
  return 'low';
}

const ORDER: QualityTier[] = ['low', 'medium', 'high', 'event'];

/**
 * Watches frame time and steps the tier down when the machine cannot hold the
 * target. It never steps *up* mid-race: a quality change during a race is a
 * visible pop, and one is tolerable where a repeated oscillation is not.
 */
export class AdaptiveQuality {
  private samples: number[] = [];
  private lastChangeAt = 0;
  private locked = false;

  constructor(
    private tier: QualityTier,
    private readonly onChange: (settings: QualitySettings) => void,
    /** Frames per second below which the tier steps down. */
    private readonly floorFps = 45,
  ) {}

  /** Freeze the tier — used during results and podium so nothing pops. */
  lock(locked: boolean): void {
    this.locked = locked;
  }

  sample(deltaMs: number, now = performance.now()): void {
    if (this.locked) return;
    this.samples.push(deltaMs);
    if (this.samples.length < 120) return;

    const sorted = [...this.samples].sort((a, b) => a - b);
    // The 90th percentile, not the mean: a race is judged on its worst
    // moments, and the mean hides exactly the stutter players notice.
    const p90 = sorted[Math.floor(sorted.length * 0.9)];
    this.samples = [];

    const fps = 1000 / p90;
    if (fps >= this.floorFps) return;
    if (now - this.lastChangeAt < 6000) return;

    const index = ORDER.indexOf(this.tier);
    if (index <= 0) return;

    this.tier = ORDER[index - 1];
    this.lastChangeAt = now;
    this.onChange(qualityFor(this.tier));
  }

  current(): QualityTier {
    return this.tier;
  }
}
