/**
 * The Saudi Tour — stage definitions.
 *
 * A stage is data, not code: it declares its palette, atmosphere, terrain
 * behaviour, obstacle family and one signature mechanic. The course generator
 * (`course.ts`) turns a stage plus a seed into an identical course for every
 * racer; the renderer reads the same object to build the scene.
 */

import type { ObstacleKind, StageId, SurfaceType } from './types.js';

/** The one mechanic that makes a stage feel different to play. */
export type StageMechanic =
  | 'elevation' // Taif — climbs cost stamina, descents give it back as speed
  | 'crosswind' // Jeddah — lateral gusts nudge the takeoff window
  | 'speed_gates' // Riyadh — timed gates that reward boost discipline
  | 'branching' // AlUla — safe long line vs. risky short line
  | 'low_traction' // Asir — slippery landings, visibility drops
  | 'mixed_surface' // Eastern — soft sand drag alternating with firm track
  | 'championship'; // Final — a curated blend of the above

export interface StageAtmosphere {
  /** Sky gradient, top → horizon. */
  skyTop: string;
  skyHorizon: string;
  /** Directional (sun/moon) light. */
  sunColor: string;
  sunIntensity: number;
  /** Sun elevation/azimuth in degrees, drives shadow direction. */
  sunElevation: number;
  sunAzimuth: number;
  ambientColor: string;
  ambientIntensity: number;
  fogColor: string;
  /** Exponential fog density. Higher = closer horizon. */
  fogDensity: number;
  /** Ground/track base tint. */
  groundColor: string;
  /** Distant parallax layer tints, far → near. */
  layerColors: string[];
  /** Optional weather overlay driven by the particle system. */
  weather: 'clear' | 'light_fog' | 'sea_spray' | 'dust' | 'light_rain' | 'night_clear';
  /** Ambient particle density multiplier (0 disables). */
  weatherIntensity: number;
  /** Night stages switch the display UI to a darker treatment. */
  night: boolean;
}

export interface StageAudio {
  /** Ambience bed id resolved by the audio manager. */
  ambience: string;
  /** Music stem set id. */
  musicSet: string;
  /** Crowd presence 0..1 — museums and canyons are quieter than Riyadh. */
  crowd: number;
  /** Reverb send used for canyon echo. */
  reverb: number;
}

export interface StageTerrainProfile {
  /** Surfaces this stage may lay down, with relative weights. */
  surfaces: { surface: SurfaceType; weight: number }[];
  /** Slope range in rise/run. */
  slopeMin: number;
  slopeMax: number;
  /** Metres per terrain segment. */
  segmentMin: number;
  segmentMax: number;
  /** How strongly slope translates into speed change. */
  slopeInfluence: number;
}

export interface StageObstacleProfile {
  kinds: { kind: ObstacleKind; weight: number }[];
  /** Metres between obstacles. Tighter = harder. */
  spacingMin: number;
  spacingMax: number;
  heightMin: number;
  heightMax: number;
  widthMin: number;
  widthMax: number;
  /** Chance an obstacle is placed as a two- or three-piece combination. */
  comboChance: number;
}

export interface StageDefinition {
  id: StageId;
  order: number;
  name: { ar: string; en: string };
  region: { ar: string; en: string };
  tagline: { ar: string; en: string };
  /** Race distance in metres. */
  length: number;
  checkpointCount: number;
  mechanic: StageMechanic;
  /** Global difficulty 1..5, used for tournament seeding and endless ramps. */
  difficulty: number;
  atmosphere: StageAtmosphere;
  audio: StageAudio;
  terrain: StageTerrainProfile;
  obstacles: StageObstacleProfile;
  /** Signature landmarks placed deterministically along the parallax layers. */
  landmarks: string[];
  /** Multiplier applied to the horse's achievable top speed on this stage. */
  paceFactor: number;
  /** Extra drag from wind, spray or altitude. m/s² at top speed. */
  ambientDrag: number;
  /** Stage-specific mechanic tuning, read by the simulation. */
  mechanicParams: Record<string, number>;
  /** Whether an event-lit night variant exists for this stage. */
  hasNightVariant: boolean;
}

