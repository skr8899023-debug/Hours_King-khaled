/**
 * Mobile controller.
 *
 * This file must never import Three.js, a stage asset or the renderer. It
 * runs on whatever phone a visitor happens to be holding, over venue wifi,
 * and has to be interactive within two seconds. It imports the connection
 * layer, the protocol and the string table — nothing else.
 *
 * It predicts the local horse only far enough to answer one question well:
 * *how close is the next obstacle?* That readout is what lets a rider watch
 * the big screen instead of their phone.
 */

import {
  ENERGY_MAX,
  GRADE_GLYPH,
  HORSE_SKINS,
  JUMP_LOOKAHEAD_M,
  SPEED_MAX,
  gradeText,
  idealTakeoffDistance,
  t,
  type Course,
  type JumpGrade,
  type Locale,
  type ServerMessage,
} from '@riders/shared';

import { config } from '../lib/config.js';
import { $, announce, setText, setWidth, show } from '../lib/dom.js';
import {
  applySettings,
  clearSession,
  loadSession,
  loadSettings,
  saveSession,
  saveSettings,
} from '../lib/settings.js';
import { Connection, type ConnectionState } from '../net/connection.js';
import { RaceView } from '../net/prediction.js';

// ─── Page state ──────────────────────────────────────────────────────────────

const params = new URLSearchParams(window.location.search);
const roomCode = (params.get('code') ?? '').toUpperCase();
const joinToken = params.get('k') ?? undefined;
const riderName = params.get('name') ?? '';
const horseSkin = params.get('horse') ?? HORSE_SKINS[0].id;
const region = params.get('region') ?? '';

const settings = loadSettings();
if (params.get('locale') === 'en' || params.get('locale') === 'ar') {
  settings.locale = params.get('locale') as Locale;
}
applySettings(settings);

const view = new RaceView();
let course: Course | null = null;
let playerId = '';
let ready = false;
let reining = false;
let phase = 'lobby';
let boostCooldownUntil = 0;
/** The foot the rider should tap next, to teach the alternation. */
let nextFoot: 'left' | 'right' = 'left';
let lastGradeShownAt = 0;

// ─── Elements ────────────────────────────────────────────────────────────────

const ui = {
  name: $('#rider-name'),
  netStatus: $('#net-status'),
  position: $('#position'),
  energyValue: $('#energy-value'),
  energyFill: $('#energy-fill'),
  speedValue: $('#speed-value'),
  speedFill: $('#speed-fill'),
  proximity: $('#proximity'),
  feedback: $('#feedback'),
  feedbackGlyph: $('#feedback-glyph'),
  feedbackText: $('#feedback-text'),
  btnLeft: $<HTMLButtonElement>('#btn-left'),
  btnRight: $<HTMLButtonElement>('#btn-right'),
  btnJump: $<HTMLButtonElement>('#btn-jump'),
  btnBoost: $<HTMLButtonElement>('#btn-boost'),
  btnRein: $<HTMLButtonElement>('#btn-rein'),
  overlay: $('#overlay'),
  overlaySpinner: $('#overlay-spinner'),
  overlayTitle: $('#overlay-title'),
  overlayText: $('#overlay-text'),
  overlayAction: $<HTMLButtonElement>('#overlay-action'),
  caption: $('#caption'),
  toggleReady: $<HTMLButtonElement>('#toggle-ready'),
  toggleVibration: $<HTMLButtonElement>('#toggle-vibration'),
  toggleContrast: $<HTMLButtonElement>('#toggle-contrast'),
  toggleLarge: $<HTMLButtonElement>('#toggle-large'),
  toggleLocale: $<HTMLButtonElement>('#toggle-locale'),
};

ui.name.textContent = riderName || '—';

// ─── Connection ──────────────────────────────────────────────────────────────

if (!roomCode) {
  showOverlay(
    t('join_enter_code', settings.locale),
    settings.locale === 'ar'
      ? 'افتح الرابط من رمز QR أو من صفحة الانضمام.'
      : 'Open this page from the QR code or the join screen.',
    false,
  );
}

