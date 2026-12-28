/** The effects that come after the pitch change. Each works in place on one hop and sleeps while it is off. */

const TINY = 1e-18;

/** A 0-1 control that moves in short straight lines, so turning it never clicks. */
class Amount {
  from: number;
  to: number;
  private target: number;
  private readonly rate: number;
  constructor(start: number, rate: number) {
    this.rate = rate;
    this.from = this.to = this.target = start;
  }
  set(value: number): void {
    this.target = value;
  }
  /** Moves on by one hop; false once it rests at zero. */
  step(): boolean {
    this.from = this.to;
    const gap = this.target - this.to;
    this.to = Math.abs(gap) < 1e-3 ? this.target : this.to + gap * this.rate;
    return this.from !== 0 || this.to !== 0;
  }
}

abstract class Effect {
  protected readonly amount: Amount;
  protected readonly rate: number;
  /** Rises from 0 to 1 after waking, so an effect that starts mid-word does not begin with a click. */
  protected intake: number;
  protected intakeStep = 0;
  private awake: boolean;
  constructor(rate: number, hop: number, start: number) {
    this.rate = rate;
    this.awake = start !== 0;
    this.intake = this.awake ? 1 : 0;
    this.amount = new Amount(start, 1 - Math.exp(-hop / (0.02 * rate)));
  }
  set(value: number): void {
    this.amount.set(value);
  }
  process(x: Float32Array): void {
    if (this.amount.step()) {
      if (!this.awake) this.intake = 0;
      this.awake = true;
      const end = Math.min(1, this.intake + 0.2);
      this.intakeStep = (end - this.intake) / x.length;
      this.run(x, this.amount.from, (this.amount.to - this.amount.from) / x.length);
      this.intake = end;
    } else if (this.awake) {
      this.awake = false;
      this.clear();
    }
  }
  /** `a` is the amount at the start of the hop and `da` how much it moves per sample. */
  protected abstract run(x: Float32Array, a: number, da: number): void;
  protected abstract clear(): void;
}

export class Warble extends Effect {
  private phase = 0;
  protected run(x: Float32Array, a: number, da: number): void {
    const turn = (2 * Math.PI * 55) / this.rate;
    for (let i = 0; i < x.length; i++, a += da) {
      this.phase += turn;
      // Scaled so that no mix of the plain and the modulated voice sounds quieter.
      x[i]! *= (1 - a + a * 1.41 * Math.sin(this.phase)) / Math.sqrt((1 - a) * (1 - a) + a * a);
    }
    this.phase %= 2 * Math.PI;
  }
  protected clear(): void {
    this.phase = 0;
  }
}

export class Distortion extends Effect {
  private power = 0;
  private last = 0;
  private lp1 = 0;
  private lp2 = 0;
  private dc = 0;
  protected run(x: Float32Array, a: number, da: number): void {
    const follow = 1 - Math.exp(-1 / (0.03 * this.rate));
    const tone = 1 - Math.exp((-2 * Math.PI * Math.min(5000, this.rate * 0.4)) / this.rate);
    const settle = 1 - Math.exp((-2 * Math.PI * 25) / this.rate);
    let { power, last, lp1, lp2, dc } = this;
    for (let i = 0; i < x.length; i++, a += da) {
      const v = x[i]!;
      power += (v * v - power) * follow;
      // Driving relative to the current loudness gives quiet and loud speech the same grit.
      const level = Math.sqrt(power) + 1e-3;
      const drive = (0.5 + 5 * a) / level;
      // Clipping at twice the rate keeps most of the aliasing out.
      const lean = 0.25 * level;
      const y =
        0.5 * (Math.tanh(drive * (v + lean)) + Math.tanh(drive * (0.5 * (v + last) + lean))) - Math.tanh(drive * lean);
      last = v;
      lp1 += (y - lp1) * tone;
      lp2 += (lp1 - lp2) * tone;
      // The clipping is lopsided on purpose, which leaves an offset to take out again.
      const rough = lp2 * level;
      dc += (rough - dc) * settle;
      const wet = Math.min(1, a * 4) * (this.intake + this.intakeStep * i);
      x[i] = v * (1 - wet) + (rough - dc) * 1.4 * wet;
    }
    this.power = power < 1e-20 ? 0 : power;
    this.last = last;
    this.dc = Math.abs(dc) < TINY ? 0 : dc;
    this.lp1 = Math.abs(lp1) < TINY ? 0 : lp1;
    this.lp2 = Math.abs(lp2) < TINY ? 0 : lp2;
  }
  protected clear(): void {
    this.power = this.last = this.lp1 = this.lp2 = this.dc = 0;
  }
}

