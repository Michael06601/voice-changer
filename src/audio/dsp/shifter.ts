/**
 * Changes pitch and throat size separately by cutting the voice into single vibrations.
 *
 * Each grain spans two periods around a pitch mark. How often grains are laid down sets the new pitch; how
 * fast each one is read sets the throat size. Consonants are laid down where they were found, so they stay
 * crisp. Breath is made from the same grains scattered at random, which keeps the vowel but loses the note.
 */
import { PitchTracker } from './pitch.ts';
import { kernelOffset, kernels, PHASES, TAPS } from './resample.ts';

const LONGEST_HALF_GRAIN = 0.016;
const MARK_REACH = 0.006;
const HISS_SPACING = 0.005;
/** Consonants follow the throat size only part of the way, or "s" turns into "sh". */
const HISS_FORMANT = 0.4;
const ROBOT_HZ = 110;
const BREATH_GRAINS_PER_SECOND = 4000;
/** Makes up for the low end that whispering lacks. */
const BREATH_GAIN = 1.4;
/** How abruptly grains move from one vibration to the next; 1 is a plain crossfade, which dulls the highs. */
const BLEND = 2;
const WARM_UP_HOPS = 8;
const FADE_HOPS = 5;

export interface VoiceShape {
  pitch: number;
  formant: number;
  robot: number;
  whisper: number;
}

export class VoiceShifter {
  readonly hop: number;
  readonly latency: number;

  private readonly tracker: PitchTracker;
  private readonly rate: number;
  private readonly halfMax: number;
  private readonly kernel = kernels();
  private readonly history: Float32Array;
  private readonly voice: Float32Array;
  private readonly breath: Float32Array;
  private readonly grain: Float32Array;
  private readonly other: Float32Array;
  /** From the newest input sample back to the end of the sound being finished. */
  private readonly lag: number;

  private end = 0;
  private next = 0;
  private spacing: number;
  private seed = 0x2f6e2b1;

  private readonly now: VoiceShape;
  private readonly target: VoiceShape;
  private active: boolean;
  private warm = 0;
  private mix: number;

  private readonly breathCut: number;
  private readonly smooth: number;
  private bx = 0;
  private by = 0;

  constructor(sampleRate: number, shape: VoiceShape) {
    this.rate = sampleRate;
    this.tracker = new PitchTracker(sampleRate);
    this.hop = this.tracker.hop;
    this.halfMax = Math.round(sampleRate * LONGEST_HALF_GRAIN);
    this.lag = this.tracker.delay + Math.round(sampleRate * MARK_REACH) + this.halfMax;
    this.latency = this.lag + this.hop - 1;
    this.history = new Float32Array(this.lag + this.hop + 2 * this.halfMax + 2 * this.tracker.longest + 2 * TAPS);
    this.voice = new Float32Array(this.hop + 2 * this.halfMax + 2 * this.tracker.longest + 16);
    this.breath = new Float32Array(this.voice.length);
    this.grain = new Float32Array(2 * this.halfMax + 4);
    this.other = new Float32Array(this.grain.length);
    this.spacing = HISS_SPACING * sampleRate;
    this.breathCut = Math.exp((-2 * Math.PI * 450) / sampleRate);
    this.smooth = 1 - Math.exp(-this.hop / (0.018 * sampleRate));

    this.now = { ...shape };
    this.target = { ...shape };
    this.active = this.wanted();
    this.mix = this.active ? 1 : 0;
    this.tracker.reset(0);
    this.next = -this.lag + this.halfMax;
  }

  set(shape: VoiceShape): void {
    this.target.pitch = shape.pitch;
    this.target.formant = shape.formant;
    this.target.robot = shape.robot;
    this.target.whisper = shape.whisper;
  }

  /** Takes exactly one hop and returns the hop that is `latency` samples older. */
  process(input: Float32Array, output: Float32Array): void {
    const { history, hop } = this;
    history.copyWithin(0, hop);
    history.set(input, history.length - hop);
    this.end += hop;
    const dry = history.length - this.lag - hop;

    const wanted = this.wanted();
    if (!wanted && !this.active) {
      for (let i = 0; i < hop; i++) output[i] = history[dry + i]!;
      return;
    }
    if (!this.active) this.wake();

    this.glide();
    this.tracker.push(history, this.end);
    const horizon = this.end - this.lag + this.halfMax;
    while (this.next < horizon) this.lay();

    const { voice, breath, breathCut } = this;
    const from = this.mix;
    if (this.warm > 0) this.warm--;
    else this.mix = Math.max(0, Math.min(1, this.mix + (wanted ? 1 : -1) / FADE_HOPS));
    const slope = (this.mix - from) / hop;
    let { bx, by } = this;
    for (let i = 0; i < hop; i++) {
      // Whispering has almost no low end; this one-pole high-pass takes out the chesty part.
      const b = breath[i]!;
      by = breathCut * (by + b - bx);
      bx = b;
      const m = from + slope * (i + 1);
      output[i] = (voice[i]! + BREATH_GAIN * by) * m + history[dry + i]! * (1 - m);
    }
    this.bx = bx;
    this.by = Math.abs(by) < 1e-20 ? 0 : by;
    voice.copyWithin(0, hop);
    voice.fill(0, voice.length - hop);
    breath.copyWithin(0, hop);
    breath.fill(0, breath.length - hop);
    if (!wanted && this.mix === 0) this.active = false;
  }

  private wanted(): boolean {
    const t = this.target;
    return t.pitch !== 0 || t.formant !== 0 || t.robot !== 0 || t.whisper !== 0;
  }

