/**
 * Display HUD.
 *
 * The constraint that shaped this file: a spectator standing twenty metres
 * away, glancing up for two seconds, should be able to answer "who is
 * winning and is my friend still in it?" Everything else is secondary and
 * several things that would be useful up close were left out because they
 * add clutter without surviving the distance.
 */

import {
  ENERGY_MAX,
  GRADE_GLYPH,
  formatRaceTime,
  gradeText,
  t,
  type Course,
  type JumpGrade,
  type Locale,
  type RoomInfo,
  type ServerResultEntry,
  type StageDefinition,
} from '@riders/shared';

import { $, el, setText, setWidth, show } from '../lib/dom.js';
import type { HorseView } from '../net/prediction.js';

const SEAT_COLORS = [
  '#f2c66a',
  '#46bd8d',
  '#5b9fd4',
  '#d48e8e',
  '#b98ed4',
  '#e0a53c',
  '#7fd4c4',
  '#d4a17f',
];

interface RiderCard {
  root: HTMLElement;
  position: HTMLElement;
  name: HTMLElement;
  energy: HTMLElement;
  combo: HTMLElement;
  warn: HTMLElement;
  marker: HTMLElement;
}

export class DisplayHud {
  private readonly cards = new Map<string, RiderCard>();
  private readonly board = $('#rider-board');
  private readonly progressTrack = $('#progress-track');
  private readonly countdown = $('#countdown');
  private readonly gradeBurst = $('#grade-burst');
  private readonly operatorMessage = $('#operator-message');
  private readonly results = $('#results');
  private readonly podium = $('#podium');
  private readonly resultsBody = $('#results-body');
  private readonly joinPanel = $('#join-panel');
  private readonly attract = $('#attract');
  private readonly hud = $('#hud');
  private readonly connectionWarning = $('#connection-warning');
  private readonly diagnostics = $('#diagnostics');

  private course: Course | null = null;
  private gradeTimer: ReturnType<typeof setTimeout> | null = null;
  private lastCountdownSecond = -1;
  /** Live positions from the previous frame, for overtake detection. */
  private previousPositions = new Map<string, number>();

  constructor(private locale: Locale) {}

  setLocale(locale: Locale): void {
    this.locale = locale;
    document.documentElement.lang = locale;
    document.documentElement.dir = locale === 'ar' ? 'rtl' : 'ltr';
  }

  setCourse(course: Course, stage: StageDefinition): void {
    this.course = course;
    setText($('#stage-name'), stage.name[this.locale]);
    setText($('#stage-region'), stage.region[this.locale]);
    this.buildProgressTrack(course);
    this.cards.clear();
    this.board.replaceChildren();
  }

  private buildProgressTrack(course: Course): void {
    this.progressTrack.replaceChildren();
    for (const checkpoint of course.checkpoints) {
      const tick = el('div', { class: 'progress__checkpoint' });
      tick.style.insetInlineStart = `${(checkpoint.x / course.length) * 100}%`;
      this.progressTrack.append(tick);
    }
  }

  showAttract(visible: boolean): void {
    show(this.attract, visible);
    show(this.hud, !visible);
  }

  showJoinPanel(visible: boolean): void {
    show(this.joinPanel, visible);
  }

  setRoom(room: RoomInfo): void {
    setText($('#room-code'), room.code || '—');

    const taken = room.seats.filter((s) => s.playerId).length;
    setText(
      $('#player-count'),
      this.locale === 'ar'
        ? `${taken} من ${room.seatCount} فارس · ${room.spectatorCount} مشاهد`
        : `${taken} of ${room.seatCount} riders · ${room.spectatorCount} watching`,
    );

    const heat = $('#heat-label');
    if (room.heatLabel) {
      setText(heat, room.heatLabel[this.locale]);
      show(heat, true);
    } else {
      show(heat, false);
    }

    if (room.message) {
      setText(this.operatorMessage, room.message);
      show(this.operatorMessage, true);
    } else {
      show(this.operatorMessage, false);
    }
  }

  // ── Live race ──────────────────────────────────────────────────────────────

  /** Returns the ids of riders who gained a place since the last frame. */
  update(views: HorseView[], names: Map<string, string>): string[] {
    if (!this.course) return [];

    const overtakes: string[] = [];
    const sorted = [...views].sort((a, b) => {
      const pa = a.position || 99;
      const pb = b.position || 99;
      return pa - pb;
    });

    for (const view of sorted) {
      const card = this.ensureCard(view, names.get(view.playerId) ?? '—');

      setText(card.position, view.position > 0 ? String(view.position) : '—');
      setWidth(card.energy.firstElementChild as HTMLElement, view.energy / ENERGY_MAX);
      (card.energy.firstElementChild as HTMLElement).classList.toggle(
        'meter__fill--low',
        view.energy < 25,
      );

      // The combo is the one number worth showing live: it is what a
      // spectator can see the rider *earning*.
      setText(card.combo, view.combo > 0 ? `×${view.combo}` : '');

      card.root.classList.toggle('rider-card--leader', view.position === 1);
      card.root.classList.toggle('rider-card--disconnected', !view.connected);
      // A dropped rider is called out in words, not by fading alone.
      setText(card.warn, view.connected ? '' : t('net_reconnecting', this.locale));

      card.marker.style.insetInlineStart = `${Math.min((view.x / this.course.length) * 100, 100)}%`;

      const previous = this.previousPositions.get(view.playerId);
      if (previous !== undefined && view.position > 0 && view.position < previous) {
        overtakes.push(view.playerId);
      }
      this.previousPositions.set(view.playerId, view.position);
    }

    // Reorder the board so the leader is always at the top. The CSS
    // transition on the card turns this into a visible move up the list.
    for (let i = 0; i < sorted.length; i++) {
      const card = this.cards.get(sorted[i].playerId);
      if (card && this.board.children[i] !== card.root) {
        this.board.insertBefore(card.root, this.board.children[i] ?? null);
      }
    }

    return overtakes;
  }