/** Reads a power-of-two ring between samples with a four-point curve. */
function between(ring: Float32Array, position: number): number {
  const mask = ring.length - 1;
  const i = Math.floor(position);
  const f = position - i;
  const a = ring[(i - 1) & mask]!;
  const b = ring[i & mask]!;
  const c = ring[(i + 1) & mask]!;
  const d = ring[(i + 2) & mask]!;
  return b + 0.5 * f * (c - a + f * (2 * a - 5 * b + 4 * c - d + f * (3 * (b - c) + d - a)));
}

function ringOf(samples: number): Float32Array {
  return new Float32Array(2 ** Math.ceil(Math.log2(samples + 4)));
}

/** Delay, swing (both seconds) and speed (Hz) of each extra voice. */
const VOICES = [
  [0.013, 0.0032, 0.61],
  [0.021, 0.0041, 0.43],
  [0.029, 0.0036, 0.79],
  [0.038, 0.0047, 0.33],
] as const;

export class Chorus extends Effect {
  private readonly ring = ringOf(this.rate * 0.05);
  private time = 0;
  protected run(x: Float32Array, a: number, da: number): void {
    const { ring, rate } = this;
    const mask = ring.length - 1;
    const begin = this.time;
    const size = x.length;
    for (let i = 0; i < size; i++) {
      ring[(begin + i) & mask] = x[i]! * (this.intake + this.intakeStep * i);
      const wet = 0.75 * (a + da * i);
      x[i]! /= Math.sqrt(1 + 4 * wet * wet);
    }
    for (let v = 0; v < VOICES.length; v++) {
      const [delay, swing, speed] = VOICES[v]!;
      const turn = (2 * Math.PI * speed) / rate;
      const first = rate * (delay + swing * Math.sin(turn * begin + v * 1.7));
      const last = rate * (delay + swing * Math.sin(turn * (begin + size) + v * 1.7));
      const pace = 1 - (last - first) / size;
      for (let i = 0; i < size; i++) {
        const wet = 0.75 * (a + da * i);
        x[i]! += (between(ring, begin - first + pace * i) * wet) / Math.sqrt(1 + 4 * wet * wet);
      }
    }
    this.time += size;
  }
  protected clear(): void {
    this.ring.fill(0);
    this.time = 0;
  }
}

export class Phone extends Effect {
  private readonly state = new Float64Array(8);
  protected run(x: Float32Array, a: number, da: number): void {
    const { rate, state } = this;
    const end = a + da * x.length;
    const top = rate * 0.45;
    let low = slide(30, 380, a, rate);
    let high = slide(top, Math.min(3100, top), a, rate);
    const lowStep = (slide(30, 380, end, rate) - low) / x.length;
    const highStep = (slide(top, Math.min(3100, top), end, rate) - high) / x.length;
    for (let i = 0; i < x.length; i++, a += da, low += lowStep, high += highStep) {
      const dry = x[i]!;
      const fade = this.intake + this.intakeStep * i;
      let v = dry * fade;
      v = svf(state, 0, v, low, 1.31, true);
      v = svf(state, 2, v, low, 0.54, true);
      v = svf(state, 4, v, high, 1.31, false);
      v = svf(state, 6, v, high, 0.54, false);
      // A little squash, like a cheap handset, and enough gain to replace what the filters took.
      const g = 1 + 0.6 * a;
      const squashed = (1 - 0.5 * a) * v * g + 0.5 * a * Math.tanh(2 * v * g) * 0.6;
      const wet = Math.min(1, a * 10) * fade;
      x[i] = dry * (1 - wet) + squashed * wet;
    }
    for (let i = 0; i < 8; i++) if (Math.abs(state[i]!) < TINY) state[i] = 0;
  }
  protected clear(): void {
    this.state.fill(0);
  }
}

/** The filter setting for a frequency part-way between two others. */
function slide(from: number, to: number, amount: number, rate: number): number {
  return Math.tan((Math.PI * from * (to / from) ** amount) / rate);
}

