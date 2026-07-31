/**
 * Game-mode rules.
 *
 * A mode is a small policy object rather than a branch scattered through the
 * room code: how many seats it wants, whether it finishes on a distance,
 * whether results are ranked, and how it behaves when a racer drops.
 */

import { MAX_RACERS, MIN_RACERS } from './constants.js';
import type { GameMode, StageId } from './types.js';

export interface ModeDefinition {
  id: GameMode;
  name: { ar: string; en: string };
  description: { ar: string; en: string };
  minRacers: number;
  maxRacers: number;
  /** Ranked results are eligible for the competitive leaderboards. */
  ranked: boolean;
  /** A severe collision ends the run. Off for every public-event mode. */
  eliminationOnSevere: boolean;
  /** The course never ends; difficulty ramps instead. */
  endless: boolean;
  /** Racers run one after another rather than simultaneously. */
  sequential: boolean;
  /** Spectators may open polls that affect the next race. */
  spectatorInfluence: boolean;
  /** Ghost data from stored runs is loaded into the race. */
  usesGhosts: boolean;
}

export const MODES: Record<GameMode, ModeDefinition> = {
  live_race: {
    id: 'live_race',
    name: { ar: 'سباق مباشر', en: 'Live Race' },
    description: {
      ar: 'من ٢ إلى ٨ فرسان في سباق واحد متزامن',
      en: '2 to 8 riders in one synchronised race',
    },
    minRacers: MIN_RACERS,
    maxRacers: MAX_RACERS,
    ranked: true,
    eliminationOnSevere: false,
    endless: false,
    sequential: false,
    spectatorInfluence: false,
    usesGhosts: false,
  },
  tournament: {
    id: 'tournament',
    name: { ar: 'بطولة', en: 'Tournament' },
    description: {
      ar: 'تصفيات ثم نصف نهائي ثم نهائي، مع ترتيب تراكمي',
      en: 'Heats, semi-finals and a final, with cumulative standings',
    },
    minRacers: MIN_RACERS,
    maxRacers: MAX_RACERS,
    ranked: true,
    eliminationOnSevere: false,
    endless: false,
    sequential: false,
    spectatorInfluence: false,
    usesGhosts: false,
  },
  time_trial: {
    id: 'time_trial',
    name: { ar: 'ضد الساعة', en: 'Time Trial' },
    description: {
      ar: 'فارس واحد ضد الساعة ولوحة المتصدرين',
      en: 'One rider against the clock and the leaderboard',
    },
    minRacers: 1,
    maxRacers: 1,
    ranked: true,
    eliminationOnSevere: false,
    endless: false,
    sequential: true,
    spectatorInfluence: false,
    usesGhosts: false,
  },
  ghost_race: {
    id: 'ghost_race',
    name: { ar: 'سباق الأشباح', en: 'Ghost Race' },
    description: {
      ar: 'نافس أفضل الجولات المسجّلة والمعتمدة من الخادم',
      en: 'Race stored, server-validated runs',
    },
    minRacers: 1,
    maxRacers: 4,
    ranked: true,
    eliminationOnSevere: false,
    endless: false,
    sequential: false,
    spectatorInfluence: false,
    usesGhosts: true,
  },
  team_relay: {
    id: 'team_relay',
    name: { ar: 'تتابع الفرق', en: 'Team Relay' },
    description: {
      ar: 'كل فارس يكمل مقطعاً من المسار لزمن الفريق',
      en: 'Each rider runs one leg toward a shared team time',
    },
    minRacers: 2,
    maxRacers: MAX_RACERS,
    ranked: true,
    eliminationOnSevere: false,
    endless: false,
    sequential: true,
    spectatorInfluence: false,
    usesGhosts: false,
  },
  endless: {
    id: 'endless',
    name: { ar: 'رحلة المملكة', en: 'Endless Saudi Journey' },
    description: {
      ar: 'رحلة فردية تزداد صعوبة وتنتقل بين مناطق المملكة',
      en: 'A solo journey that ramps in difficulty across the regions',
    },
    minRacers: 1,
    maxRacers: 1,
    ranked: true,
    eliminationOnSevere: false,
    endless: true,
    sequential: false,
    spectatorInfluence: false,
    usesGhosts: false,
  },
  spectator_challenge: {
    id: 'spectator_challenge',
    name: { ar: 'تحدي الجمهور', en: 'Spectator Challenge' },
    description: {
      ar: 'الجمهور يصوّت على المرحلة القادمة ضمن حدود عادلة',
      en: 'The crowd votes on the next stage, within fair limits',
    },
    minRacers: MIN_RACERS,
    maxRacers: MAX_RACERS,
    ranked: false,
    eliminationOnSevere: false,
    endless: false,
    sequential: false,
    spectatorInfluence: true,
    usesGhosts: false,
  },
};

export function getMode(id: GameMode): ModeDefinition {
  const mode = MODES[id];
  if (!mode) throw new Error(`Unknown mode: ${id}`);
  return mode;
}

export function isGameMode(v: unknown): v is GameMode {
  return typeof v === 'string' && v in MODES;
}

/**
 * Endless mode ramps by cycling the tour and tightening the course each lap.
 * Returns the stage and a difficulty multiplier for the given lap.
 */
export function endlessLap(lap: number, order: StageId[]): { stageId: StageId; difficulty: number } {
  return {
    stageId: order[lap % order.length],
    difficulty: 1 + Math.min(lap * 0.12, 1.2),
  };
}

/**
 * Spectator influence is deliberately weak: crowd events may only change the
 * *environment* for everyone equally, never a specific racer's state.
 */
export const SPECTATOR_EVENTS = [
  {
    id: 'crowd_roar',
    name: { ar: 'هتاف الجمهور', en: 'Crowd Roar' },
    description: {
      ar: 'يزيد طاقة كل الفرسان بمقدار بسيط ومتساوٍ',
      en: 'A small, equal energy lift for every rider',
    },
    effect: { energyForAll: 8 },
  },
  {
    id: 'evening_wind',
    name: { ar: 'رياح المساء', en: 'Evening Wind' },
    description: {
      ar: 'رياح خفيفة تؤثر على الجميع بالتساوي',
      en: 'A light headwind, applied equally to everyone',
    },
    effect: { dragForAll: 0.35 },
  },
  {
    id: 'festival_lights',
    name: { ar: 'أضواء المهرجان', en: 'Festival Lights' },
    description: { ar: 'تأثير بصري احتفالي فقط', en: 'A purely visual celebration' },
    effect: {},
  },
] as const;
