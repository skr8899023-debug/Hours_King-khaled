/**
 * Player settings, persisted locally.
 *
 * Accessibility settings are first-class here rather than buried: the reduced
 * motion, high contrast and caption preferences change what the renderer and
 * the HUD actually do, not just how they look.
 */
import type { Locale } from '@riders/shared';
import { type Quality } from './config.js';
export interface Settings {
    locale: Locale;
    quality: Quality;
    highContrast: boolean;
    reducedMotion: boolean;
    vibration: boolean;
    captions: boolean;
    largeControls: boolean;
    volumeMusic: number;
    volumeSfx: number;
    volumeAmbience: number;
    volumeAnnouncer: number;
}
export declare function defaultSettings(): Settings;
export declare function loadSettings(): Settings;
export declare function saveSettings(settings: Settings): void;
/** Applies locale direction and accessibility classes to the document. */
export declare function applySettings(settings: Settings): void;
interface StoredSession {
    code: string;
    playerId: string;
    reconnectToken: string;
    name: string;
    savedAt: number;
}
export declare function saveSession(session: Omit<StoredSession, 'savedAt'>): void;
export declare function loadSession(code: string): StoredSession | null;
export declare function clearSession(): void;
export declare function saveHostToken(token: string): void;
export declare function loadHostToken(): string | null;
export declare function clearHostToken(): void;
export {};
//# sourceMappingURL=settings.d.ts.map