/** Second-order filter that stays stable while its frequency moves. `g` is tan(pi f / rate). */
function svf(s: Float64Array, at: number, x: number, g: number, r: number, highPass: boolean): number {
  const k = r * 1.4142;
  const a1 = 1 / (1 + g * (g + k));
  const v3 = x - s[at + 1]!;
  const v1 = a1 * (s[at]! + g * v3);
  const v2 = s[at + 1]! + g * v1;
  s[at] = 2 * v1 - s[at]!;
  s[at + 1] = 2 * v2 - s[at + 1]!;
  return highPass ? x - k * v1 - v2 : v2;
}

export const ECHO_SECONDS = 0.28;
export const echoFeedback = (amount: number): number => 0.2 + 0.4 * amount;

export class Echo extends Effect {
  private readonly delay = Math.round(this.rate * ECHO_SECONDS);
  private readonly ring = new Float32Array(this.delay);
  private at = 0;
  private damp = 0;
  protected run(x: Float32Array, a: number, da: number): void {
    const { ring } = this;
    const tone = 1 - Math.exp((-2 * Math.PI * Math.min(4500, this.rate * 0.4)) / this.rate);
    for (let i = 0; i < x.length; i++, a += da) {
      const late = ring[this.at]!;
      this.damp += (late - this.damp) * tone + TINY;
      ring[this.at] = x[i]! * (this.intake + this.intakeStep * i) + this.damp * echoFeedback(a);
      if (++this.at === ring.length) this.at = 0;
      x[i]! += late * 0.65 * a;
    }
  }
  protected clear(): void {
    this.ring.fill(0);
    this.at = 0;
    this.damp = 0;
  }
}

export const reverbSeconds = (amount: number): number => 1.1 + 1.7 * amount;

const LINES = [0.0371, 0.0437, 0.0499, 0.0563, 0.0631, 0.0719, 0.0811, 0.0929];
const DIFFUSERS = [0.0047, 0.0077, 0.0113, 0.0161];

/** Eight delay lines feeding one another, behind a few all-pass filters that smear the first reflections. */
export class Reverb extends Effect {
  private readonly lines = LINES.map((s) => new Float32Array(Math.round(s * this.rate)));
  private readonly spots = new Int32Array(8);
  private readonly damp = new Float64Array(8);
  private readonly smear = DIFFUSERS.map((s) => new Float32Array(Math.round(s * this.rate)));
  private readonly smearSpots = new Int32Array(DIFFUSERS.length);
  private readonly feed: Float32Array;
  private readonly sum: Float32Array;
  private readonly wet: Float32Array;
  private readonly late: Float32Array[];
  private low = 0;
  private level = 0;

  constructor(rate: number, hop: number, start: number) {
    super(rate, hop, start);
    this.feed = new Float32Array(hop);
    this.sum = new Float32Array(hop);
    this.wet = new Float32Array(hop);
    this.late = LINES.map(() => new Float32Array(hop));
  }

  // Every line is longer than a hop, so each can be read for the whole hop before anything is written back.
  protected run(x: Float32Array, a: number, da: number): void {
    const { feed, sum, wet, rate } = this;
    const size = x.length;
    const cut = 1 - Math.exp((-2 * Math.PI * 180) / rate);
    let low = this.low;
    for (let i = 0; i < size; i++) {
      const v = x[i]! * (this.intake + this.intakeStep * i);
      low += (v - low) * cut;
      feed[i] = v - low + TINY;
    }
    this.low = low;
    for (let k = 0; k < this.smear.length; k++) {
      const ring = this.smear[k]!;
      let p = this.smearSpots[k]!;
      for (let i = 0; i < size; i++) {
        const old = ring[p]!;
        const into = feed[i]! + 0.62 * old;
        feed[i] = old - 0.62 * into;
        ring[p] = into;
        if (++p === ring.length) p = 0;
      }
      this.smearSpots[k] = p;
    }

    const tone = 1 - Math.exp((-2 * Math.PI * Math.min(5500, rate * 0.4)) / rate);
    const seconds = reverbSeconds(a);
    let power = 0;
    sum.fill(0);
    wet.fill(0);
    for (let l = 0; l < 8; l++) {
      const line = this.lines[l]!;
      const late = this.late[l]!;
      const gain = 10 ** ((-3 * line.length) / (rate * seconds));
      const side = l & 1 ? -1 : 1;
      power += 1 - gain * gain;
      let p = this.spots[l]!;
      let damp = this.damp[l]!;
      for (let i = 0; i < size; i++) {
        const s = line[p]!;
        if (++p === line.length) p = 0;
        damp += (s - damp) * tone;
        const v = damp * gain;
        late[i] = v;
        sum[i]! += v;
        wet[i]! += side * s;
      }
      this.damp[l] = damp;
    }
    for (let l = 0; l < 8; l++) {
      const line = this.lines[l]!;
      const late = this.late[l]!;
      const into = l & 2 ? -0.354 : 0.354;
      let p = this.spots[l]!;
      for (let i = 0; i < size; i++) {
        line[p] = into * feed[i]! + late[i]! - 0.25 * sum[i]!;
        if (++p === line.length) p = 0;
      }
      this.spots[l] = p;
    }
    // A longer room builds up more energy, so its level is lowered to match.
    const target = Math.sqrt(power / 8) * 1.1;
    const slope = this.level === 0 ? 0 : (target - this.level) / size;
    let level = target - slope * size;
    for (let i = 0; i < size; i++, a += da, level += slope) x[i] = x[i]! * (1 - 0.45 * a) + wet[i]! * level * a;
    this.level = target;
  }
  protected clear(): void {
    for (const r of this.lines) r.fill(0);
    for (const r of this.smear) r.fill(0);
    this.damp.fill(0);
    this.low = 0;
    this.level = 0;
  }
}

