/**
 * Display — the public race screen.
 *
 * Joins the room as a spectator (it never occupies a racing seat), renders
 * the 3D scene, drives the camera director and the audio, and shows the join
 * QR while the lobby is open.
 *
 * It has no authority over anything. If the display is closed and reopened
 * mid-race, the race carries on and the display simply catches up from the
 * next snapshot.
 */

import {
  JOIN_TOKEN_TTL_MS,
  SURFACE_PROPERTIES,
  getStage,
  t,
  type Course,
  type Locale,
  type RoomInfo,
  type ServerMessage,
} from '@riders/shared';

import { AudioEngine } from '../audio/audio.js';
import { apiFetch, config } from '../lib/config.js';
import { $ } from '../lib/dom.js';
import { joinUrl, renderQr } from '../lib/qr.js';
import { applySettings, loadSettings } from '../lib/settings.js';
import { Connection, type ConnectionState } from '../net/connection.js';
import { RaceView } from '../net/prediction.js';
import { RaceRenderer } from '../render/scene.js';
import { AdaptiveQuality, detectQuality, qualityFor } from '../render/quality.js';
import { DisplayHud } from './hud.js';

const params = new URLSearchParams(window.location.search);
const roomCode = (params.get('code') ?? '').toUpperCase();
const joinToken = params.get('k') ?? undefined;

const settings = loadSettings();
if (params.get('locale') === 'en' || params.get('locale') === 'ar') {
  settings.locale = params.get('locale') as Locale;
}
applySettings(settings);

// ─── Renderer ────────────────────────────────────────────────────────────────

const tier = settings.quality === 'auto' ? detectQuality() : settings.quality;
const quality = qualityFor(tier);

const canvas = $<HTMLCanvasElement>('#scene');
const renderer = new RaceRenderer(canvas, quality);
const hud = new DisplayHud(settings.locale);
const view = new RaceView();

const audio = new AudioEngine({
  music: settings.volumeMusic,
  sfx: settings.volumeSfx,
  ambience: settings.volumeAmbience,
  announcer: settings.volumeAnnouncer,
});

const adaptive = new AdaptiveQuality(tier, (next) => {
  renderer.setQuality(next);
  console.info(`[display] quality stepped down to ${next.tier}`);
});

// Reduced motion disables the slow-motion cuts and camera shake, which are
// the two effects most likely to be uncomfortable.
const motionEffects = !settings.reducedMotion;

// ─── State ───────────────────────────────────────────────────────────────────

let course: Course | null = null;
let room: RoomInfo | null = null;
let phase = 'lobby';
const names = new Map<string, string>();
let currentJoinToken = joinToken;
let hasRaced = false;
/** When the QR's token stops being usable. Refreshed well before it does. */
let joinTokenExpiresAt = joinToken ? Date.now() + JOIN_TOKEN_TTL_MS : 0;

hud.showAttract(true);

// ─── Connection ──────────────────────────────────────────────────────────────

const connection = new Connection({
  code: roomCode,
  role: 'display',
  locale: settings.locale,
  onMessage: handleMessage,
  onState: handleState,
});

if (roomCode) {
  connection.connect();
} else {
  hud.setConnectionWarning(
    settings.locale === 'ar'
      ? 'أضف رمز الغرفة إلى الرابط: /display?code=XXXXX'
      : 'Add a room code to the URL: /display?code=XXXXX',
  );
}

function handleState(state: ConnectionState): void {
  switch (state) {
    case 'connected':
      hud.setConnectionWarning(null);
      break;
    case 'reconnecting':
      hud.setConnectionWarning(t('net_reconnecting', settings.locale));
      break;
    case 'failed':
    case 'closed':
      hud.setConnectionWarning(t('net_lost', settings.locale));
      break;
    default:
      break;
  }
}

