/**
 * Audio engine.
 *
 * Everything is synthesised with the Web Audio API rather than streamed from
 * sample files. That is a deliberate deployment choice: an exhibition machine
 * may be running from a local build with no network, and a museum install may
 * be redeployed by someone who cannot re-upload a media bundle. Synthesised
 * audio has no assets to lose, decodes instantly, and never blocks the first
 * race of the day on a download.
 *
 * Four independent buses — music, effects, ambience, announcer — each with
 * its own gain, because a venue often wants the ambience up and the music
 * down, or the announcer off entirely.
 */

import type { StageDefinition } from '@riders/shared';

export type Bus = 'music' | 'sfx' | 'ambience' | 'announcer';

export interface AudioVolumes {
  music: number;
  sfx: number;
  ambience: number;
  announcer: number;
}

export class AudioEngine {
  private ctx: AudioContext | null = null;
  private readonly buses = new Map<Bus, GainNode>();
  private master: GainNode | null = null;

  /** Long-lived ambience sources, replaced when the stage changes. */
  private ambienceNodes: AudioNode[] = [];
  private musicNodes: AudioNode[] = [];
  private musicGain: GainNode | null = null;
  private crowdGain: GainNode | null = null;

  private noiseBuffer: AudioBuffer | null = null;
  private started = false;
  private stage: StageDefinition | null = null;

  /** Hoof beats are scheduled from distance, so they land with the gait. */
  private lastHoofDistance = 0;

  constructor(private volumes: AudioVolumes) {}

  /**
   * Browsers require a user gesture before audio may start. Call this from a
   * click or key handler; calling it twice is harmless.
   */
  async unlock(): Promise<void> {
    if (this.started) return;
    const Ctor =
      window.AudioContext ?? (window as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return;

    this.ctx = new Ctor();
    if (this.ctx.state === 'suspended') await this.ctx.resume();

    this.master = this.ctx.createGain();
    this.master.gain.value = 0.9;
    this.master.connect(this.ctx.destination);

    for (const bus of ['music', 'sfx', 'ambience', 'announcer'] as Bus[]) {
      const gain = this.ctx.createGain();
      gain.gain.value = this.volumes[bus];
      gain.connect(this.master);
      this.buses.set(bus, gain);
    }

    this.noiseBuffer = this.makeNoiseBuffer(2);
    this.started = true;
    if (this.stage) this.loadStage(this.stage);
  }

  isRunning(): boolean {
    return this.started && this.ctx?.state === 'running';
  }

  setVolume(bus: Bus, value: number): void {
    this.volumes[bus] = value;
    const gain = this.buses.get(bus);
    if (gain && this.ctx) {
      gain.gain.setTargetAtTime(value, this.ctx.currentTime, 0.05);
    }
  }

  getVolumes(): AudioVolumes {
    return { ...this.volumes };
  }

  private makeNoiseBuffer(seconds: number): AudioBuffer {
    const ctx = this.ctx as AudioContext;
    const length = Math.floor(ctx.sampleRate * seconds);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) data[i] = Math.random() * 2 - 1;
    return buffer;
  }

  // ── Stage beds ─────────────────────────────────────────────────────────────

  /** Build the ambience and music beds for a stage. */
  loadStage(stage: StageDefinition): void {
    this.stage = stage;
    if (!this.started || !this.ctx) return;

    this.stopNodes(this.ambienceNodes);
    this.stopNodes(this.musicNodes);
    this.ambienceNodes = [];
    this.musicNodes = [];

    const ctx = this.ctx;
    const ambienceBus = this.buses.get('ambience');
    const musicBus = this.buses.get('music');
    if (!ambienceBus || !musicBus) return;

    // ── Wind / room tone: filtered noise, tuned per stage weather ──────────
    const wind = ctx.createBufferSource();
    wind.buffer = this.noiseBuffer;
    wind.loop = true;

    const windFilter = ctx.createBiquadFilter();
    windFilter.type = 'bandpass';
    windFilter.frequency.value = stage.atmosphere.weather === 'light_rain' ? 900 : 420;
    windFilter.Q.value = 0.6;

    const windGain = ctx.createGain();
    windGain.gain.value = 0.055 + stage.atmosphere.weatherIntensity * 0.05;

    wind.connect(windFilter).connect(windGain).connect(ambienceBus);
    wind.start();
    this.ambienceNodes.push(wind, windFilter, windGain);

    // ── Crowd: a second noise layer, wide and low, level set by the stage ──
    const crowd = ctx.createBufferSource();
    crowd.buffer = this.noiseBuffer;
    crowd.loop = true;

    const crowdFilter = ctx.createBiquadFilter();
    crowdFilter.type = 'lowpass';
    crowdFilter.frequency.value = 700;

    this.crowdGain = ctx.createGain();
    this.crowdGain.gain.value = stage.audio.crowd * 0.05;

    crowd.connect(crowdFilter).connect(this.crowdGain).connect(ambienceBus);
    crowd.start();
    this.ambienceNodes.push(crowd, crowdFilter, this.crowdGain);

    // ── Music bed: a drone in a mode that suits the stage ──────────────────
    this.musicGain = ctx.createGain();
    this.musicGain.gain.value = 0;
    this.musicGain.connect(musicBus);

    // A maqam-flavoured set of intervals rather than an equal-tempered triad;
    // it sits better under an Arabian-horse race than a major chord would.
    const root = stage.atmosphere.night ? 110 : 146.83;
    const intervals = [1, 1.125, 1.335, 1.5];
    for (const interval of intervals) {
      const osc = ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.value = root * interval;

      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 620;
      filter.Q.value = 1.2;

      const gain = ctx.createGain();
      gain.gain.value = 0.05;

      osc.connect(filter).connect(gain).connect(this.musicGain);
      osc.start();
      this.musicNodes.push(osc, filter, gain);
    }
    this.musicNodes.push(this.musicGain);
  }