  private wake(): void {
    Object.assign(this.now, this.target);
    this.voice.fill(0);
    this.breath.fill(0);
    this.bx = this.by = 0;
    this.tracker.reset(this.end - this.hop);
    this.next = this.end - this.hop - this.lag + this.halfMax;
    this.spacing = HISS_SPACING * this.rate;
    this.active = true;
    this.warm = WARM_UP_HOPS;
  }

  private glide(): void {
    const { now, target, smooth } = this;
    now.pitch += (target.pitch - now.pitch) * smooth;
    now.formant += (target.formant - now.formant) * smooth;
    now.robot += (target.robot - now.robot) * smooth;
    now.whisper += (target.whisper - now.whisper) * smooth;
  }

  private random(): number {
    let s = this.seed;
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    this.seed = s;
    return (s >>> 0) / 4294967296;
  }

  /** Lays down the grain at `next` and moves on to the following one. */
  private lay(): void {
    const { now, tracker, rate, halfMax } = this;
    const at = this.next;
    const speed = 2 ** (now.formant / 12);
    const period = tracker.periodAt(at);

    if (period === 0 || !tracker.bracket(at, period * 1.2)) {
      const reading = speed ** HISS_FORMANT;
      // Uneven spacing stops the overlaps from ringing like a comb.
      const next = HISS_SPACING * rate * (Math.abs(reading - 1) < 1e-3 ? 1 : 0.7 + 0.6 * this.random());
      // Shifted hiss no longer lines up with itself, so it needs an equal-power overlap to stay even.
      this.power = 1 - 0.5 * Math.min(1, Math.abs(reading - 1) * 20);
      const start = this.cut(at, at, reading, Math.min(this.spacing, halfMax), next);
      this.power = 1;
      this.add(this.voice, start, 1);
      this.spacing = next;
      this.next = at + next;
      return;
    }

    const natural = (rate / period) * 2 ** (now.pitch / 12);
    const steady = ROBOT_HZ * 2 ** (now.pitch / 12);
    const spacing = rate / (natural ** (1 - now.robot) * steady ** now.robot);
    const half = Math.min(period / speed, halfMax);
    // Keeps the loudness the same however densely the grains are packed.
    const gain = Math.min(2.5, Math.sqrt((spacing * speed) / period));
    const { before, after } = tracker;
    let share = after > before ? (at - before) / (after - before) : 0;
    share = Math.min(1, Math.max(0, 0.5 + (share - 0.5) * BLEND));
    const start = this.blend(at, before, after, share, speed, half);
    if (now.whisper < 0.999) this.add(this.voice, start, gain * Math.cos((now.whisper * Math.PI) / 2));
    if (now.whisper > 0.001) {
      const copies = Math.ceil((spacing * BREATH_GRAINS_PER_SECOND) / rate);
      const each = (gain * Math.sin((now.whisper * Math.PI) / 2)) / Math.sqrt(copies);
      for (let c = 0; c < copies; c++) {
        const shift = Math.floor(this.random() * spacing);
        this.add(this.breath, start + shift, this.random() < 0.5 ? -each : each);
      }
    }
    this.spacing = Math.min(spacing, halfMax);
    this.next = at + spacing;
  }

  /** Cuts a grain part-way between two neighbouring vibrations, so repeating one does not leave a pattern. */
  private blend(at: number, before: number, after: number, share: number, speed: number, half: number): number {
    if (share === 0 || share === 1) return this.cut(at, share === 0 ? before : after, speed, half, half);
    const { grain, other } = this;
    this.cut(at, before, speed, half, half);
    other.set(grain);
    const start = this.cut(at, after, speed, half, half);
    for (let i = 0; i < this.length; i++) grain[i] = other[i]! + (grain[i]! - other[i]!) * share;
    return start;
  }

  private length = 0;
  private power = 1;

  /**
   * Reads a windowed grain around `source` at the given speed, for placing around `at`.
   * Returns where it starts in the overlap buffers.
   */
  private cut(at: number, source: number, speed: number, left: number, right: number): number {
    const { grain, history, kernel } = this;
    const first = Math.ceil(at - left);
    const last = Math.floor(at + right);
    const origin = history.length - this.end;
    const offset = kernelOffset(speed);
    let position = source + (first - at) * speed + origin;
    for (let n = first; n <= last; n++) {
      const whole = Math.floor(position);
      const row = offset + Math.round((position - whole) * PHASES) * TAPS;
      const from = whole - (TAPS / 2 - 1);
      let sum = 0;
      for (let t = 0; t < TAPS; t += 4) {
        sum +=
          kernel[row + t]! * history[from + t]! +
          kernel[row + t + 1]! * history[from + t + 1]! +
          kernel[row + t + 2]! * history[from + t + 2]! +
          kernel[row + t + 3]! * history[from + t + 3]!;
      }
      grain[n - first] = sum;
      position += speed;
    }
    const middle = Math.ceil(at);
    this.fade(0, middle - first, first - at, left);
    this.fade(middle - first, last + 1 - first, middle - at, right);
    this.length = last - first + 1;
    return first - (this.end - this.lag - this.hop);
  }

  /** Applies part of a raised cosine of half-width `width`; `d` is the first sample's distance from its peak. */
  private fade(from: number, to: number, d: number, width: number): void {
    const { grain, power } = this;
    const turn = Math.PI / width;
    const twice = 2 * Math.cos(turn);
    let now = 0.5 * Math.cos(turn * d);
    let before = 0.5 * Math.cos(turn * (d - 1));
    for (let i = from; i < to; i++) {
      const w = 0.5 + now;
      grain[i]! *= power === 1 ? w : Math.max(0, w) ** power;
      const next = twice * now - before;
      before = now;
      now = next;
    }
  }

  private add(to: Float32Array, start: number, gain: number): void {
    const { grain, length } = this;
    for (let i = 0; i < length; i++) to[start + i]! += grain[i]! * gain;
  }
}
