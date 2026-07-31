/**
 * Renderer and scene orchestration for the display.
 *
 * Owns the WebGL context, the lighting rig, the horse pool and the effect
 * pool. Horses are pooled rather than created per race: an event runs heats
 * back to back for hours, and allocating eight rigged models every ninety
 * seconds is how a venue machine ends up stuttering by the afternoon.
 */
import { Fog, Scene, WebGLRenderer } from 'three';
import { type Course } from '@riders/shared';
import type { HorseView } from '../net/prediction.js';
import { CameraDirector, type ShotName } from './camera.js';
import { qualityFor, type QualitySettings } from './quality.js';
export declare class RaceRenderer {
    readonly renderer: WebGLRenderer;
    readonly scene: Scene;
    readonly director: CameraDirector;
    private world;
    private quality;
    private readonly key;
    private readonly fill;
    private readonly ambient;
    private readonly accents;
    private readonly slots;
    private readonly freeSlots;
    private course;
    private stage;
    private seatCount;
    /** Slow motion factor, 1 = real time. Driven by the perfect-jump cue. */
    private timeScale;
    private slowMotionUntil;
    constructor(canvas: HTMLCanvasElement, quality: QualitySettings);
    resize(): void;
    setQuality(quality: QualitySettings): void;
    /** Load a course: rebuild the world and apply the stage's lighting. */
    loadCourse(course: Course, seatCount: number): void;
    private applyAtmosphere;
    private acquireSlot;
    /** Release horses that are no longer in the race, back to the pool. */
    private releaseMissing;
    /** Update and draw one frame. */
    render(views: HorseView[], dt: number, now?: number): void;
    /** True when this horse is inside the window where it must judge a takeoff. */
    private isApproachingObstacle;
    /** Brief slow motion, used for a perfect jump. */
    triggerSlowMotion(durationMs?: number, scale?: number): void;
    requestShot(shot: ShotName): void;
    cutTo(shot: ShotName): void;
    shake(strength: number): void;
    dispose(): void;
}
export { qualityFor, Fog };
//# sourceMappingURL=scene.d.ts.map