  private stopNodes(nodes: AudioNode[]): void {
    for (const node of nodes) {
      try {
        if ('stop' in node && typeof (node as OscillatorNode).stop === 'function') {
          (node as OscillatorNode).stop();
        }
        node.disconnect();
      } catch {
        /* already stopped */
      }
    }
  }

  // ── Dynamic music ──────────────────────────────────────────────────────────

  /**
   * Music responds to the race rather than just playing under it: it lifts at
   * the start, swells in the final section, and rises with the leader's
   * combo. `intensity` is 0..1.
   */
  setMusicIntensity(intensity: number): void {
    if (!this.ctx || !this.musicGain) return;
    const target = 0.12 + Math.max(0, Math.min(1, intensity)) * 0.55;
    this.musicGain.gain.setTargetAtTime(target, this.ctx.currentTime, 0.6);
  }

  /** Crowd reaction — an overtake, a perfect jump, the finish. */
  crowdSwell(strength = 1): void {
    if (!this.ctx || !this.crowdGain || !this.stage) return;
    const base = this.stage.audio.crowd * 0.05;
    const now = this.ctx.currentTime;
    this.crowdGain.gain.cancelScheduledValues(now);
    this.crowdGain.gain.setValueAtTime(this.crowdGain.gain.value, now);
    this.crowdGain.gain.linearRampToValueAtTime(base + 0.14 * strength, now + 0.18);
    this.crowdGain.gain.exponentialRampToValueAtTime(Math.max(base, 0.001), now + 1.6);
  }

  // ── One-shot effects ───────────────────────────────────────────────────────

  /**
   * Hoof beats, scheduled from distance travelled so they stay locked to the
   * gait as the horse speeds up and slows down. `surface` changes the timbre:
   * sand is a dull thud, rock is a sharp crack.
   */
  updateHooves(distance: number, speed: number, surface: string, airborne: boolean): void {
    if (!this.started || airborne || speed < 0.5) {
      this.lastHoofDistance = distance;
      return;
    }
    // One beat roughly every 1.3 m of travel reads as a believable footfall
    // rate across the whole gait range.
    const stride = 1.3;
    while (distance - this.lastHoofDistance >= stride) {
      this.lastHoofDistance += stride;
      this.hoof(surface, Math.min(speed / 16, 1));
    }
  }

  private hoof(surface: string, intensity: number): void {
    const ctx = this.ctx;
    const bus = this.buses.get('sfx');
    if (!ctx || !bus || !this.noiseBuffer) return;

    const source = ctx.createBufferSource();
    source.buffer = this.noiseBuffer;
    source.playbackRate.value = 1.6;

    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();

    switch (surface) {
      case 'sand':
        filter.type = 'lowpass';
        filter.frequency.value = 420;
        break;
      case 'rock':
        filter.type = 'bandpass';
        filter.frequency.value = 2100;
        filter.Q.value = 2.2;
        break;
      case 'wet':
        filter.type = 'bandpass';
        filter.frequency.value = 1400;
        filter.Q.value = 1.4;
        break;
      case 'bridge':
        filter.type = 'bandpass';
        filter.frequency.value = 320;
        filter.Q.value = 3.5;
        break;
      case 'grass':
        filter.type = 'lowpass';
        filter.frequency.value = 700;
        break;
      default:
        filter.type = 'bandpass';
        filter.frequency.value = 1100;
        filter.Q.value = 1.1;
    }

    const now = ctx.currentTime;
    gain.gain.setValueAtTime(0.14 * intensity, now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.09);

    source.connect(filter).connect(gain).connect(bus);
    source.start(now);
    source.stop(now + 0.12);
  }