const stored = roomCode ? loadSession(roomCode) : null;

const connection = new Connection({
  code: roomCode,
  role: 'racer',
  name: riderName,
  horseSkin,
  region,
  locale: settings.locale,
  joinToken,
  reconnectToken: stored?.reconnectToken,
  onMessage: handleMessage,
  onState: handleState,
});

if (roomCode) connection.connect();

function handleState(state: ConnectionState, detail?: string): void {
  const locale = settings.locale;
  switch (state) {
    case 'connecting':
      ui.netStatus.className = 'status status--warn';
      setText(ui.netStatus, t('net_connecting', locale));
      showOverlay(t('net_connecting', locale), '', true);
      break;
    case 'connected':
      ui.netStatus.className = 'status status--ok';
      setText(ui.netStatus, t('net_connected', locale));
      hideOverlay();
      break;
    case 'reconnecting':
      ui.netStatus.className = 'status status--warn';
      setText(ui.netStatus, t('net_reconnecting', locale));
      // The seat is held server-side, so say so — a rider who thinks they
      // have lost their horse will walk away from the queue.
      showOverlay(t('net_reconnecting', locale), t('net_seat_held', locale), true);
      break;
    case 'failed':
      ui.netStatus.className = 'status status--bad';
      setText(ui.netStatus, t('net_lost', locale));
      showOverlay(t('net_lost', locale), detail ?? '', false, {
        label: locale === 'ar' ? 'إعادة المحاولة' : 'Try again',
        onClick: () => window.location.reload(),
      });
      break;
    case 'closed':
      ui.netStatus.className = 'status status--idle';
      setText(ui.netStatus, t('net_lost', locale));
      break;
  }
}

function handleMessage(message: ServerMessage): void {
  switch (message.t) {
    case 'welcome':
      playerId = message.playerId;
      course = message.course;
      view.setCourse(message.course, message.room.mode, playerId, message.seat);
      if (message.reconnectToken) {
        saveSession({
          code: roomCode,
          playerId,
          reconnectToken: message.reconnectToken,
          name: riderName,
        });
      }
      break;

    case 'room':
      phase = message.room.phase;
      if (message.room.message) showCaption(message.room.message);
      break;

    case 'phase':
      phase = message.phase;
      // The countdown holds the horse at the line server-side; prediction has
      // to do the same or the rider sees their horse creep off and snap back.
      view.setPhase(message.phase);
      onPhaseChange(message.phase, message.countdownTicks);
      break;

    case 'snap':
      view.applySnapshot(message.s);
      break;

    case 'events':
      for (const event of message.events) {
        if (event.playerId !== playerId) continue;
        if (event.type === 'takeoff') showGrade(event.grade);
        else if (event.type === 'obstacle_missed') showGrade('MISSED');
        else if (event.type === 'jump_rejected' && event.reason !== 'no_obstacle') {
          showGrade('REJECTED');
        } else if (event.type === 'boost_start') {
          boostCooldownUntil = Date.now() + 7000;
          vibrate(30);
        } else if (event.type === 'branch_offer') {
          showCaption(t('ctrl_hint_branch', settings.locale));
        } else if (event.type === 'exhausted') {
          showCaption(t('ctrl_energy_low', settings.locale));
          vibrate([20, 40, 20]);
        } else if (event.type === 'checkpoint') {
          vibrate(15);
        } else if (event.type === 'finish') {
          vibrate([60, 40, 120]);
        }
      }
      break;

    case 'results':
      showOverlay(
        t('results_title', settings.locale),
        summariseResult(message.entries),
        false,
        {
          label: t('results_rematch', settings.locale),
          onClick: () => hideOverlay(),
        },
      );
      break;

    case 'kicked':
      clearSession();
      showOverlay(message.reason[settings.locale], '', false);
      connection.close();
      break;

    case 'error':
      if (message.code === 'rate_limited') showCaption(message.message[settings.locale]);
      else if (!message.retryable) {
        showOverlay(message.message[settings.locale], '', false);
      }
      break;
  }
}