const TAIF: StageDefinition = {
  id: 'taif',
  order: 1,
  name: { ar: 'مرتفعات الطائف', en: 'Taif Mountain Run' },
  region: { ar: 'الطائف', en: 'Taif' },
  tagline: {
    ar: 'اصعد بين الورد والضباب، ووفّر طاقتك للهبوط',
    en: 'Climb through rose terraces and morning mist — save your stamina for the descent',
  },
  length: 1020,
  checkpointCount: 4,
  mechanic: 'elevation',
  difficulty: 2,
  atmosphere: {
    skyTop: '#7fb2d8',
    skyHorizon: '#f2dfc4',
    sunColor: '#ffe6bd',
    sunIntensity: 1.15,
    sunElevation: 18,
    sunAzimuth: 105,
    ambientColor: '#9fb8cc',
    ambientIntensity: 0.62,
    fogColor: '#d9e3ea',
    fogDensity: 0.0042,
    groundColor: '#8f7a5f',
    layerColors: ['#b9c9d6', '#93a8b8', '#6f8494', '#4e6270'],
    weather: 'light_fog',
    weatherIntensity: 0.55,
    night: false,
  },
  audio: { ambience: 'mountain_morning', musicSet: 'taif', crowd: 0.35, reverb: 0.25 },
  terrain: {
    surfaces: [
      { surface: 'firm', weight: 5 },
      { surface: 'rock', weight: 3 },
      { surface: 'grass', weight: 2 },
    ],
    slopeMin: -0.11,
    slopeMax: 0.12,
    segmentMin: 55,
    segmentMax: 110,
    slopeInfluence: 1.0,
  },
  obstacles: {
    kinds: [
      { kind: 'hurdle', weight: 6 },
      { kind: 'log', weight: 3 },
      { kind: 'ditch', weight: 2 },
    ],
    spacingMin: 42,
    spacingMax: 76,
    heightMin: 0.85,
    heightMax: 1.35,
    widthMin: 1.1,
    widthMax: 2.0,
    comboChance: 0.18,
  },
  landmarks: ['taif_ridge', 'rose_terrace', 'cable_car_pylon', 'mountain_road', 'racecourse_stand'],
  paceFactor: 0.96,
  ambientDrag: 0.35,
  mechanicParams: {
    /** Extra energy per second per unit of positive slope. */
    climbEnergyCost: 22,
    /** Speed gained per unit of negative slope. */
    descentSpeedGain: 26,
    /** Headwind gusts on exposed ridges. */
    gustStrength: 0.8,
  },
  hasNightVariant: false,
};

