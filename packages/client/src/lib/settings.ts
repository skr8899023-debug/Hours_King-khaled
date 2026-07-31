/**
 * Player settings, persisted locally.
 *
 * Accessibility settings are first-class here rather than buried: the reduced
 * motion, high contrast and caption preferences change what the renderer and
 * the HUD actually do, not just how they look.
 */

import type { Locale } from '@riders/shared';
import { config, type Quality } from './config.js';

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

const STORAGE_KEY = 'riders.settings.v1';

function systemPrefersReducedMotion(): boolean {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
}

export function defaultSettings(): Settings {
  return {
    locale: config.defaultLocale,
    quality: config.defaultQuality,
    highContrast: false,
    // Respect the operating system preference unless the player overrides it.
    reducedMotion: systemPrefersReducedMotion(),
    vibration: true,
    captions: false,
    largeControls: false,
    volumeMusic: 0.55,
    volumeSfx: 0.85,
    volumeAmbience: 0.6,
    volumeAnnouncer: 0.8,
  };
}

export function loadSettings(): Settings {
  const base = defaultSettings();
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return base;
    const stored = JSON.parse(raw) as Partial<Settings>;
    return { ...base, ...stored };
  } catch {
    // A corrupt or blocked localStorage must never stop a player joining.
    return base;
  }
}

export function saveSettings(settings: Settings): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    /* private browsing, quota, or a locked-down kiosk profile */
  }
}

/** Applies locale direction and accessibility classes to the document. */
export function applySettings(settings: Settings): void {
  const root = document.documentElement;
  root.lang = settings.locale;
  root.dir = settings.locale === 'ar' ? 'rtl' : 'ltr';
  root.classList.toggle('high-contrast', settings.highContrast);
  root.classList.toggle('reduced-motion', settings.reducedMotion);
  root.classList.toggle('large-controls', settings.largeControls);
}

// ─── Session identity ────────────────────────────────────────────────────────

interface StoredSession {
  code: string;
  playerId: string;
  reconnectToken: string;
  name: string;
  savedAt: number;
}

const SESSION_KEY = 'riders.session.v1';
/** A held seat expires server-side long before this; this is just cleanup. */
const SESSION_TTL_MS = 30 * 60_000;

export function saveSession(session: Omit<StoredSession, 'savedAt'>): void {
  try {
    sessionStorage.setItem(SESSION_KEY, JSON.stringify({ ...session, savedAt: Date.now() }));
  } catch {
    /* ignore */
  }
}

export function loadSession(code: string): StoredSession | null {
  try {
    const raw = sessionStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const stored = JSON.parse(raw) as StoredSession;
    if (stored.code !== code) return null;
    if (Date.now() - stored.savedAt > SESSION_TTL_MS) return null;
    return stored;
  } catch {
    return null;
  }
}

export function clearSession(): void {
  try {
    sessionStorage.removeItem(SESSION_KEY);
  } catch {
    /* ignore */
  }
}

/**
 * The operator session token lives in sessionStorage, never localStorage: it
 * should not survive the browser being closed at the end of an event, and it
 * must never end up in a URL, a QR code or the page markup.
 */
const HOST_TOKEN_KEY = 'riders.host.v1';

export function saveHostToken(token: string): void {
  try {
    sessionStorage.setItem(HOST_TOKEN_KEY, token);
  } catch {
    /* ignore */
  }
}

export function loadHostToken(): string | null {
  try {
    return sessionStorage.getItem(HOST_TOKEN_KEY);
  } catch {
    return null;
  }
}

export function clearHostToken(): void {
  try {
    sessionStorage.removeItem(HOST_TOKEN_KEY);
  } catch {
    /* ignore */
  }
}