function summariseResult(entries: { playerId: string; position: number; raceTimeMs: number }[]): string {
  const mine = entries.find((e) => e.playerId === playerId);
  if (!mine) return '';
  const seconds = (mine.raceTimeMs / 1000).toFixed(2);
  return settings.locale === 'ar'
    ? `المركز ${mine.position} — ${seconds} ثانية`
    : `Position ${mine.position} — ${seconds}s`;
}

function onPhaseChange(next: string, countdownTicks: number): void {
  if (next === 'countdown') {
    hideOverlay();
    showCaption(t('countdown_get_ready', settings.locale));
    vibrate(40);
    // A rider can start finding their rhythm during the countdown; the
    // horses are held at the line, so it is a legitimate rolling start.
  } else if (next === 'racing') {
    hideOverlay();
    showCaption(t('countdown_go', settings.locale));
    vibrate([50, 30, 50]);
  } else if (next === 'lobby') {
    ready = false;
    updateReadyChip();
  }
  void countdownTicks;
}

// ─── Input ───────────────────────────────────────────────────────────────────

/**
 * Send one intent. The tick is the client's estimate of the server's current
 * tick; the server clamps it into an accepted window and decides when it
 * lands. Nothing about the outcome is decided here.
 */
function sendIntent(kind: Parameters<Connection['queueInput']>[0]): void {
  if (phase !== 'racing' && phase !== 'countdown') return;
  const intent = connection.queueInput(kind, view.tick + 1);
  view.recordIntent(intent);
}

function bindHold(
  button: HTMLButtonElement,
  onPress: () => void,
  onRelease?: () => void,
): void {
  const press = (event: Event) => {
    event.preventDefault();
    button.classList.add('pad-btn--pressed');
    onPress();
  };
  const release = (event: Event) => {
    event.preventDefault();
    button.classList.remove('pad-btn--pressed');
    onRelease?.();
  };

  // Pointer events cover touch, pen and mouse with one path, and
  // `touch-action: manipulation` in the CSS keeps them from being delayed.
  button.addEventListener('pointerdown', press);
  button.addEventListener('pointerup', release);
  button.addEventListener('pointercancel', release);
  button.addEventListener('pointerleave', release);
  button.addEventListener('contextmenu', (e) => e.preventDefault());
}

bindHold(ui.btnLeft, () => {
  sendIntent('cadence_left');
  nextFoot = 'right';
  updateFootHint();
  vibrate(8);
});

bindHold(ui.btnRight, () => {
  sendIntent('cadence_right');
  nextFoot = 'left';
  updateFootHint();
  vibrate(8);
});

bindHold(ui.btnJump, () => {
  sendIntent('jump');
  vibrate(18);
});

bindHold(ui.btnBoost, () => {
  sendIntent('boost_start');
});

bindHold(
  ui.btnRein,
  () => {
    reining = true;
    sendIntent('rein_start');
  },
  () => {
    if (!reining) return;
    reining = false;
    sendIntent('rein_end');
  },
);

// Keyboard fallback — a controller opened on a laptop is still a controller,
// and it is the reliable backup when a phone fails at an event.
window.addEventListener('keydown', (event) => {
  if (event.repeat) return;
  switch (event.key) {
    case 'ArrowLeft':
    case 'a':
    case 'A':
      sendIntent('cadence_left');
      nextFoot = 'right';
      updateFootHint();
      break;
    case 'ArrowRight':
    case 'd':
    case 'D':
      sendIntent('cadence_right');
      nextFoot = 'left';
      updateFootHint();
      break;
    case ' ':
      event.preventDefault();
      sendIntent('jump');
      break;
    case 'Shift':
      sendIntent('boost_start');
      break;
    case 'ArrowDown':
    case 's':
    case 'S':
      if (!reining) {
        reining = true;
        sendIntent('rein_start');
      }
      break;
  }
});

