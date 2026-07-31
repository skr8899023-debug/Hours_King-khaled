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
import { Group } from 'three';
import type { HorseState } from '@riders/shared';
export interface HorseAppearance {
    coat: string;
    mane: string;
    /** Seat colour, used for the rider silks and the position marker. */
    accent: string;
}
export declare class HorseModel {
    readonly group: Group<import("three").Object3DEventMap>;
    private readonly legs;
    private readonly neck;
    private readonly head;
    private readonly maneSegments;
    private readonly tailSegments;
    private readonly bodyGroup;
    private readonly rider;
    private readonly materials;
    /** Continuous gait phase in turns, advanced by distance travelled. */
    private phase;
    private lean;
    private bob;
    constructor(appearance: HorseAppearance, detail?: 'full' | 'simple');
    private material;
    /**
     * Advance the animation.
     *
     * `distance` is metres travelled — driving the gait from distance rather
     * than from time is what keeps the hooves from skating when the horse
     * speeds up or slows down.
     */
    update(state: HorseState, speed: number, distance: number, height: number, dt: number): void;
    setOpacity(opacity: number): void;
    dispose(): void;
}
//# sourceMappingURL=horse.d.ts.map