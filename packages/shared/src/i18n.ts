/**
 * Interface strings.
 *
 * Arabic is the primary language and the default; English is the fallback.
 * The controller imports this module directly, so it stays plain data with no
 * dependencies.
 */

import type { JumpGrade, Locale } from './types.js';

export type StringKey = keyof typeof STRINGS;

export const STRINGS = {
  // Identity
  game_title: { ar: 'فرسان المملكة', en: 'Riders of the Kingdom' },
  game_subtitle: {
    ar: 'تسابق عبر أرض المملكة، أتقن القفزة، واعتلِ منصة الأبطال',
    en: 'Race across the Kingdom, master the jump, take the podium',
  },

  // Joining
  join_scan: { ar: 'امسح الرمز للانضمام', en: 'Scan to join' },
  join_code: { ar: 'رمز الغرفة', en: 'Room code' },
  join_enter_code: { ar: 'أدخل رمز الغرفة', en: 'Enter room code' },
  join_enter_name: { ar: 'اكتب اسمك', en: 'Enter your name' },
  join_choose_horse: { ar: 'اختر فرسك', en: 'Choose your horse' },
  join_choose_region: { ar: 'اختر منطقتك', en: 'Choose your region' },
  join_button: { ar: 'انضم للسباق', en: 'Join the race' },
  join_spectate: { ar: 'مشاهدة فقط', en: 'Spectate only' },
  join_locked: { ar: 'الانضمام مغلق حالياً', en: 'Joining is locked' },
  join_full: { ar: 'الغرفة ممتلئة', en: 'The room is full' },

  // Lobby
  lobby_waiting: { ar: 'بانتظار الفرسان', en: 'Waiting for riders' },
  lobby_ready: { ar: 'جاهز', en: 'Ready' },
  lobby_not_ready: { ar: 'غير جاهز', en: 'Not ready' },
  lobby_press_ready: { ar: 'اضغط عندما تكون جاهزاً', en: 'Press when you are ready' },
  lobby_seat: { ar: 'المقعد', en: 'Seat' },
  lobby_players: { ar: 'الفرسان', en: 'Riders' },
  lobby_spectators: { ar: 'المشاهدون', en: 'Spectators' },

  // Countdown / race
  countdown_get_ready: { ar: 'استعدوا', en: 'Get ready' },
  countdown_go: { ar: 'انطلق', en: 'GO' },
  race_position: { ar: 'المركز', en: 'Position' },
  race_energy: { ar: 'الطاقة', en: 'Energy' },
  race_speed: { ar: 'السرعة', en: 'Speed' },
  race_combo: { ar: 'التتابع', en: 'Combo' },
  race_checkpoint: { ar: 'نقطة تفتيش', en: 'Checkpoint' },
  race_final_stretch: { ar: 'المسافة الأخيرة', en: 'Final stretch' },
  race_paused: { ar: 'السباق متوقف مؤقتاً', en: 'Race paused' },

  // Controls
  ctrl_left: { ar: 'يسار', en: 'Left' },
  ctrl_right: { ar: 'يمين', en: 'Right' },
  ctrl_jump: { ar: 'قفز', en: 'Jump' },
  ctrl_boost: { ar: 'اندفاع', en: 'Boost' },
  ctrl_rein: { ar: 'لجام', en: 'Rein' },
  ctrl_hint_cadence: {
    ar: 'بدّل بين اليسار واليمين بإيقاع منتظم',
    en: 'Alternate left and right in a steady rhythm',
  },
  ctrl_hint_jump: { ar: 'اقفز قبل الحاجز مباشرة', en: 'Jump just before the obstacle' },
  ctrl_hint_boost: { ar: 'الاندفاع يستهلك طاقتك', en: 'Boost drains your energy' },
  ctrl_hint_rein: { ar: 'اللجام يبطئك لكنه يوسّع نافذة القفز', en: 'Rein slows you but widens the jump window' },
  ctrl_hint_branch: { ar: 'اضغط الاندفاع لدخول المسار القصير', en: 'Press Boost to commit to the short line' },
  ctrl_obstacle_near: { ar: 'حاجز قريب', en: 'Obstacle ahead' },
  ctrl_rhythm_good: { ar: 'إيقاع ممتاز', en: 'Great rhythm' },
  ctrl_rhythm_lost: { ar: 'استعد إيقاعك', en: 'Find your rhythm' },
  ctrl_energy_low: { ar: 'طاقتك منخفضة', en: 'Energy is low' },

  // Jump feedback
  grade_perfect: { ar: 'مثالي', en: 'PERFECT' },
  grade_great: { ar: 'رائع', en: 'GREAT' },
  grade_good: { ar: 'جيد', en: 'GOOD' },
  grade_early: { ar: 'مبكر', en: 'EARLY' },
  grade_late: { ar: 'متأخر', en: 'LATE' },
  grade_missed: { ar: 'فائت', en: 'MISSED' },
  grade_rejected: { ar: 'غير ممكن', en: 'NOT NOW' },

  // Results
  results_title: { ar: 'النتائج', en: 'Results' },
  results_winner: { ar: 'الفائز', en: 'Winner' },
  results_time: { ar: 'الزمن', en: 'Time' },
  results_score: { ar: 'النقاط', en: 'Score' },
  results_perfect_jumps: { ar: 'قفزات مثالية', en: 'Perfect jumps' },
  results_best_combo: { ar: 'أطول تتابع', en: 'Best combo' },
  results_max_speed: { ar: 'أقصى سرعة', en: 'Top speed' },
  results_accuracy: { ar: 'دقة القفز', en: 'Jump accuracy' },
  results_rematch: { ar: 'إعادة السباق', en: 'Rematch' },
  results_podium: { ar: 'منصة الأبطال', en: 'Podium' },
  results_champion: { ar: 'بطل المملكة', en: 'Kingdom Champion' },

  // Connection
  net_connecting: { ar: 'جارٍ الاتصال…', en: 'Connecting…' },
  net_connected: { ar: 'متصل', en: 'Connected' },
  net_reconnecting: { ar: 'جارٍ إعادة الاتصال…', en: 'Reconnecting…' },
  net_reconnected: { ar: 'تم استعادة الاتصال', en: 'Reconnected' },
  net_lost: { ar: 'انقطع الاتصال', en: 'Connection lost' },
  net_weak: { ar: 'الاتصال ضعيف', en: 'Weak connection' },
  net_seat_held: { ar: 'مقعدك محجوز لك', en: 'Your seat is being held' },

  // Accessibility / settings
  settings: { ar: 'الإعدادات', en: 'Settings' },
  setting_language: { ar: 'اللغة', en: 'Language' },
  setting_high_contrast: { ar: 'تباين عالٍ', en: 'High contrast' },
  setting_reduced_motion: { ar: 'تقليل الحركة', en: 'Reduced motion' },
  setting_vibration: { ar: 'الاهتزاز', en: 'Vibration' },
  setting_captions: { ar: 'وصف الأصوات', en: 'Sound captions' },
  setting_quality: { ar: 'جودة الرسوم', en: 'Graphics quality' },
  setting_music: { ar: 'الموسيقى', en: 'Music' },
  setting_sfx: { ar: 'المؤثرات', en: 'Effects' },
  setting_ambience: { ar: 'الأجواء', en: 'Ambience' },
  setting_announcer: { ar: 'المعلّق', en: 'Announcer' },

  // Host
  host_title: { ar: 'لوحة المشغّل', en: 'Operator Console' },
  host_create_room: { ar: 'إنشاء غرفة', en: 'Create room' },
  host_start: { ar: 'ابدأ العد التنازلي', en: 'Start countdown' },
  host_pause: { ar: 'إيقاف مؤقت', en: 'Pause' },
  host_restart: { ar: 'إعادة السباق', en: 'Restart race' },
  host_lock_joins: { ar: 'إغلاق الانضمام', en: 'Lock joins' },
  host_open_joins: { ar: 'فتح الانضمام', en: 'Open joins' },
  host_emergency: { ar: 'رسالة طارئة', en: 'Emergency message' },
  host_export: { ar: 'تصدير النتائج', en: 'Export results' },
  host_diagnostics: { ar: 'تشخيص الشبكة', en: 'Network diagnostics' },
} as const;