function handleMessage(message: ServerMessage): void {
  switch (message.t) {
    case 'welcome': {
      course = message.course;
      room = message.room;
      const stage = getStage(course.stageId);

      renderer.loadCourse(course, message.room.seatCount);
      hud.setCourse(course, stage);
      hud.setRoom(message.room);
      view.setCourse(course, message.room.mode, '', 0);
      audio.loadStage(stage);
      updateNames(message.room);
      updateJoinPanel(message.room);
      hud.showAttract(false);
      break;
    }

    case 'room':
      room = message.room;
      updateNames(message.room);
      hud.setRoom(message.room);
      updateJoinPanel(message.room);
      break;

    case 'phase':
      // Prediction has to know the phase: during the countdown the server
      // holds every horse at the line, and a client still running the full
      // simulation would drift off it and snap back at the gun.
      view.setPhase(message.phase);
      onPhaseChange(message.phase, message.countdownTicks);
      break;

    case 'snap':
      view.applySnapshot(message.s);
      hud.setCountdown(message.s.countdownTicks);
      break;

    case 'events':
      handleEvents(message.events);
      break;

    case 'results':
      phase = 'results';
      hud.showResults(message.entries);
      renderer.cutTo('podium');
      audio.victory();
      audio.setMusicIntensity(0.9);
      adaptive.lock(true);
      break;

    default:
      break;
  }
}

function updateNames(info: RoomInfo): void {
  for (const seat of info.seats) {
    if (seat.playerId && seat.name) names.set(seat.playerId, seat.name);
  }
}

function onPhaseChange(next: string, countdownTicks: number): void {
  phase = next;

  switch (next) {
    case 'countdown':
      hud.hideResults();
      hud.showJoinPanel(false);
      hud.setCountdown(countdownTicks);
      renderer.cutTo('start_line');
      audio.setMusicIntensity(0.5);
      adaptive.lock(false);
      break;

    case 'racing':
      hud.setCountdown(0);
      renderer.cutTo('follow');
      audio.setMusicIntensity(0.7);
      hasRaced = true;
      break;

    case 'lobby':
      hud.resetForNextRace();
      hud.showJoinPanel(true);
      renderer.cutTo(hasRaced ? 'attract' : 'attract');
      audio.setMusicIntensity(0.25);
      adaptive.lock(false);
      // A new heat means a new seed and a new course; wait for the welcome
      // that carries it rather than re-rendering the old one.
      break;

    case 'results':
      renderer.cutTo('podium');
      break;

    default:
      break;
  }
}

function handleEvents(events: Extract<ServerMessage, { t: 'events' }>['events']): void {
  for (const event of events) {
    const name = names.get(event.playerId) ?? '';

    switch (event.type) {
      case 'takeoff':
        audio.jump();
        hud.showGrade(event.grade, name);
        if (event.grade === 'PERFECT') {
          audio.perfectJump();
          // A perfect jump is the moment the whole room should look up.
          if (motionEffects) renderer.triggerSlowMotion(650, 0.35);
        }
        break;

      case 'landing':
        audio.landing(event.heavy);
        if (event.heavy && motionEffects) renderer.shake(0.3);
        break;

      case 'collision':
        audio.collision(event.severe);
        if (motionEffects) renderer.shake(event.severe ? 0.9 : 0.45);
        break;

      case 'obstacle_missed':
        audio.collision(event.severe);
        if (motionEffects) renderer.shake(0.35);
        break;

      case 'checkpoint':
        audio.checkpoint();
        break;

      case 'gate':
        if (event.bonus) audio.gate();
        break;

      case 'boost_start':
        audio.boost();
        break;

      case 'combo':
        if (event.combo >= 4) audio.crowdSwell(0.4);
        break;

      case 'finish':
        audio.finish();
        if (event.position === 1) {
          renderer.cutTo('winner');
          audio.setMusicIntensity(1);
        }
        break;

      default:
        break;
    }
  }
}

/** The join panel is shown exactly when a visitor could actually join. */
async function updateJoinPanel(info: RoomInfo): Promise<void> {
  const open = info.joinsOpen && info.phase === 'lobby';
  hud.showJoinPanel(open);
  if (!open) return;

  await refreshJoinTokenIfStale(info.code);
  const url = joinUrl(config.publicUrl, info.code, currentJoinToken);
  await renderQr($('#qr'), url, { size: 480 });
}

/**
 * Keep the QR alive.
 *
 * Join tokens expire after ten minutes and are single-use, so a display left
 * running unattended — which is every display, all day — ends up showing a
 * code that scans fine and then refuses to seat anyone. The token is renewed
 * a minute before it lapses, and after each seat it buys.
 */
async function refreshJoinTokenIfStale(code: string): Promise<void> {
  if (currentJoinToken && Date.now() < joinTokenExpiresAt - 60_000) return;

  const result = await apiFetch<{ token: string; expiresAt: number }>(
    `/api/rooms/${code}/public-token`,
  );
  if (!result.ok) return;
  currentJoinToken = result.data.token;
  joinTokenExpiresAt = result.data.expiresAt ?? Date.now() + JOIN_TOKEN_TTL_MS;
}

