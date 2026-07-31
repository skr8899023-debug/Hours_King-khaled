/**
 * Public leaderboard.
 *
 * Reads only server-validated rows. A run that the server marked `unranked`
 * or `rejected` never appears here — that decision was made once, at the
 * source, and this page does not get to second-guess it.
 */

import { STAGES, STAGE_ORDER, formatRaceTime, t, type Locale, type StageId } from '@riders/shared';

import { apiFetch } from '../lib/config.js';
import { $, el, setText, show } from '../lib/dom.js';
import { applySettings, loadSettings, saveSettings } from '../lib/settings.js';

interface Entry {
  rank: number;
  playerName: string;
  region: string;
  stageId: string;
  mode: string;
  raceTimeMs: number;
  score: number;
  perfectJumps: number;
  jumpAccuracy: number;
  bestCombo: number;
  maxSpeed: number;
  createdAt: number;
}

type BoardKind = 'daily' | 'event' | 'stage' | 'fastest' | 'accuracy' | 'combo' | 'champions';

const BOARDS: { kind: BoardKind; ar: string; en: string }[] = [
  { kind: 'daily', ar: 'اليوم', en: 'Today' },
  { kind: 'event', ar: 'الفعالية', en: 'Event' },
  { kind: 'stage', ar: 'حسب المرحلة', en: 'By stage' },
  { kind: 'fastest', ar: 'أسرع سباق', en: 'Fastest race' },
  { kind: 'accuracy', ar: 'دقة القفز', en: 'Jump accuracy' },
  { kind: 'combo', ar: 'أطول تتابع', en: 'Longest combo' },
  { kind: 'champions', ar: 'أبطال البطولات', en: 'Champions' },
];

const settings = loadSettings();
applySettings(settings);

let activeKind: BoardKind = 'daily';
let activeStage: StageId = 'taif';

const ui = {
  tabs: $('#tabs'),
  stageFilter: $('#stage-filter'),
  head: $('#board-head'),
  body: $('#board-body'),
  empty: $('#empty'),
  toggleLocale: $<HTMLButtonElement>('#toggle-locale'),
  refresh: $<HTMLButtonElement>('#refresh'),
};

function buildTabs(): void {
  ui.tabs.replaceChildren(
    ...BOARDS.map((board) => {
      const tab = el('button', {
        class: 'tab',
        type: 'button',
        role: 'tab',
        'aria-selected': String(board.kind === activeKind),
        text: board[settings.locale],
      });
      tab.addEventListener('click', () => {
        activeKind = board.kind;
        buildTabs();
        show(ui.stageFilter, activeKind === 'stage');
        void load();
      });
      return tab;
    }),
  );
}

function buildStageFilter(): void {
  ui.stageFilter.replaceChildren(
    ...STAGE_ORDER.map((id) => {
      const chip = el('button', {
        class: 'chip',
        type: 'button',
        'aria-pressed': String(id === activeStage),
        text: STAGES[id].name[settings.locale],
      });
      chip.addEventListener('click', () => {
        activeStage = id;
        buildStageFilter();
        void load();
      });
      return chip;
    }),
  );
}

/** Each board answers a different question, so each shows different columns. */
function columnsFor(kind: BoardKind): { key: keyof Entry | 'rank'; ar: string; en: string }[] {
  const base = [
    { key: 'rank' as const, ar: '#', en: '#' },
    { key: 'playerName' as const, ar: 'الفارس', en: 'Rider' },
    { key: 'region' as const, ar: 'المنطقة', en: 'Region' },
  ];

  switch (kind) {
    case 'fastest':
    case 'stage':
      return [
        ...base,
        { key: 'raceTimeMs' as const, ar: 'الزمن', en: 'Time' },
        { key: 'score' as const, ar: 'النقاط', en: 'Score' },
        { key: 'maxSpeed' as const, ar: 'أقصى سرعة', en: 'Top speed' },
      ];
    case 'accuracy':
      return [
        ...base,
        { key: 'jumpAccuracy' as const, ar: 'الدقة', en: 'Accuracy' },
        { key: 'perfectJumps' as const, ar: 'قفزات مثالية', en: 'Perfect' },
        { key: 'raceTimeMs' as const, ar: 'الزمن', en: 'Time' },
      ];
    case 'combo':
      return [
        ...base,
        { key: 'bestCombo' as const, ar: 'أطول تتابع', en: 'Best combo' },
        { key: 'score' as const, ar: 'النقاط', en: 'Score' },
      ];
    default:
      return [
        ...base,
        { key: 'stageId' as const, ar: 'المرحلة', en: 'Stage' },
        { key: 'score' as const, ar: 'النقاط', en: 'Score' },
        { key: 'raceTimeMs' as const, ar: 'الزمن', en: 'Time' },
      ];
  }
}

function formatCell(entry: Entry, key: keyof Entry | 'rank'): string {
  switch (key) {
    case 'rank':
      return String(entry.rank);
    case 'raceTimeMs':
      return formatRaceTime(entry.raceTimeMs);
    case 'jumpAccuracy':
      return `${entry.jumpAccuracy.toFixed(0)}%`;
    case 'maxSpeed':
      return `${entry.maxSpeed.toFixed(1)} m/s`;
    case 'bestCombo':
      return `×${entry.bestCombo}`;
    case 'stageId':
      return STAGES[entry.stageId as StageId]?.name[settings.locale] ?? entry.stageId;
    case 'region':
      return entry.region || '—';
    default:
      return String(entry[key as keyof Entry] ?? '—');
  }
}

async function load(): Promise<void> {
  const search = new URLSearchParams({ kind: activeKind, limit: '25' });
  if (activeKind === 'stage') search.set('stage', activeStage);

  const result = await apiFetch<{ entries: Entry[] }>(`/api/leaderboard?${search.toString()}`);

  if (!result.ok) {
    ui.body.replaceChildren();
    setText(
      ui.empty,
      settings.locale === 'ar' ? 'تعذر تحميل النتائج' : 'Could not load results',
    );
    show(ui.empty, true);
    return;
  }

  const entries = result.data.entries;
  const columns = columnsFor(activeKind);

  ui.head.replaceChildren(
    el(
      'tr',
      {},
      columns.map((column) => el('th', { text: column[settings.locale] })),
    ),
  );

  ui.body.replaceChildren(
    ...entries.map((entry) =>
      el(
        'tr',
        {},
        columns.map((column) => el('td', { text: formatCell(entry, column.key) })),
      ),
    ),
  );

  show(ui.empty, entries.length === 0);
  if (entries.length === 0) {
    setText(ui.empty, settings.locale === 'ar' ? 'لا توجد نتائج بعد' : 'No results yet');
  }
}

ui.toggleLocale.addEventListener('click', () => {
  settings.locale = settings.locale === 'ar' ? 'en' : 'ar';
  saveSettings(settings);
  applySettings(settings);
  applyLabels();
  buildTabs();
  buildStageFilter();
  void load();
});

ui.refresh.addEventListener('click', () => void load());

function applyLabels(): void {
  const l: Locale = settings.locale;
  setText($('#title'), t('results_title', l));
  setText(
    $('#subtitle'),
    l === 'ar' ? 'النتائج المعتمدة من الخادم فقط' : 'Server-validated results only',
  );
  ui.toggleLocale.textContent = l === 'ar' ? 'English' : 'العربية';
  ui.refresh.textContent = l === 'ar' ? 'تحديث' : 'Refresh';
}

applyLabels();
buildTabs();
buildStageFilter();
show(ui.stageFilter, false);
void load();

// A public board on a side screen should stay current without anyone touching it.
setInterval(() => void load(), 30_000);