const JEDDAH: StageDefinition = {
  id: 'jeddah',
  order: 2,
  name: { ar: 'انطلاقة جدة', en: 'Jeddah Red Sea Dash' },
  region: { ar: 'جدة', en: 'Jeddah' },
  tagline: {
    ar: 'الكورنيش والغروب — احذر الرياح الجانبية والمقاطع المبللة',
    en: 'Corniche and sunset — mind the side winds and the wet track',
  },
  length: 1080,
  checkpointCount: 4,
  mechanic: 'crosswind',
  difficulty: 2,
  atmosphere: {
    skyTop: '#3f5f96',
    skyHorizon: '#ffb17a',
    sunColor: '#ffcf9b',
    sunIntensity: 1.25,
    sunElevation: 8,
    sunAzimuth: 265,
    ambientColor: '#8fa6c4',
    ambientIntensity: 0.7,
    fogColor: '#f0c4a4',
    fogDensity: 0.0028,
    groundColor: '#9a8b74',
    layerColors: ['#f3b78c', '#c98c74', '#7d6a75', '#3f4356'],
    weather: 'sea_spray',
    weatherIntensity: 0.5,
    night: false,
  },
  audio: { ambience: 'coast_evening', musicSet: 'jeddah', crowd: 0.5, reverb: 0.18 },
  terrain: {
    surfaces: [
      { surface: 'firm', weight: 6 },
      { surface: 'wet', weight: 3 },
      { surface: 'bridge', weight: 1 },
    ],
    slopeMin: -0.04,
    slopeMax: 0.04,
    segmentMin: 60,
    segmentMax: 120,
    slopeInfluence: 0.6,
  },
  obstacles: {
    kinds: [
      { kind: 'barrier', weight: 6 },
      { kind: 'bridge_gap', weight: 3 },
      { kind: 'water', weight: 2 },
    ],
    spacingMin: 40,
    spacingMax: 70,
    heightMin: 0.7,
    heightMax: 1.2,
    widthMin: 1.2,
    widthMax: 2.6,
    comboChance: 0.22,
  },
  landmarks: ['red_sea_horizon', 'fountain_silhouette', 'palm_row', 'waterfront_tower', 'gull_flock'],
  paceFactor: 1.0,
  ambientDrag: 0.5,
  mechanicParams: {
    /** Peak lateral gust, shifts the ideal takeoff point. */
    crosswindStrength: 1.1,
    /** Gust period in metres. */
    crosswindPeriod: 180,
    /** Traction multiplier on wet track. */
    wetTraction: 0.78,
  },
  hasNightVariant: true,
};

const RIYADH: StageDefinition = {
  id: 'riyadh',
  order: 3,
  name: { ar: 'سباق الرياض الليلي', en: 'Riyadh Night Sprint' },
  region: { ar: 'الرياض', en: 'Riyadh' },
  tagline: {
    ar: 'أسرع مسار في الجولة — بوابات السرعة لا تنتظر أحداً',
    en: 'The fastest course on the tour — the speed gates wait for no one',
  },
  length: 1000,
  checkpointCount: 5,
  mechanic: 'speed_gates',
  difficulty: 4,
  atmosphere: {
    skyTop: '#070d1c',
    skyHorizon: '#1d2b4d',
    sunColor: '#9fc4ff',
    sunIntensity: 0.55,
    sunElevation: 62,
    sunAzimuth: 200,
    ambientColor: '#3a4a72',
    ambientIntensity: 0.5,
    fogColor: '#101a30',
    fogDensity: 0.0035,
    groundColor: '#3b3a3e',
    layerColors: ['#1b2540', '#232f52', '#2f3d66', '#3d4c7a'],
    weather: 'night_clear',
    weatherIntensity: 0.2,
    night: true,
  },
  audio: { ambience: 'city_night', musicSet: 'riyadh', crowd: 0.95, reverb: 0.3 },
  terrain: {
    surfaces: [
      { surface: 'firm', weight: 8 },
      { surface: 'sand', weight: 1 },
    ],
    slopeMin: -0.03,
    slopeMax: 0.03,
    segmentMin: 70,
    segmentMax: 140,
    slopeInfluence: 0.5,
  },
  obstacles: {
    kinds: [
      { kind: 'gate', weight: 5 },
      { kind: 'hurdle', weight: 4 },
      { kind: 'barrier', weight: 3 },
    ],
    spacingMin: 32,
    spacingMax: 55,
    heightMin: 0.8,
    heightMax: 1.3,
    widthMin: 1.0,
    widthMax: 1.8,
    comboChance: 0.38,
  },
  landmarks: ['riyadh_skyline', 'illuminated_gate', 'event_screen', 'desert_edge', 'crowd_stand'],
  paceFactor: 1.08,
  ambientDrag: 0.28,
  mechanicParams: {
    /** Speed bonus for passing a gate at pace, m/s. */
    gateBoost: 1.6,
    /** Minimum speed to trigger the gate bonus. */
    gateMinSpeed: 13.0,
    /** Boost cooldown multiplier — Riyadh rewards boost management. */
    boostCooldownFactor: 0.8,
  },
  hasNightVariant: false,
};

