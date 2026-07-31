/**
 * Host console — the operator's station during an event.
 *
 * Two rules shaped this file:
 *
 *  1. **No secret ever reaches the page beyond the session it authenticated
 *     for.** The operator password is posted once and never stored; what
 *     comes back is a short-lived session token kept in sessionStorage, out
 *     of the URL, out of the DOM, and out of the QR payload.
 *
 *  2. **Nothing destructive happens on a single click.** Restarting a race
 *     mid-heat and clearing a board are both one keystroke away from ruining
 *     an event, so both ask first.
 */

import {
  MAX_RACERS,
  MIN_RACERS,
  MODES,
  STAGES,
  STAGE_ORDER,
  formatRaceTime,
  type GameMode,
  type RoomInfo,
  type ServerMessage,
  type StageId,
} from '@riders/shared';

import { apiFetch, config } from '../lib/config.js';
import { $, el, setText, show } from '../lib/dom.js';
import { joinUrl, renderQr } from '../lib/qr.js';
import {
  applySettings,
  clearHostToken,
  loadHostToken,
  loadSettings,
  saveHostToken,
} from '../lib/settings.js';
import { Connection, type ConnectionState } from '../net/connection.js';

const settings = loadSettings();
applySettings(settings);

let hostToken = loadHostToken();
let connection: Connection | null = null;
let room: RoomInfo | null = null;
let roomCode = '';
let currentJoinToken = '';
let lastResults: ServerMessage & { t: 'results' } | null = null;

const ui = {
  loginView: $('#login-view'),
  consoleView: $('#console-view'),
  loginForm: $<HTMLFormElement>('#login-form'),
  password: $<HTMLInputElement>('#password'),
  loginError: $('#login-error'),
  connStatus: $('#conn-status'),
  roomCode: $('#room-code'),
  roomMeta: $('#room-meta'),
  seatsBoard: $('#seats-board'),
  stage: $<HTMLSelectElement>('#stage'),
  mode: $<HTMLSelectElement>('#mode'),
  seats: $<HTMLSelectElement>('#seats'),
  message: $<HTMLInputElement>('#message'),
  log: $('#log'),
  eventName: $('#event-name'),
};

// ─── Login ───────────────────────────────────────────────────────────────────

ui.loginForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const password = ui.password.value;
  // Clear the field immediately — an operator console sits on a table in a
  // public space with the screen visible.
  ui.password.value = '';

  const result = await apiFetch<{ token: string }>('/api/host/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password }),
  });

  if (!result.ok) {
    setText(ui.loginError, result.error === 'invalid_credentials' ? 'كلمة المرور غير صحيحة' : result.error);
    show(ui.loginError, true);
    return;
  }

  hostToken = result.data.token;
  saveHostToken(hostToken);
  enterConsole();
});

$('#logout').addEventListener('click', () => {
  clearHostToken();
  hostToken = null;
  connection?.close();
  show(ui.consoleView, false);
  show(ui.loginView, true);
});

if (hostToken) enterConsole();

function enterConsole(): void {
  show(ui.loginView, false);
  show(ui.consoleView, true);
  buildSelectors();
  void loadEventInfo();
}

async function loadEventInfo(): Promise<void> {
  const result = await apiFetch<{ eventName: string }>('/api/config');
  if (result.ok) setText(ui.eventName, result.data.eventName);
}

// ─── Selectors ───────────────────────────────────────────────────────────────

function buildSelectors(): void {
  ui.stage.replaceChildren(
    ...STAGE_ORDER.map((id) =>
      el('option', { value: id, text: `${STAGES[id].name.ar} — ${STAGES[id].name.en}` }),
    ),
  );

  ui.mode.replaceChildren(
    ...Object.values(MODES).map((mode) =>
      el('option', { value: mode.id, text: `${mode.name.ar} — ${mode.name.en}` }),
    ),
  );

  ui.seats.replaceChildren(
    ...Array.from({ length: MAX_RACERS - MIN_RACERS + 1 }, (_, i) => {
      const value = MIN_RACERS + i;
      return el('option', { value: String(value), text: String(value) });
    }),
  );
  ui.seats.value = String(MAX_RACERS);
}

ui.stage.addEventListener('change', () => {
  send({ cmd: 'set_stage', stageId: ui.stage.value as StageId });
});

ui.mode.addEventListener('change', () => {
  send({ cmd: 'set_mode', mode: ui.mode.value as GameMode });
});

ui.seats.addEventListener('change', () => {
  send({ cmd: 'set_seats', seats: Number(ui.seats.value) });
});

// ─── Room creation ───────────────────────────────────────────────────────────