window.addEventListener('keyup', (event) => {
  if ((event.key === 'ArrowDown' || event.key === 's' || event.key === 'S') && reining) {
    reining = false;
    sendIntent('rein_end');
  }
});

// ─── Settings chips ──────────────────────────────────────────────────────────

ui.toggleReady.addEventListener('click', () => {
  ready = !ready;
  connection.setReady(ready);
  updateReadyChip();
});

ui.toggleVibration.addEventListener('click', () => {
  settings.vibration = !settings.vibration;
  saveSettings(settings);
  ui.toggleVibration.setAttribute('aria-pressed', String(settings.vibration));
});

ui.toggleContrast.addEventListener('click', () => {
  settings.highContrast = !settings.highContrast;
  saveSettings(settings);
  applySettings(settings);
  ui.toggleContrast.setAttribute('aria-pressed', String(settings.highContrast));
});

ui.toggleLarge.addEventListener('click', () => {
  settings.largeControls = !settings.largeControls;
  saveSettings(settings);
  applySettings(settings);
  ui.toggleLarge.setAttribute('aria-pressed', String(settings.largeControls));
});

ui.toggleLocale.addEventListener('click', () => {
  settings.locale = settings.locale === 'ar' ? 'en' : 'ar';
  saveSettings(settings);
  applySettings(settings);
  applyLabels();
});

function updateReadyChip(): void {
  ui.toggleReady.setAttribute('aria-pressed', String(ready));
  setText(
    ui.toggleReady,
    ready ? t('lobby_ready', settings.locale) : t('lobby_not_ready', settings.locale),
  );
}

function updateFootHint(): void {
  ui.btnLeft.classList.toggle('pad-btn--next', nextFoot === 'left');
  ui.btnRight.classList.toggle('pad-btn--next', nextFoot === 'right');
}

function applyLabels(): void {
  const l = settings.locale;
  setText($('#label-energy'), t('race_energy', l));
  setText($('#label-speed'), t('race_speed', l));
  setText($('#label-left'), t('ctrl_left', l));
  setText($('#label-right'), t('ctrl_right', l));
  setText($('#label-jump'), t('ctrl_jump', l));
  setText($('#hint-jump'), t('ctrl_hint_jump', l));
  setText($('#label-boost'), t('ctrl_boost', l));
  setText($('#label-rein'), t('ctrl_rein', l));
  ui.toggleVibration.textContent = t('setting_vibration', l);
  ui.toggleContrast.textContent = t('setting_high_contrast', l);
  ui.toggleLarge.textContent = l === 'ar' ? 'أزرار كبيرة' : 'Large buttons';
  ui.toggleLocale.textContent = l === 'ar' ? 'English' : 'العربية';
  updateReadyChip();
}

applyLabels();
updateFootHint();
ui.toggleVibration.setAttribute('aria-pressed', String(settings.vibration));

// ─── Feedback ────────────────────────────────────────────────────────────────

function showGrade(grade: JumpGrade): void {
  lastGradeShownAt = Date.now();
  ui.feedback.className = `ctrl-feedback ctrl-feedback--visible grade-${grade}`;
  // Glyph and word both, so the grade never depends on colour alone.
  setText(ui.feedbackGlyph, GRADE_GLYPH[grade]);
  setText(ui.feedbackText, gradeText(grade, settings.locale));

  if (settings.captions) announce(gradeText(grade, settings.locale));

  if (grade === 'PERFECT') vibrate([12, 24, 12]);
  else if (grade === 'MISSED') vibrate([40, 30, 40]);
  else vibrate(10);
}

let captionTimer: ReturnType<typeof setTimeout> | null = null;

function showCaption(text: string): void {
  ui.caption.textContent = text;
  show(ui.caption, true);
  announce(text);
  if (captionTimer) clearTimeout(captionTimer);
  captionTimer = setTimeout(() => show(ui.caption, false), 2600);
}