const ALULA: StageDefinition = {
  id: 'alula',
  order: 4,
  name: { ar: 'تحدي وادي العلا', en: 'AlUla Canyon Challenge' },
  region: { ar: 'العلا', en: 'AlUla' },
  tagline: {
    ar: 'الطريق الآمن أطول، والطريق القصير لا يسامح',
    en: 'The safe line is longer. The short line does not forgive.',
  },
  length: 1140,
  checkpointCount: 5,
  mechanic: 'branching',
  difficulty: 4,
  atmosphere: {
    skyTop: '#122043',
    skyHorizon: '#e0a463',
    sunColor: '#ffd08a',
    sunIntensity: 1.0,
    sunElevation: 12,
    sunAzimuth: 78,
    ambientColor: '#8b6a54',
    ambientIntensity: 0.55,
    fogColor: '#c9975f',
    fogDensity: 0.005,
    groundColor: '#b3855a',
    layerColors: ['#d8a56f', '#b57f52', '#8a5c3c', '#5d3d2a'],
    weather: 'dust',
    weatherIntensity: 0.7,
    night: false,
  },
  audio: { ambience: 'canyon', musicSet: 'alula', crowd: 0.25, reverb: 0.75 },
  terrain: {
    surfaces: [
      { surface: 'sand', weight: 4 },
      { surface: 'rock', weight: 5 },
      { surface: 'firm', weight: 2 },
    ],
    slopeMin: -0.08,
    slopeMax: 0.08,
    segmentMin: 45,
    segmentMax: 95,
    slopeInfluence: 0.9,
  },
  obstacles: {
    kinds: [
      { kind: 'rockfall', weight: 5 },
      { kind: 'ditch', weight: 3 },
      { kind: 'hurdle', weight: 2 },
      { kind: 'log', weight: 2 },
    ],
    spacingMin: 36,
    spacingMax: 68,
    heightMin: 0.9,
    heightMax: 1.5,
    widthMin: 1.3,
    widthMax: 3.0,
    comboChance: 0.3,
  },
  landmarks: ['sandstone_monolith', 'rock_arch', 'canyon_wall', 'desert_shrub', 'star_field'],
  paceFactor: 0.99,
  ambientDrag: 0.42,
  mechanicParams: {
    /** Number of branch opportunities on the course. */
    branchCount: 2,
    /** Metres saved by the short line. */
    shortcutMetres: 55,
    /** Obstacle density multiplier inside a shortcut. */
    shortcutDensity: 1.7,
    /** Distance ahead at which the echo warning cue fires. */
    echoWarningDistance: 28,
  },
  hasNightVariant: true,
};

