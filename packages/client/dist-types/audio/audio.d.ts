/**
 * Audio engine.
 *
 * Everything is synthesised with the Web Audio API rather than streamed from
 * sample files. That is a deliberate deployment choice: an exhibition machine
 * may be running from a local build with no network, and a museum install may
 * be redeployed by someone who cannot re-upload a media bundle. Synthesised
 * audio has no assets to lose, decodes instantly, and never blocks the first
 * race of the day on a download.
 *
 * Four independent buses — music, effects, ambience, announcer — each with
 * its own gain, because a venue often wants the ambience up and the music
 * down, or the announcer off entirely.
 */
import type { StageDefinition } from '@riders/shared';
export type Bus = 'music' | 'sfx' | 'ambience' | 'announcer';
export interface AudioVolumes {
    music: number;
    sfx: number;
    ambience: number;
    announcer: number;
}
export declare class AudioEngine {
    private volumes;
    private ctx;
    private readonly buses;
    private master;
    /** Long-lived ambience sources, replaced when the stage changes. */
    private ambienceNodes;
    private musicNodes;
    private musicGain;
    private crowdGain;
    private noiseBuffer;
    private started;
    private stage;
    /** Hoof beats are scheduled from distance, so they land with the gait. */
    private lastHoofDistance;
    constructor(volumes: AudioVolumes);
    /**
     * Browsers require a user gesture before audio may start. Call this from a
     * click or key handler; calling it twice is harmless.
     */
    unlock(): Promise<void>;
    isRunning(): boolean;
    setVolume(bus: Bus, value: number): void;
    getVolumes(): AudioVolumes;
    private makeNoiseBuffer;
    /** Build the ambience and music beds for a stage. */
    loadStage(stage: StageDefinition): void;
    private stopNodes;
    /**
     * Music responds to the race rather than just playing under it: it lifts at
     * the start, swells in the final section, and rises with the leader's
     * combo. `intensity` is 0..1.
     */
    setMusicIntensity(intensity: number): void;
    /** Crowd reaction — an overtake, a perfect jump, the finish. */
    crowdSwell(strength?: number): void;
    /**
     * Hoof beats, scheduled from distance travelled so they stay locked to the
     * gait as the horse speeds up and slows down. `surface` changes the timbre:
     * sand is a dull thud, rock is a sharp crack.
     */
    updateHooves(distance: number, speed: number, surface: string, airborne: boolean): void;
    private hoof;
    /** A pitched tone, the building block for most cues. */
    private tone;
    private noiseBurst;
    jump(): void;
    /** The horse's breath — a small detail that makes the gallop feel alive. */
    private breath;
    landing(heavy: boolean): void;
    collision(severe: boolean): void;
    /** The perfect-jump cue: a bright rising chime the crowd learns to expect. */
    perfectJump(): void;
    boost(): void;
    checkpoint(): void;
    gate(): void;
    /** Countdown beeps: three low, one high, the universal starting grammar. */
    countdown(step: number): void;
    finish(): void;
    victory(): void;
    uiClick(): void;
    /** Overtake sting — the moment a spectator most wants pointed out. */
    overtake(): void;
    dispose(): void;
}
//# sourceMappingURL=audio.d.ts.map