  /** A pitched tone, the building block for most cues. */
  private tone(
    bus: Bus,
    frequency: number,
    duration: number,
    options: { type?: OscillatorType; gain?: number; sweepTo?: number; delay?: number } = {},
  ): void {
    const ctx = this.ctx;
    const target = this.buses.get(bus);
    if (!ctx || !target) return;

    const osc = ctx.createOscillator();
    osc.type = options.type ?? 'sine';

    const gain = ctx.createGain();
    const start = ctx.currentTime + (options.delay ?? 0);
    const peak = options.gain ?? 0.18;

    osc.frequency.setValueAtTime(frequency, start);
    if (options.sweepTo) osc.frequency.exponentialRampToValueAtTime(options.sweepTo, start + duration);

    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(peak, start + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);

    osc.connect(gain).connect(target);
    osc.start(start);
    osc.stop(start + duration + 0.05);
  }

  private noiseBurst(bus: Bus, duration: number, frequency: number, gainValue: number): void {
    const ctx = this.ctx;
    const target = this.buses.get(bus);
    if (!ctx || !target || !this.noiseBuffer) return;

    const source = ctx.createBufferSource();
    source.buffer = this.noiseBuffer;

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(frequency, ctx.currentTime);
    filter.frequency.exponentialRampToValueAtTime(180, ctx.currentTime + duration);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(gainValue, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + duration);

    source.connect(filter).connect(gain).connect(target);
    source.start();
    source.stop(ctx.currentTime + duration + 0.05);
  }

  jump(): void {
    this.tone('sfx', 320, 0.22, { type: 'triangle', sweepTo: 620, gain: 0.16 });
    this.breath();
  }

  /** The horse's breath — a small detail that makes the gallop feel alive. */
  private breath(): void {
    this.noiseBurst('sfx', 0.3, 900, 0.06);
  }

  landing(heavy: boolean): void {
    this.noiseBurst('sfx', heavy ? 0.32 : 0.16, heavy ? 700 : 1200, heavy ? 0.24 : 0.13);
    if (heavy) this.tone('sfx', 90, 0.24, { type: 'sine', gain: 0.2 });
  }

  collision(severe: boolean): void {
    this.noiseBurst('sfx', severe ? 0.5 : 0.28, 500, severe ? 0.34 : 0.2);
    this.tone('sfx', severe ? 62 : 110, 0.3, { type: 'square', gain: 0.14, sweepTo: 45 });
  }

  /** The perfect-jump cue: a bright rising chime the crowd learns to expect. */
  perfectJump(): void {
    this.tone('sfx', 880, 0.16, { type: 'sine', gain: 0.16 });
    this.tone('sfx', 1320, 0.2, { type: 'sine', gain: 0.13, delay: 0.06 });
    this.tone('sfx', 1760, 0.28, { type: 'sine', gain: 0.11, delay: 0.12 });
    this.crowdSwell(0.6);
  }

  boost(): void {
    this.tone('sfx', 180, 0.5, { type: 'sawtooth', sweepTo: 520, gain: 0.13 });
    this.noiseBurst('sfx', 0.4, 2200, 0.09);
  }

  checkpoint(): void {
    this.tone('sfx', 660, 0.12, { type: 'square', gain: 0.1 });
    this.tone('sfx', 990, 0.14, { type: 'square', gain: 0.08, delay: 0.07 });
  }

  gate(): void {
    this.tone('sfx', 1200, 0.1, { type: 'sine', gain: 0.09 });
  }

  /** Countdown beeps: three low, one high, the universal starting grammar. */
  countdown(step: number): void {
    if (step > 0) this.tone('announcer', 440, 0.16, { type: 'square', gain: 0.2 });
    else this.tone('announcer', 880, 0.42, { type: 'square', gain: 0.26 });
  }

  finish(): void {
    this.tone('announcer', 523.25, 0.3, { type: 'triangle', gain: 0.2 });
    this.tone('announcer', 659.25, 0.3, { type: 'triangle', gain: 0.18, delay: 0.12 });
    this.tone('announcer', 783.99, 0.5, { type: 'triangle', gain: 0.2, delay: 0.24 });
    this.crowdSwell(1);
  }

  victory(): void {
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((frequency, i) => {
      this.tone('announcer', frequency, 0.5, {
        type: 'triangle',
        gain: 0.2,
        delay: i * 0.16,
      });
    });
    this.crowdSwell(1);
  }

  uiClick(): void {
    this.tone('sfx', 520, 0.06, { type: 'square', gain: 0.07 });
  }

  /** Overtake sting — the moment a spectator most wants pointed out. */
  overtake(): void {
    this.tone('sfx', 400, 0.18, { type: 'triangle', sweepTo: 800, gain: 0.12 });
    this.crowdSwell(0.45);
  }

  dispose(): void {
    this.stopNodes(this.ambienceNodes);
    this.stopNodes(this.musicNodes);
    this.ambienceNodes = [];
    this.musicNodes = [];
    void this.ctx?.close();
    this.ctx = null;
    this.started = false;
  }
}