const ASIR: StageDefinition = {
  id: 'asir',
  order: 5,
  name: { ar: 'درب غيوم عسير', en: 'Asir Cloud Trail' },
  region: { ar: 'عسير', en: 'Asir' },
  tagline: {
    ar: 'مدرجات خضراء ومطر خفيف — التوازن أهم من السرعة',
    en: 'Green terraces and light rain — balance matters more than speed',
  },
  length: 1000,
  checkpointCount: 4,
  mechanic: 'low_traction',
  difficulty: 3,
  atmosphere: {
    skyTop: '#6d7f96',
    skyHorizon: '#c6ccc9',
    sunColor: '#d9e4e8',
    sunIntensity: 0.8,
    sunElevation: 34,
    sunAzimuth: 140,
    ambientColor: '#93a29c',
    ambientIntensity: 0.75,
    fogColor: '#c2cbc8',
    fogDensity: 0.0085,
    groundColor: '#5f6f4c',
    layerColors: ['#aebfb4', '#8ba08f', '#63796a', '#42544a'],
    weather: 'light_rain',
    weatherIntensity: 0.85,
    night: false,
  },
  audio: { ambience: 'highland_rain', musicSet: 'asir', crowd: 0.3, reverb: 0.4 },
  terrain: {
    surfaces: [
      { surface: 'grass', weight: 5 },
      { surface: 'wet', weight: 4 },
      { surface: 'bridge', weight: 2 },
    ],
    slopeMin: -0.09,
    slopeMax: 0.1,
    segmentMin: 40,
    segmentMax: 85,
    slopeInfluence: 0.95,
  },
  obstacles: {
    kinds: [
      { kind: 'log', weight: 4 },
      { kind: 'water', weight: 4 },
      { kind: 'hurdle', weight: 3 },
      { kind: 'bridge_gap', weight: 2 },
    ],
    spacingMin: 38,
    spacingMax: 72,
    heightMin: 0.75,
    heightMax: 1.25,
    widthMin: 1.2,
    widthMax: 2.4,
    comboChance: 0.24,
  },
  landmarks: ['terrace_field', 'stone_tower', 'high_bridge', 'cloud_bank', 'juniper_stand'],
  paceFactor: 0.94,
  ambientDrag: 0.45,
  mechanicParams: {
    /** Global traction multiplier — affects landing stability. */
    traction: 0.7,
    /** Extra stumble chance on a heavy landing. */
    slipRisk: 0.35,
    /** Fog density added during the low-visibility section. */
    visibilityDrop: 0.006,
    /** Length of the low-visibility section, metres. */
    visibilitySectionLength: 220,
  },
  hasNightVariant: false,
};

const EASTERN: StageDefinition = {
  id: 'eastern',
  order: 6,
  name: { ar: 'سباق الساحل الشرقي', en: 'Eastern Coast Run' },
  region: { ar: 'المنطقة الشرقية', en: 'Eastern Province' },
  tagline: {
    ar: 'رمال ناعمة ومسار صلب — اختر خطك بذكاء',
    en: 'Soft sand and firm track — pick your line wisely',
  },
  length: 1100,
  checkpointCount: 4,
  mechanic: 'mixed_surface',
  difficulty: 3,
  atmosphere: {
    skyTop: '#2f4f7a',
    skyHorizon: '#f6c583',
    sunColor: '#ffd9a0',
    sunIntensity: 1.2,
    sunElevation: 10,
    sunAzimuth: 288,
    ambientColor: '#93a3bd',
    ambientIntensity: 0.68,
    fogColor: '#e9c295',
    fogDensity: 0.0032,
    groundColor: '#c2a97e',
    layerColors: ['#f7c98f', '#d2a374', '#8f7d70', '#4c5163'],
    weather: 'clear',
    weatherIntensity: 0.3,
    night: false,
  },
  audio: { ambience: 'gulf_coast', musicSet: 'eastern', crowd: 0.55, reverb: 0.2 },
  terrain: {
    surfaces: [
      { surface: 'sand', weight: 5 },
      { surface: 'firm', weight: 5 },
      { surface: 'bridge', weight: 1 },
    ],
    slopeMin: -0.05,
    slopeMax: 0.06,
    segmentMin: 50,
    segmentMax: 100,
    slopeInfluence: 0.7,
  },
  obstacles: {
    kinds: [
      { kind: 'barrier', weight: 4 },
      { kind: 'ditch', weight: 3 },
      { kind: 'hurdle', weight: 3 },
      { kind: 'bridge_gap', weight: 2 },
    ],
    spacingMin: 40,
    spacingMax: 74,
    heightMin: 0.8,
    heightMax: 1.3,
    widthMin: 1.2,
    widthMax: 2.8,
    comboChance: 0.26,
  },
  landmarks: ['gulf_horizon', 'low_dune', 'coastal_bridge', 'palm_cluster', 'waterfront_lights'],
  paceFactor: 1.02,
  ambientDrag: 0.38,
  mechanicParams: {
    /** Additional drag while running on soft sand, m/s². */
    sandDrag: 2.2,
    /** Route choice: firm line is slightly longer. */
    branchCount: 1,
    shortcutMetres: 35,
    shortcutDensity: 1.2,
  },
  hasNightVariant: true,
};