export function t(key: StringKey, locale: Locale = 'ar'): string {
  const entry = STRINGS[key];
  if (!entry) return String(key);
  return entry[locale] ?? entry.en;
}

const GRADE_KEYS: Record<JumpGrade, StringKey> = {
  PERFECT: 'grade_perfect',
  GREAT: 'grade_great',
  GOOD: 'grade_good',
  EARLY: 'grade_early',
  LATE: 'grade_late',
  MISSED: 'grade_missed',
  REJECTED: 'grade_rejected',
};

export function gradeText(grade: JumpGrade, locale: Locale = 'ar'): string {
  return t(GRADE_KEYS[grade], locale);
}

/**
 * Jump quality is never communicated by colour alone: every grade also has a
 * distinct glyph and a distinct word, for colour-blind players and for
 * spectators reading the big screen from thirty metres away.
 */
export const GRADE_GLYPH: Record<JumpGrade, string> = {
  PERFECT: '★★★',
  GREAT: '★★',
  GOOD: '★',
  EARLY: '↑',
  LATE: '↓',
  MISSED: '✕',
  REJECTED: '—',
};

export function dir(locale: Locale): 'rtl' | 'ltr' {
  return locale === 'ar' ? 'rtl' : 'ltr';
}

/** Regions offered on the join screen, used for the podium badge. */
export const REGIONS: { id: string; ar: string; en: string }[] = [
  { id: 'riyadh', ar: 'الرياض', en: 'Riyadh' },
  { id: 'makkah', ar: 'مكة المكرمة', en: 'Makkah' },
  { id: 'madinah', ar: 'المدينة المنورة', en: 'Madinah' },
  { id: 'eastern', ar: 'المنطقة الشرقية', en: 'Eastern Province' },
  { id: 'asir', ar: 'عسير', en: 'Asir' },
  { id: 'tabuk', ar: 'تبوك', en: 'Tabuk' },
  { id: 'qassim', ar: 'القصيم', en: 'Qassim' },
  { id: 'hail', ar: 'حائل', en: "Ha'il" },
  { id: 'jazan', ar: 'جازان', en: 'Jazan' },
  { id: 'najran', ar: 'نجران', en: 'Najran' },
  { id: 'albaha', ar: 'الباحة', en: 'Al Bahah' },
  { id: 'aljouf', ar: 'الجوف', en: 'Al Jouf' },
  { id: 'northern', ar: 'الحدود الشمالية', en: 'Northern Borders' },
];