function showOverlay(
  title: string,
  text: string,
  spinner: boolean,
  action?: { label: string; onClick: () => void },
): void {
  ui.overlayTitle.textContent = title;
  ui.overlayText.textContent = text;
  show(ui.overlaySpinner, spinner);
  if (action) {
    ui.overlayAction.textContent = action.label;
    ui.overlayAction.onclick = action.onClick;
    show(ui.overlayAction, true);
  } else {
    show(ui.overlayAction, false);
  }
  show(ui.overlay, true);
}

function hideOverlay(): void {
  show(ui.overlay, false);
}

function vibrate(pattern: number | number[]): void {
  if (!settings.vibration) return;
  navigator.vibrate?.(pattern);
}

// ─── Frame loop ──────────────────────────────────────────────────────────────

/**
 * The controller runs prediction at a modest rate: it only needs enough
 * fidelity to place the obstacle proximity readout, and a phone in someone's
 * pocket should not be burning battery on a 60 Hz loop.
 */
let lastFrame = performance.now();

function frame(now: number): void {
  const delta = now - lastFrame;
  lastFrame = now;

  view.advance(delta);

  const local = view.localView();
  if (local) {
    setText(ui.position, local.position > 0 ? `#${local.position}` : '—');
    setText(ui.energyValue, String(Math.round(local.energy)));
    setWidth(ui.energyFill, local.energy / ENERGY_MAX);
    ui.energyFill.classList.toggle('meter__fill--low', local.energy < 25);
    setText(ui.speedValue, local.v.toFixed(1));
    setWidth(ui.speedFill, local.v / SPEED_MAX);
  }

  updateProximity();

  if (lastGradeShownAt && now - lastGradeShownAt > 1200) {
    ui.feedback.classList.remove('ctrl-feedback--visible');
    lastGradeShownAt = 0;
  }

  ui.btnBoost.disabled = Date.now() < boostCooldownUntil;

  requestAnimationFrame(frame);
}

requestAnimationFrame(frame);

/**
 * Obstacle proximity — the readout that lets a rider watch the big screen.
 *
 * It reports distance relative to the *ideal takeoff point* rather than to
 * the obstacle itself, because that is the moment the rider actually has to
 * act on. Colour, text and a pulse all carry the same signal.
 */
function updateProximity(): void {
  const racer = view.localRacer();
  if (!course || !racer || phase !== 'racing') {
    ui.proximity.className = 'ctrl-proximity';
    setText(ui.proximity, '—');
    return;
  }

  const next = course.obstacles.find(
    (o) =>
      o.x + o.width >= racer.x &&
      o.kind !== 'gate' &&
      (o.branch === 0 || o.branch === racer.branch) &&
      o.x - racer.x < JUMP_LOOKAHEAD_M * 2.5,
  );

  if (!next) {
    ui.proximity.className = 'ctrl-proximity';
    setText(
      ui.proximity,
      settings.locale === 'ar' ? 'المسار خالٍ' : 'Track clear',
    );
    return;
  }

  const distance = next.x - racer.x;
  const ideal = idealTakeoffDistance(next, racer.v);
  const toTakeoff = distance - ideal;

  if (racer.airborne) {
    ui.proximity.className = 'ctrl-proximity';
    setText(ui.proximity, settings.locale === 'ar' ? 'في الهواء' : 'Airborne');
  } else if (toTakeoff <= 1.2) {
    ui.proximity.className = 'ctrl-proximity ctrl-proximity--now';
    setText(ui.proximity, settings.locale === 'ar' ? 'اقفز الآن' : 'JUMP NOW');
  } else if (toTakeoff < 8) {
    ui.proximity.className = 'ctrl-proximity ctrl-proximity--near';
    setText(
      ui.proximity,
      `${t('ctrl_obstacle_near', settings.locale)} — ${distance.toFixed(0)} m`,
    );
  } else {
    ui.proximity.className = 'ctrl-proximity';
    setText(ui.proximity, `${distance.toFixed(0)} m`);
  }
}

// Leaving the page should release the socket promptly rather than waiting
// for a server-side timeout to notice.
window.addEventListener('pagehide', () => connection.close());

void config;