const CHAMPIONSHIP: StageDefinition = {
  id: 'championship',
  order: 7,
  name: { ar: 'بطولة المملكة', en: 'Kingdom Championship' },
  region: { ar: 'المملكة العربية السعودية', en: 'Saudi Arabia' },
  tagline: {
    ar: 'كل ما تعلّمته في مسار واحد — من يعتلي المنصة؟',
    en: 'Everything you have learned, in one course — who takes the podium?',
  },
  length: 1320,
  checkpointCount: 6,
  mechanic: 'championship',
  difficulty: 5,
  atmosphere: {
    skyTop: '#101a35',
    skyHorizon: '#d8a55f',
    sunColor: '#ffdca6',
    sunIntensity: 1.1,
    sunElevation: 14,
    sunAzimuth: 250,
    ambientColor: '#7c8bab',
    ambientIntensity: 0.66,
    fogColor: '#c9a377',
    fogDensity: 0.0038,
    groundColor: '#9c8763',
    layerColors: ['#e2b57f', '#a8845f', '#6d6474', '#2f3550'],
    weather: 'dust',
    weatherIntensity: 0.4,
    night: false,
  },
  audio: { ambience: 'championship', musicSet: 'championship', crowd: 1.0, reverb: 0.35 },
  terrain: {
    surfaces: [
      { surface: 'firm', weight: 5 },
      { surface: 'sand', weight: 3 },
      { surface: 'rock', weight: 2 },
      { surface: 'grass', weight: 2 },
      { surface: 'wet', weight: 1 },
    ],
    slopeMin: -0.09,
    slopeMax: 0.1,
    segmentMin: 45,
    segmentMax: 95,
    slopeInfluence: 0.95,
  },
  obstacles: {
    kinds: [
      { kind: 'hurdle', weight: 4 },
      { kind: 'gate', weight: 3 },
      { kind: 'rockfall', weight: 2 },
      { kind: 'barrier', weight: 2 },
      { kind: 'ditch', weight: 2 },
      { kind: 'log', weight: 2 },
    ],
    spacingMin: 34,
    spacingMax: 62,
    heightMin: 0.85,
    heightMax: 1.45,
    widthMin: 1.2,
    widthMax: 2.8,
    comboChance: 0.34,
  },
  landmarks: ['grand_finish_gate', 'championship_stand', 'flag_row', 'trophy_plinth', 'skyline_blend'],
  paceFactor: 1.05,
  ambientDrag: 0.4,
  mechanicParams: {
    climbEnergyCost: 18,
    descentSpeedGain: 22,
    gateBoost: 1.4,
    gateMinSpeed: 13.5,
    sandDrag: 1.8,
    traction: 0.85,
    branchCount: 1,
    shortcutMetres: 45,
    shortcutDensity: 1.5,
    crosswindStrength: 0.7,
    crosswindPeriod: 220,
  },
  hasNightVariant: true,
};

export const STAGES: Record<StageId, StageDefinition> = {
  taif: TAIF,
  jeddah: JEDDAH,
  riyadh: RIYADH,
  alula: ALULA,
  asir: ASIR,
  eastern: EASTERN,
  championship: CHAMPIONSHIP,
};

/** Tour order, used by the campaign, tournaments and the endless mode ramp. */
export const STAGE_ORDER: StageId[] = [
  'taif',
  'jeddah',
  'riyadh',
  'alula',
  'asir',
  'eastern',
  'championship',
];

export function getStage(id: StageId): StageDefinition {
  const stage = STAGES[id];
  if (!stage) throw new Error(`Unknown stage: ${id}`);
  return stage;
}

export function isStageId(value: unknown): value is StageId {
  return typeof value === 'string' && value in STAGES;
}

/** Next stage in the tour, wrapping back to the first after the championship. */
export function nextStage(id: StageId): StageId {
  const i = STAGE_ORDER.indexOf(id);
  return STAGE_ORDER[(i + 1) % STAGE_ORDER.length];
}