/**
 * Horse skins. Cosmetic only — every horse in a race has identical
 * acceleration, top speed, energy and jump behaviour.
 */
export const HORSE_SKINS: { id: string; ar: string; en: string; coat: string; mane: string }[] = [
  { id: 'kuhaylan', ar: 'كحيلان', en: 'Kuhaylan', coat: '#5b3d2b', mane: '#2b1c12' },
  { id: 'saqlawi', ar: 'صقلاوي', en: 'Saqlawi', coat: '#c9a074', mane: '#8a6444' },
  { id: 'hamdani', ar: 'حمداني', en: 'Hamdani', coat: '#e6e2dc', mane: '#b9b2a8' },
  { id: 'ubayyan', ar: 'عبيان', en: 'Ubayyan', coat: '#8e4a35', mane: '#4a251a' },
  { id: 'dahman', ar: 'دهمان', en: 'Dahman', coat: '#2f2b2a', mane: '#151312' },
  { id: 'shuwayman', ar: 'شويمان', en: 'Shuwayman', coat: '#9b8fa6', mane: '#5d5468' },
  { id: 'rabdan', ar: 'ربدان', en: 'Rabdan', coat: '#a8763f', mane: '#6b4623' },
  { id: 'maneghi', ar: 'معنقي', en: 'Maneghi', coat: '#d8c39a', mane: '#a08a5e' },
];
