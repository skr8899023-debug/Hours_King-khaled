/**
 * Admin console.
 *
 * Deliberately small. It shows system health and recent races, and it holds
 * the one genuinely destructive operation in the product — clearing the
 * leaderboard — behind an admin password, a typed confirmation, and a server
 * that independently requires the same confirmation string.
 */

import { formatRaceTime, STAGES, type StageId } from '@riders/shared';

import { apiFetch } from '../lib/config.js';
import { $, el, setText, show } from '../lib/dom.js';
import {
  applySettings,
  clearHostToken,
  loadHostToken,
  loadSettings,
  saveHostToken,
} from '../lib/settings.js';

const settings = loadSettings();
applySettings(settings);

let adminToken = loadHostToken();

const ui = {
  loginView: $('#login-view'),
  adminView: $('#admin-view'),
  loginForm: $<HTMLFormElement>('#login-form'),
  password: $<HTMLInputElement>('#password'),
  loginError: $('#login-error'),
  health: $('#health'),
  healthTable: $('#health-table'),
  racesBody: $('#races-body'),
  confirm: $<HTMLInputElement>('#confirm'),
  resetResult: $('#reset-result'),
};

ui.loginForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const password = ui.password.value;
  ui.password.value = '';

  // `admin=1` asks the gateway for an admin-scoped session; a host password
  // will not produce one.
  const result = await apiFetch<{ token: string }>('/api/host/login?admin=1', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password }),
  });

  if (!result.ok) {
    setText(ui.loginError, 'كلمة المرور غير صحيحة');
    show(ui.loginError, true);
    return;
  }

  adminToken = result.data.token;
  saveHostToken(adminToken);
  enterAdmin();
});

$('#logout').addEventListener('click', () => {
  clearHostToken();
  adminToken = null;
  show(ui.adminView, false);
  show(ui.loginView, true);
});

if (adminToken) enterAdmin();

function enterAdmin(): void {
  show(ui.loginView, false);
  show(ui.adminView, true);
  void loadHealth();
  void loadRaces();
}

async function loadHealth(): Promise<void> {
  const result = await apiFetch<{
    ready: boolean;
    checks: Record<string, boolean>;
    protocolVersion: number;
    simVersion: number;
  }>('/readyz');

  if (!result.ok) {
    setText(ui.health, 'الخادم لا يستجيب');
    return;
  }

  const { ready, checks, protocolVersion, simVersion } = result.data;
  setText(ui.health, ready ? `جاهز · protocol v${protocolVersion} · sim v${simVersion}` : 'غير جاهز');

  ui.healthTable.replaceChildren(
    ...Object.entries(checks).map(([name, ok]) =>
      el('tr', {}, [
        el('td', { text: name }),
        el('td', {}, [
          el('span', {
            class: `status status--${ok ? 'ok' : 'bad'}`,
            text: ok ? 'PASS' : 'FAIL',
          }),
        ]),
      ]),
    ),
  );
}

async function loadRaces(): Promise<void> {
  const result = await apiFetch<{ races: Record<string, unknown>[] }>('/api/admin/races?limit=25', {
    headers: { Authorization: `Bearer ${adminToken}` },
  });

  if (!result.ok) {
    if (result.status === 401 || result.status === 403) {
      clearHostToken();
      show(ui.adminView, false);
      show(ui.loginView, true);
    }
    return;
  }

  ui.racesBody.replaceChildren(
    ...result.data.races.map((race) =>
      el('tr', {}, [
        el('td', { text: String(race.room_code ?? '—') }),
        el('td', {
          text: STAGES[race.stage_id as StageId]?.name.ar ?? String(race.stage_id ?? '—'),
        }),
        el('td', { text: String(race.mode ?? '—') }),
        el('td', { text: String(race.racer_count ?? 0) }),
        el('td', { text: String(race.seed ?? '—') }),
        el('td', {
          text: new Date(Number(race.finished_at ?? 0)).toLocaleString('en-GB'),
        }),
      ]),
    ),
  );
}

// ─── Danger zone ─────────────────────────────────────────────────────────────

async function resetBoard(scope: 'all' | 'today'): Promise<void> {
  const confirmation = ui.confirm.value.trim();
  if (confirmation !== 'RESET') {
    showResetResult('اكتب RESET في حقل التأكيد أولاً', false);
    return;
  }

  const label = scope === 'all' ? 'كل النتائج' : 'نتائج اليوم';
  if (!confirm(`سيتم حذف ${label} نهائياً. لا يمكن التراجع. متابعة؟`)) return;

  const result = await apiFetch<{ deleted: number }>('/api/admin/reset-leaderboard', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${adminToken}`,
    },
    // The server requires this independently — the client-side check above is
    // a courtesy, not the control.
    body: JSON.stringify({ confirm: 'RESET', scope }),
  });

  if (!result.ok) {
    showResetResult(`فشل الحذف: ${result.error}`, false);
    return;
  }

  ui.confirm.value = '';
  showResetResult(`تم حذف ${result.data.deleted} نتيجة`, true);
  void loadRaces();
}

function showResetResult(message: string, ok: boolean): void {
  setText(ui.resetResult, message);
  ui.resetResult.className = `notice ${ok ? 'notice--ok' : 'notice--error'}`;
  show(ui.resetResult, true);
}

$('#reset-today').addEventListener('click', () => void resetBoard('today'));
$('#reset-all').addEventListener('click', () => void resetBoard('all'));

setInterval(() => {
  if (adminToken) void loadHealth();
}, 15_000);

void formatRaceTime;
