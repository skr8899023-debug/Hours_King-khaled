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
import { Group, Scene } from 'three';
import { SURFACE_PROPERTIES, type Course, type StageDefinition } from '@riders/shared';
import type { QualitySettings } from './quality.js';
/** Lane spacing across the track, metres. Eight lanes fit in ~11 m. */
export declare const LANE_WIDTH = 1.5;
export declare class World {
    private readonly scene;
    private quality;
    readonly group: Group<import("three").Object3DEventMap>;
    private trackMesh;
    private readonly obstacleMeshes;
    private readonly decorations;
    private readonly layers;
    private weather;
    private weatherVelocities;
    private disposables;
    constructor(scene: Scene, quality: QualitySettings);
    /** Rebuild the whole world for a new course. */
    build(course: Course, stage: StageDefinition): void;
    setQuality(quality: QualitySettings): void;
    /**
     * The track is one long ribbon whose vertices follow the course's elevation
     * profile, coloured per-vertex by surface type. One mesh, one draw call, and
     * the surface a rider can see is literally the surface the physics reads.
     */
    private buildTrack;
    /**
     * Obstacles are instanced by kind. Their visual size is taken directly from
     * the course data, so what the rider judges their takeoff against is
     * exactly what the collision check uses.
     */
    private buildObstacles;
    private buildCheckpoints;
    /** The finish gate is the one landmark that must read from any distance. */
    private buildFinish;
    /**
     * Scattered detail — rocks, vegetation, crowd blocks. Placed from the course
     * seed, so the same course always looks the same, and instanced so the count
     * costs draw calls rather than frames.
     */
    private buildScatter;
    /**
     * Parallax backdrop. Four flat layers of silhouette, each tinted from the
     * stage palette and moved at a different rate by the camera — cheap, and it
     * is what actually creates the sense of place and depth.
     */
    private buildBackdrop;
    /** Weather and airborne dust, as a single pooled point cloud. */
    private buildWeather;
    /** Move the weather with the camera so the field never runs out ahead. */
    update(dt: number, cameraX: number): void;
    /** Parallax: layers slide against the camera at depth-dependent rates. */
    updateParallax(cameraX: number): void;
    clear(): void;
    dispose(): void;
}
/** Re-exported so the scene can place lane offsets consistently. */
export declare function laneZ(seat: number, seatCount: number): number;
export { SURFACE_PROPERTIES };
//# sourceMappingURL=world.d.ts.map