  private ensureCard(view: HorseView, name: string): RiderCard {
    const existing = this.cards.get(view.playerId);
    if (existing) {
      setText(existing.name, name);
      return existing;
    }

    const color = SEAT_COLORS[view.seat % SEAT_COLORS.length];

    const position = el('div', { class: 'rider-card__position', text: '—' });
    const nameEl = el('div', { class: 'rider-card__name', text: name });
    const energyFill = el('div', { class: 'meter__fill' });
    const energy = el('div', { class: 'meter rider-card__energy' }, [energyFill]);
    const combo = el('div', { class: 'rider-card__combo' });
    const warn = el('div', { class: 'rider-card__warn' });

    const body = el('div', { class: 'rider-card__body' }, [
      nameEl,
      el('div', { class: 'rider-card__meta' }, [energy, combo]),
    ]);

    const root = el('div', { class: 'rider-card' }, [position, body, warn]);
    root.style.setProperty('--seat-color', color);

    const marker = el('div', { class: 'progress__marker' });
    marker.style.background = color;

    this.board.append(root);
    this.progressTrack.append(marker);

    const card: RiderCard = { root, position, name: nameEl, energy, combo, warn, marker };
    this.cards.set(view.playerId, card);
    return card;
  }

  /** Returns the countdown second when it changes, so audio can cue on it. */
  setCountdown(ticks: number): number | null {
    if (ticks <= 0) {
      show(this.countdown, false);
      this.lastCountdownSecond = -1;
      return null;
    }

    const second = Math.ceil(ticks / 60);
    show(this.countdown, true);
    if (second === this.lastCountdownSecond) return null;

    this.lastCountdownSecond = second;
    setText(
      this.countdown,
      second <= 0 ? t('countdown_go', this.locale) : String(second),
    );
    // Restart the pop animation on every change.
    this.countdown.style.animation = 'none';
    void this.countdown.offsetHeight;
    this.countdown.style.animation = '';
    return second;
  }

  showGrade(grade: JumpGrade, riderName: string): void {
    // Only the grades worth celebrating reach the big screen; showing every
    // EARLY and LATE would turn the centre of the display into noise.
    if (grade !== 'PERFECT' && grade !== 'GREAT') return;

    setText(this.gradeBurst, `${GRADE_GLYPH[grade]}  ${gradeText(grade, this.locale)}  ${riderName}`);
    this.gradeBurst.className = `grade-burst grade-${grade}`;
    show(this.gradeBurst, true);

    this.gradeBurst.style.animation = 'none';
    void this.gradeBurst.offsetHeight;
    this.gradeBurst.style.animation = '';

    if (this.gradeTimer) clearTimeout(this.gradeTimer);
    this.gradeTimer = setTimeout(() => show(this.gradeBurst, false), 900);
  }

  setConnectionWarning(text: string | null): void {
    if (text) {
      setText(this.connectionWarning, text);
      show(this.connectionWarning, true);
    } else {
      show(this.connectionWarning, false);
    }
  }

  setDiagnostics(lines: string[] | null): void {
    if (!lines) {
      show(this.diagnostics, false);
      return;
    }
    setText(this.diagnostics, lines.join('\n'));
    show(this.diagnostics, true);
  }

  // ── Results ────────────────────────────────────────────────────────────────

  showResults(entries: ServerResultEntry[]): void {
    const ranked = [...entries].sort((a, b) => (a.position || 99) - (b.position || 99));

    // Podium order on screen is 2 – 1 – 3, which is how a physical podium
    // reads and where a camera expects the winner to be.
    const podiumOrder = [ranked[1], ranked[0], ranked[2]].filter(Boolean);
    this.podium.replaceChildren(
      ...podiumOrder.map((entry) => {
        const place = entry.position;
        const step = el('div', { class: `podium__step podium__step--${place}` }, [
          el('div', { class: 'podium__name', text: entry.name }),
          el('div', { class: 'podium__region', text: entry.region || '—' }),
          el('div', { class: 'podium__time', text: formatRaceTime(entry.raceTimeMs) }),
          el('div', { class: 'podium__block', text: String(place) }),
        ]);
        return step;
      }),
    );

    this.resultsBody.replaceChildren(
      ...ranked.map((entry) => {
        const row = el('tr', {}, [
          el('td', { text: String(entry.position || '—') }),
          el('td', { text: entry.name }),
          el('td', { text: formatRaceTime(entry.raceTimeMs) }),
          el('td', { text: String(entry.score) }),
          el('td', { text: String(entry.perfectJumps) }),
          el('td', { text: `×${entry.bestCombo}` }),
        ]);
        if (!entry.validated) {
          // Say so plainly rather than quietly omitting the row: an operator
          // needs to know why a time is not going on the board.
          const note = el('span', {
            class: 'results-table__unvalidated',
            text: this.locale === 'ar' ? ' (غير معتمد للوحة)' : ' (not ranked)',
          });
          row.children[1].append(note);
        }
        return row;
      }),
    );

    setText($('#results-title'), t('results_title', this.locale));
    show(this.results, true);
  }

  hideResults(): void {
    show(this.results, false);
  }

  /** Clear per-race state so the next heat starts from a clean board. */
  resetForNextRace(): void {
    this.cards.clear();
    this.previousPositions.clear();
    this.board.replaceChildren();
    this.hideResults();
    show(this.countdown, false);
    show(this.gradeBurst, false);
    this.lastCountdownSecond = -1;
  }
}