$('#create-room').addEventListener('click', async () => {
  if (room && room.phase !== 'lobby') {
    if (!confirm('السباق جارٍ. إنشاء غرفة جديدة سيترك الغرفة الحالية. متابعة؟')) return;
  }

  const result = await apiFetch<{ code: string; joinUrl: string; joinToken: string }>(
    '/api/rooms',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${hostToken}`,
      },
      body: JSON.stringify({
        stageId: ui.stage.value,
        mode: ui.mode.value,
        seatCount: Number(ui.seats.value),
      }),
    },
  );

  if (!result.ok) {
    log(`تعذر إنشاء الغرفة: ${result.error}`);
    if (result.status === 401) {
      clearHostToken();
      show(ui.consoleView, false);
      show(ui.loginView, true);
    }
    return;
  }

  roomCode = result.data.code;
  currentJoinToken = result.data.joinToken;
  setText(ui.roomCode, roomCode);
  await renderQr($('#qr'), joinUrl(config.publicUrl, roomCode, currentJoinToken), { size: 420 });
  log(`تم إنشاء الغرفة ${roomCode}`);
  openSocket();
});

$('#rotate-token').addEventListener('click', async () => {
  if (!roomCode) return;
  const result = await apiFetch<{ token: string; joinUrl: string }>(
    `/api/rooms/${roomCode}/join-token`,
    { headers: { Authorization: `Bearer ${hostToken}` } },
  );
  if (!result.ok) {
    log(`تعذر تحديث الرمز: ${result.error}`);
    return;
  }
  currentJoinToken = result.data.token;
  await renderQr($('#qr'), joinUrl(config.publicUrl, roomCode, currentJoinToken), { size: 420 });
  send({ cmd: 'rotate_join_token' });
  log('تم تحديث رمز الانضمام — الرموز القديمة لم تعد صالحة');
});

$('#open-display').addEventListener('click', () => {
  if (!roomCode) return;
  window.open(`/display?code=${roomCode}`, '_blank', 'noopener');
});

$('#open-leaderboard').addEventListener('click', () => {
  window.open('/leaderboard', '_blank', 'noopener');
});

// ─── Socket ──────────────────────────────────────────────────────────────────

function openSocket(): void {
  connection?.close();
  if (!roomCode || !hostToken) return;

  connection = new Connection({
    code: roomCode,
    role: 'host',
    hostToken,
    locale: settings.locale,
    onMessage: handleMessage,
    onState: handleState,
  });
  connection.connect();
}

function handleState(state: ConnectionState): void {
  const classes: Record<string, string> = {
    connected: 'status status--ok',
    connecting: 'status status--warn',
    reconnecting: 'status status--warn',
    failed: 'status status--bad',
    closed: 'status status--idle',
    idle: 'status status--idle',
  };
  ui.connStatus.className = classes[state] ?? 'status status--idle';
  setText(ui.connStatus, state);
}

function handleMessage(message: ServerMessage): void {
  switch (message.t) {
    case 'welcome':
    case 'room': {
      room = message.t === 'welcome' ? message.room : message.room;
      renderRoom(room);
      break;
    }
    case 'phase':
      log(`الحالة: ${message.phase}`);
      break;
    case 'results':
      lastResults = message;
      log(
        `انتهى السباق — الفائز ${message.entries.find((e) => e.position === 1)?.name ?? '—'}`,
      );
      break;
    case 'diagnostics':
      log(
        [
          `tick ${message.tick}  sim ${message.simCostMs}ms  dropped ${message.droppedSnapshots}`,
          ...message.connections.map(
            (c) =>
              `  ${c.role.padEnd(9)} seat ${String(c.seat).padStart(2)}  ping ${c.ping < 0 ? '—' : `${c.ping.toFixed(0)}ms`}  dropped ${c.droppedInputs}  limited ${c.rateLimited}  ${c.connected ? 'ok' : 'STALE'}`,
          ),
        ].join('\n'),
      );
      break;
    case 'error':
      log(`خطأ: ${message.code}`);
      break;
    default:
      break;
  }
}

function renderRoom(info: RoomInfo): void {
  setText(ui.roomCode, info.code);
  roomCode = info.code;

  const taken = info.seats.filter((s) => s.playerId).length;
  const readyCount = info.seats.filter((s) => s.ready).length;
  setText(
    ui.roomMeta,
    `${STAGES[info.stageId].name.ar} · ${MODES[info.mode].name.ar} · ${taken}/${info.seatCount} فارس · ${readyCount} جاهز · ${info.spectatorCount} مشاهد`,
  );

  ui.stage.value = info.stageId;
  ui.mode.value = info.mode;
  ui.seats.value = String(info.seatCount);

  setText($('#toggle-joins'), info.joinsOpen ? 'إغلاق الانضمام' : 'فتح الانضمام');

  ui.seatsBoard.replaceChildren(
    ...info.seats.map((seat) => {
      if (!seat.playerId) {
        return el('div', { class: 'seat seat--empty' }, [
          el('div', { class: 'seat__name', text: `مقعد ${seat.seat + 1}` }),
          el('div', { class: 'seat__meta', text: 'فارغ' }),
        ]);
      }

      const remove = el('button', { class: 'chip', type: 'button', text: 'إزالة' });
      remove.addEventListener('click', () => {
        if (!confirm(`إزالة ${seat.name}؟`)) return;
        send({ cmd: 'kick', playerId: seat.playerId as string });
      });

      const classes = ['seat'];
      if (seat.ready) classes.push('seat--ready');
      if (seat.reserved) classes.push('seat--reserved');

      return el('div', { class: classes.join(' ') }, [
        el('div', { class: 'seat__name', text: seat.name ?? '—' }),
        el('div', { class: 'seat__meta' }, [
          el('span', {
            text: seat.reserved
              ? 'محجوز — انقطع الاتصال'
              : seat.ready
                ? 'جاهز'
                : seat.connected
                  ? 'متصل'
                  : 'غير متصل',
          }),
          remove,
        ]),
      ]);
    }),
  );
}

// ─── Race control ────────────────────────────────────────────────────────────

function send(command: Parameters<Connection['sendHostCommand']>[0]): void {
  connection?.sendHostCommand(command);
}

$('#start').addEventListener('click', () => send({ cmd: 'start_countdown' }));
$('#pause').addEventListener('click', () => send({ cmd: 'pause' }));
$('#resume').addEventListener('click', () => send({ cmd: 'resume' }));

$('#restart').addEventListener('click', () => {
  // Restarting discards a race in progress. Never on a single click.
  if (room?.phase === 'racing' && !confirm('السباق جارٍ. إعادة السباق ستلغي النتيجة الحالية. متابعة؟')) {
    return;
  }
  send({ cmd: 'restart' });
});

$('#toggle-joins').addEventListener('click', () => {
  send({ cmd: 'set_joins_open', open: !(room?.joinsOpen ?? true) });
});

$('#skip-stage').addEventListener('click', () => send({ cmd: 'skip_stage' }));
$('#advance-tournament').addEventListener('click', () => send({ cmd: 'advance_tournament' }));
$('#diagnostics').addEventListener('click', () => send({ cmd: 'diagnostics' }));

$('#broadcast').addEventListener('click', () => {
  const message = ui.message.value.trim();
  if (!message) return;
  send({ cmd: 'broadcast', message });
  log(`رسالة على الشاشة: ${message}`);
});

$('#clear-message').addEventListener('click', () => {
  ui.message.value = '';
  send({ cmd: 'clear_message' });
});

// ─── Export ──────────────────────────────────────────────────────────────────

$('#export-csv').addEventListener('click', () => {
  if (!lastResults) {
    log('لا توجد نتائج للتصدير بعد');
    return;
  }

  const header = [
    'position',
    'name',
    'region',
    'race_time_ms',
    'race_time',
    'score',
    'perfect_jumps',
    'jump_accuracy',
    'best_combo',
    'penalties',
    'max_speed',
    'avg_cadence',
    'validated',
  ];

  const rows = lastResults.entries.map((e) => [
    e.position,
    csvEscape(e.name),
    csvEscape(e.region),
    e.raceTimeMs,
    formatRaceTime(e.raceTimeMs),
    e.score,
    e.perfectJumps,
    e.jumpAccuracy.toFixed(1),
    e.bestCombo,
    e.penalties,
    e.maxSpeed.toFixed(2),
    e.avgCadence.toFixed(2),
    e.validated,
  ]);

  const csv = [header.join(','), ...rows.map((r) => r.join(','))].join('\n');
  const blob = new Blob([`﻿${csv}`], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `riders-${lastResults.raceId}.csv`;
  link.click();
  URL.revokeObjectURL(url);
  log('تم تصدير النتائج');
});

/**
 * A rider name is player-supplied text going into a file an operator will
 * open in a spreadsheet, so a leading =, +, - or @ is neutralised — otherwise
 * a name could execute as a formula.
 */
function csvEscape(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return `"${safe.replace(/"/g, '""')}"`;
}

// ─── Log ─────────────────────────────────────────────────────────────────────

function log(message: string): void {
  const time = new Date().toLocaleTimeString('en-GB');
  ui.log.textContent = `[${time}] ${message}\n${ui.log.textContent ?? ''}`.slice(0, 6000);
}

window.addEventListener('pagehide', () => connection?.close());
