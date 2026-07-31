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
export declare function qualityFor(tier: QualityTier): QualitySettings;
/** One-off capability probe, used when the quality setting is `auto`. */
export declare function detectQuality(): QualityTier;
/**
 * Watches frame time and steps the tier down when the machine cannot hold the
 * target. It never steps *up* mid-race: a quality change during a race is a
 * visible pop, and one is tolerable where a repeated oscillation is not.
 */
export declare class AdaptiveQuality {
    private tier;
    private readonly onChange;
    /** Frames per second below which the tier steps down. */
    private readonly floorFps;
    private samples;
    private lastChangeAt;
    private locked;
    constructor(tier: QualityTier, onChange: (settings: QualitySettings) => void, 
    /** Frames per second below which the tier steps down. */
    floorFps?: number);
    /** Freeze the tier — used during results and podium so nothing pops. */
    lock(locked: boolean): void;
    sample(deltaMs: number, now?: number): void;
    current(): QualityTier;
}
//# sourceMappingURL=quality.d.ts.map