export class Volume {
  private readonly amount: Amount;
  constructor(rate: number, hop: number, start: number) {
    this.amount = new Amount(start, 1 - Math.exp(-hop / (0.02 * rate)));
  }
  set(value: number): void {
    this.amount.set(value);
  }
  process(x: Float32Array): void {
    this.amount.step();
    const { from, to } = this.amount;
    if (from === 1 && to === 1) return;
    const slope = (to - from) / x.length;
    for (let i = 0; i < x.length; i++) x[i]! *= from + slope * (i + 1);
  }
}

const CEILING = 0.97;

/** Turns loud peaks down just before they arrive; leaves everything under the ceiling alone. */
export class Limiter {
  readonly latency: number;
  private readonly size: number;
  private readonly delay: Float32Array;
  private readonly gains: Float64Array;
  private readonly lows: Float64Array;
  private readonly queue: Int32Array;
  private readonly recover: number;
  private head = 0;
  private tail = 0;
  private time = 0;
  private eased = 1;
  private sum: number;

  constructor(rate: number) {
    this.size = Math.max(2, Math.round(rate * 0.0015));
    this.latency = this.size - 1;
    this.delay = new Float32Array(this.size);
    this.gains = new Float64Array(this.size).fill(1);
    this.lows = new Float64Array(this.size).fill(1);
    this.queue = new Int32Array(this.size + 1);
    this.recover = 1 - Math.exp(-1 / (0.06 * rate));
    this.sum = this.size;
  }

  process(x: Float32Array): void {
    const { size, delay, gains, lows, queue } = this;
    const room = queue.length;
    for (let i = 0; i < x.length; i++) {
      const n = this.time++;
      const at = n % size;
      const v = x[i]!;
      const peak = Math.abs(v);
      const need = peak > CEILING ? CEILING / peak : 1;
      this.eased = need < this.eased ? need : 1 - this.eased < 1e-7 ? 1 : this.eased + (1 - this.eased) * this.recover;
      if (this.eased > need) this.eased = need;
      const g = this.eased;
      gains[at] = g;
      // The queue holds rising gains, so its head is always the lowest in the window.
      if (this.head !== this.tail && queue[this.head]! <= n - size) this.head = (this.head + 1) % room;
      while (this.head !== this.tail && gains[queue[(this.tail + room - 1) % room]! % size]! >= g) {
        this.tail = (this.tail + room - 1) % room;
      }
      queue[this.tail] = n;
      this.tail = (this.tail + 1) % room;
      const low = gains[queue[this.head]! % size]!;
      this.sum += low - lows[at]!;
      lows[at] = low;
      delay[at] = v;
      const out = delay[(at + 1) % size]! * (this.sum / size);
      x[i] = out > 1 ? 1 : out < -1 ? -1 : out;
    }
    if (this.time > 1e9) {
      this.time -= size * Math.floor(5e8 / size);
      const shift = size * Math.floor(5e8 / size);
      for (let k = this.head; k !== this.tail; k = (k + 1) % room) queue[k]! -= shift;
    }
  }
}
