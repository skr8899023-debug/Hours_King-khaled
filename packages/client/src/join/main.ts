/**
 * Join screen.
 *
 * The landing page for a QR scan. Its whole job is to get someone from
 * "pointed a camera at a poster" to "holding a controller" in as few taps as
 * possible, so it validates as it goes, tells the visitor what the room is
 * doing before they commit, and hands off to /controller with the join token
 * intact.
 */

import { HORSE_SKINS, REGIONS, t, type Locale } from '@riders/shared';

import { apiFetch } from '../lib/config.js';
import { $, el, show } from '../lib/dom.js';
import { applySettings, loadSettings, saveSettings } from '../lib/settings.js';

const params = new URLSearchParams(window.location.search);
const settings = loadSettings();
if (params.get('locale') === 'en' || params.get('locale') === 'ar') {
  settings.locale = params.get('locale') as Locale;
}
applySettings(settings);

let joinToken = params.get('k') ?? '';

/**
 * A visitor who typed the room code read aloud across the hall has no token,
 * and a QR photographed ten minutes ago has an expired one. Either way the
 * room is open and the seat is being offered, so the join screen asks the
 * gateway for a fresh single-use token at the moment of joining. Without
 * this, a typed code produced a controller that silently refused to seat
 * anyone — the join path most likely to be used by someone standing at the
 * front of a queue.
 */
async function ensureJoinToken(code: string): Promise<boolean> {
  const result = await apiFetch<{ token: string }>(`/api/rooms/${code}/public-token`);
  if (result.ok && result.data.token) {
    joinToken = result.data.token;
    return true;
  }
  // 403 is the room refusing new riders, which needs its own wording — every
  // other failure is a network problem the visitor should just retry.
  showError(
    result.ok
      ? settings.locale === 'ar'
        ? 'تعذّر الانضمام الآن. حاول مرة أخرى.'
        : 'Could not join right now. Please try again.'
      : result.status === 403
        ? t('join_locked', settings.locale)
        : settings.locale === 'ar'
          ? 'تعذّر الانضمام الآن. حاول مرة أخرى.'
          : 'Could not join right now. Please try again.',
  );
  return false;
}

const ui = {
  form: $<HTMLFormElement>('#join-form'),
  code: $<HTMLInputElement>('#code'),
  name: $<HTMLInputElement>('#name'),
  horses: $('#horses'),
  regions: $('#regions'),
  error: $('#error'),
  submit: $<HTMLButtonElement>('#submit'),
  spectate: $<HTMLButtonElement>('#spectate'),
  roomStatus: $('#room-status'),
  roomDetails: $('#room-details'),
  toggleLocale: $<HTMLButtonElement>('#toggle-locale'),
};

let selectedHorse = HORSE_SKINS[0].id;
let selectedRegion = REGIONS[0].id;

// ─── Choice grids ────────────────────────────────────────────────────────────

function buildHorses(): void {
  ui.horses.replaceChildren(
    ...HORSE_SKINS.map((skin) => {
      const swatch = el('div', { class: 'choice__swatch' });
      swatch.style.background = `linear-gradient(135deg, ${skin.coat}, ${skin.mane})`;

      const button = el(
        'button',
        {
          class: 'choice',
          type: 'button',
          'aria-pressed': String(skin.id === selectedHorse),
          'data-id': skin.id,
        },
        [swatch, el('span', { text: skin[settings.locale] })],
      );

      button.addEventListener('click', () => {
        selectedHorse = skin.id;
        buildHorses();
      });
      return button;
    }),
  );
}

function buildRegions(): void {
  ui.regions.replaceChildren(
    ...REGIONS.map((region) => {
      const button = el(
        'button',
        {
          class: 'choice',
          type: 'button',
          'aria-pressed': String(region.id === selectedRegion),
          'data-id': region.id,
        },
        [el('span', { text: region[settings.locale] })],
      );
      button.addEventListener('click', () => {
        selectedRegion = region.id;
        buildRegions();
      });
      return button;
    }),
  );
}

buildHorses();
buildRegions();

// ─── Room preflight ──────────────────────────────────────────────────────────

/**
 * Check the room *before* sending someone to the controller. Discovering the
 * room is full or locked after the handoff means a blank controller screen
 * and a confused visitor at the front of a queue.
 */
