/**
 * Display HUD.
 *
 * The constraint that shaped this file: a spectator standing twenty metres
 * away, glancing up for two seconds, should be able to answer "who is
 * winning and is my friend still in it?" Everything else is secondary and
 * several things that would be useful up close were left out because they
 * add clutter without surviving the distance.
 */
import { type Course, type JumpGrade, type Locale, type RoomInfo, type ServerResultEntry, type StageDefinition } from '@riders/shared';
import type { HorseView } from '../net/prediction.js';
export declare class DisplayHud {
    private locale;
    private readonly cards;
    private readonly board;
    private readonly progressTrack;
    private readonly countdown;
    private readonly gradeBurst;
    private readonly operatorMessage;
    private readonly results;
    private readonly podium;
    private readonly resultsBody;
    private readonly joinPanel;
    private readonly attract;
    private readonly hud;
    private readonly connectionWarning;
    private readonly diagnostics;
    private course;
    private gradeTimer;
    private lastCountdownSecond;
    /** Live positions from the previous frame, for overtake detection. */
    private previousPositions;
    constructor(locale: Locale);
    setLocale(locale: Locale): void;
    setCourse(course: Course, stage: StageDefinition): void;
    private buildProgressTrack;
    showAttract(visible: boolean): void;
    showJoinPanel(visible: boolean): void;
    setRoom(room: RoomInfo): void;
    /** Returns the ids of riders who gained a place since the last frame. */
    update(views: HorseView[], names: Map<string, string>): string[];
    private ensureCard;
    /** Returns the countdown second when it changes, so audio can cue on it. */
    setCountdown(ticks: number): number | null;
    showGrade(grade: JumpGrade, riderName: string): void;
    setConnectionWarning(text: string | null): void;
    setDiagnostics(lines: string[] | null): void;
    showResults(entries: ServerResultEntry[]): void;
    hideResults(): void;
    /** Clear per-race state so the next heat starts from a clean board. */
    resetForNextRace(): void;
}
//# sourceMappingURL=hud.d.ts.map