// ─── Frame loop ──────────────────────────────────────────────────────────────

let lastFrame = performance.now();

function frame(now: number): void {
  const deltaMs = now - lastFrame;
  lastFrame = now;
  const dt = Math.min(deltaMs / 1000, 0.1);

  view.advance(deltaMs);
  const views = view.views(Date.now(), deltaMs);

  if (phase === 'racing' || phase === 'countdown') {
    const overtakes = hud.update(views, names);
    for (const _ of overtakes) audio.overtake();

    // Music follows the race: it lifts as the leader approaches the finish.
    if (course && views.length > 0) {
      const leader = views.reduce((best, v) => (v.x > best.x ? v : best), views[0]);
      const progress = leader.x / course.length;
      audio.setMusicIntensity(0.5 + progress * 0.5);

      // Hooves follow the leader, since that is the horse the camera is on.
      const surface = surfaceFor(leader.x);
      audio.updateHooves(leader.gaitPhase, leader.v, surface, leader.y > 0.05);

      if (progress > 0.88) renderer.requestShot('finish');
      else if (progress > 0.5 && renderer.director.currentShot() === 'follow') {
        // An occasional low tracking shot keeps a two-minute race from
        // becoming visually monotonous — but only ever between obstacles.
        if (Math.random() < 0.0015) renderer.requestShot('low_track');
      }
    }
  }

  renderer.render(views, dt, now);
  adaptive.sample(deltaMs, now);

  if (config.showDiagnostics) {
    hud.setDiagnostics([
      `fps      ${(1000 / Math.max(deltaMs, 1)).toFixed(0)}`,
      `quality  ${adaptive.current()}`,
      `ping     ${connection.ping < 0 ? '—' : connection.ping.toFixed(0)} ms`,
      `tick     ${view.tick} (server ${connection.serverTick})`,
      `error    ${view.lastError.toFixed(3)} m`,
      `horses   ${views.length}`,
      `shot     ${renderer.director.currentShot()}`,
    ]);
  }

  requestAnimationFrame(frame);
}

requestAnimationFrame(frame);

function surfaceFor(x: number): string {
  if (!course) return 'firm';
  let surface = 'firm';
  for (const segment of course.terrain) {
    if (segment.x > x) break;
    surface = segment.surface;
  }
  return surface;
}

// ─── Operator affordances ────────────────────────────────────────────────────

// Audio needs a user gesture. The display is a kiosk, so any key or click
// during setup unlocks it — and a visible hint is shown until it does.
const unlockAudio = () => {
  void audio.unlock().then(() => {
    if (course) audio.loadStage(getStage(course.stageId));
  });
};
window.addEventListener('pointerdown', unlockAudio, { once: true });
window.addEventListener('keydown', unlockAudio, { once: true });

// The cursor is hidden for the public view but comes back on mouse move, so
// an operator can still reach the browser chrome.
let cursorTimer: ReturnType<typeof setTimeout> | null = null;
window.addEventListener('pointermove', () => {
  document.body.classList.add('show-cursor');
  if (cursorTimer) clearTimeout(cursorTimer);
  cursorTimer = setTimeout(() => document.body.classList.remove('show-cursor'), 2500);
});

window.addEventListener('keydown', (event) => {
  // A minimal operator keyboard: diagnostics and language, nothing that can
  // affect a live race. Race control belongs on /host, behind a password.
  if (event.key === 'd' || event.key === 'D') {
    config.showDiagnostics = !config.showDiagnostics;
    if (!config.showDiagnostics) hud.setDiagnostics(null);
  }
  if (event.key === 'l' || event.key === 'L') {
    settings.locale = settings.locale === 'ar' ? 'en' : 'ar';
    hud.setLocale(settings.locale);
    if (room) hud.setRoom(room);
    if (course) hud.setCourse(course, getStage(course.stageId));
  }
});

// A lobby can sit open for an hour between heats; the QR has to survive that.
setInterval(() => {
  if (room && room.joinsOpen && room.phase === 'lobby') void updateJoinPanel(room);
}, 60_000);

window.addEventListener('pagehide', () => {
  connection.close();
  audio.dispose();
});

void SURFACE_PROPERTIES;