async function checkRoom(code: string): Promise<void> {
  if (code.length !== 5) {
    show(ui.roomStatus, false);
    return;
  }

  const result = await apiFetch<{
    code: string;
    stageId: string;
    mode: string;
    phase: string;
    seatCount: number;
    joinsOpen: boolean;
    freeSeats: number;
    spectatorCount: number;
  }>(`/api/rooms/${code}`);

  if (!result.ok) {
    show(ui.roomStatus, false);
    showError(
      settings.locale === 'ar' ? 'لم يتم العثور على الغرفة' : 'Room not found',
    );
    return;
  }

  clearError();
  const room = result.data;
  const lines: string[] = [];

  lines.push(
    settings.locale === 'ar'
      ? `مقاعد متاحة: ${room.freeSeats} من ${room.seatCount}`
      : `Free seats: ${room.freeSeats} of ${room.seatCount}`,
  );

  if (!room.joinsOpen) lines.push(t('join_locked', settings.locale));
  else if (room.freeSeats === 0) lines.push(t('join_full', settings.locale));

  if (room.phase === 'racing' || room.phase === 'countdown') {
    lines.push(
      settings.locale === 'ar'
        ? 'السباق جارٍ — يمكنك الانضمام كمشاهد وستدخل الجولة القادمة'
        : 'A race is running — join as a spectator and take the next heat',
    );
  }

  ui.roomDetails.replaceChildren(...lines.map((line) => el('p', { text: line })));
  show(ui.roomStatus, true);

  // Joining is still allowed with no free seat: the server will seat them as
  // a spectator, which is a better outcome than a disabled button and no
  // explanation.
  ui.submit.disabled = !room.joinsOpen;
}

ui.code.addEventListener('input', () => {
  ui.code.value = ui.code.value.toUpperCase().replace(/[^0-9A-Z]/g, '');
  void checkRoom(ui.code.value);
});

// ─── Submit ──────────────────────────────────────────────────────────────────

ui.form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const code = ui.code.value.trim().toUpperCase();
  const name = ui.name.value.trim();

  if (code.length !== 5) {
    showError(settings.locale === 'ar' ? 'رمز الغرفة غير صحيح' : 'Room code is not valid');
    return;
  }
  if (name.length < 2) {
    showError(settings.locale === 'ar' ? 'اكتب اسماً من حرفين على الأقل' : 'Enter at least 2 characters');
    return;
  }

  ui.submit.disabled = true;
  // Always take a fresh token: the one in the URL may be minutes old, and
  // finding that out on the controller means a blank screen and a queue.
  const ok = await ensureJoinToken(code);
  ui.submit.disabled = false;
  if (!ok) return;

  saveSettings(settings);
  window.location.href = controllerUrl(code, name);
});

ui.spectate.addEventListener('click', () => {
  const code = ui.code.value.trim().toUpperCase();
  if (code.length !== 5) {
    showError(settings.locale === 'ar' ? 'رمز الغرفة غير صحيح' : 'Room code is not valid');
    return;
  }
  window.location.href = `/display?code=${encodeURIComponent(code)}&locale=${settings.locale}`;
});

function controllerUrl(code: string, name: string): string {
  const url = new URL('/controller', window.location.origin);
  url.searchParams.set('code', code);
  url.searchParams.set('name', name);
  url.searchParams.set('horse', selectedHorse);
  url.searchParams.set('region', selectedRegion);
  url.searchParams.set('locale', settings.locale);
  // The join token is passed straight through — it is single-use and short
  // lived, and the room burns it on the first seat it buys.
  if (joinToken) url.searchParams.set('k', joinToken);
  return url.toString();
}

function showError(message: string): void {
  ui.error.textContent = message;
  show(ui.error, true);
}

function clearError(): void {
  show(ui.error, false);
}

// ─── Locale ──────────────────────────────────────────────────────────────────

ui.toggleLocale.addEventListener('click', () => {
  settings.locale = settings.locale === 'ar' ? 'en' : 'ar';
  saveSettings(settings);
  applySettings(settings);
  applyLabels();
  buildHorses();
  buildRegions();
});

function applyLabels(): void {
  const l = settings.locale;
  $('#title').textContent = t('join_button', l);
  $('#subtitle').textContent = t('join_enter_code', l);
  $('#label-code').textContent = t('join_code', l);
  $('#label-name').textContent = t('join_enter_name', l);
  $('#label-horse').textContent = t('join_choose_horse', l);
  $('#label-region').textContent = t('join_choose_region', l);
  $('#cosmetic-note').textContent =
    l === 'ar'
      ? 'الاختيار مظهري فقط — جميع الخيول متساوية في الأداء تماماً'
      : 'Appearance only — every horse performs identically';
  ui.submit.textContent = t('join_button', l);
  ui.spectate.textContent = t('join_spectate', l);
  ui.toggleLocale.textContent = l === 'ar' ? 'English' : 'العربية';
  $('#label-room-status').textContent = l === 'ar' ? 'حالة الغرفة' : 'Room status';
}

applyLabels();

// A code from the QR link is prefilled, so most visitors only type a name.
const prefilled = (params.get('code') ?? '').toUpperCase();
if (prefilled) {
  ui.code.value = prefilled;
  void checkRoom(prefilled);
  ui.name.focus();
} else {
  ui.code.focus();
}
