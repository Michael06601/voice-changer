/**
 * Follows the pitch of a voice and marks one point per vibration of the vocal cords.
 *
 * Works on a low-passed copy at roughly 8 kHz. Every hop scores all plausible periods with a normalised
 * cross-correlation, then a small dynamic programme picks the smoothest path through the candidates.
 */

const LOWEST_HZ = 65;
const HIGHEST_HZ = 700;
const CANDIDATES = 7;
/** Hops the path search may look ahead before it commits. */
const LOOKAHEAD = 2;
const FRAMES = 32;
const MARKS = 64;

/** Below this RMS there is nothing worth tracking. */
const SILENCE = 1e-4;
/** Longer periods score slightly less, because every multiple of the true period matches as well. */
const LONG_PERIOD_PENALTY = 0.16;
const PER_OCTAVE_PENALTY = 0.05;
const JUMP_COST = 3;
const VOICING_CHANGE_COST = 0.14;

export class PitchTracker {
  readonly hop: number;
  readonly longest: number;
  /** How far behind the newest input sample the known pitch ends. */
  readonly delay: number;

  before = 0;
  after = 0;

  private readonly step: number;
  private readonly hopLow: number;
  private readonly fir: Float64Array;
  private readonly half: number;
  private readonly window: number;
  private readonly minLag: number;
  private readonly maxLag: number;
  private readonly behind: number;
  private readonly ahead: number;

  private readonly low: Float64Array;
  private readonly energy: Float64Array;
  private readonly ncc: Float64Array;
  private readonly hopEnergy = new Float64Array(16);
  private hops = 0;
  private hpX = 0;
  private hpY = 0;

  private readonly lags = new Float64Array((LOOKAHEAD + 1) * (CANDIDATES + 1));
  private readonly from = new Int32Array((LOOKAHEAD + 1) * (CANDIDATES + 1));
  private readonly counts = new Int32Array(LOOKAHEAD + 1);
  private cost = new Float64Array(CANDIDATES + 1);
  private nextCost = new Float64Array(CANDIDATES + 1);

  private readonly periods = new Float64Array(FRAMES);
  private readonly marks = new Float64Array(MARKS);
  private markCount = 0;
  private chained = false;
  private cursor = 0;

  constructor(sampleRate: number) {
    const step = Math.max(1, Math.floor(sampleRate / 8000));
    const rate = sampleRate / step;
    this.step = step;
    this.hopLow = Math.round(rate * 0.005);
    this.hop = this.hopLow * step;
    this.minLag = Math.max(3, Math.floor(rate / HIGHEST_HZ));
    this.maxLag = Math.ceil(rate / LOWEST_HZ);
    this.longest = this.maxLag * step;
    this.window = Math.round(rate * 0.017);

    this.half = Math.ceil(sampleRate * 0.0008);
    this.fir = new Float64Array(2 * this.half + 1);
    let sum = 0;
    for (let i = -this.half; i <= this.half; i++) {
      const x = (2 * 1200 * i) / sampleRate;
      const sinc = i === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
      const v = sinc * (0.54 + 0.46 * Math.cos((Math.PI * i) / (this.half + 1)));
      this.fir[i + this.half] = v;
      sum += v;
    }
    for (let i = 0; i < this.fir.length; i++) this.fir[i]! /= sum;

    this.behind = Math.ceil((this.half + 1) / step);
    this.ahead = Math.ceil((this.maxLag + 1 + this.window) / 2) + 1;
    this.delay = (this.behind + this.ahead + LOOKAHEAD * this.hopLow) * step;

    this.low = new Float64Array(Math.ceil(rate * 0.09) + this.hopLow);
    this.energy = new Float64Array(this.maxLag + this.window + 8);
    this.ncc = new Float64Array(this.maxLag + 2);
  }

  /** Forgets the past. `end` is the number of samples heard so far and must be a multiple of the hop. */
  reset(end: number): void {
    this.hops = Math.round(end / this.hop);
    this.low.fill(0);
    this.hopEnergy.fill(0);
    this.periods.fill(0);
    this.cost.fill(1e9);
    this.cost[0] = 0;
    this.counts.fill(0);
    this.lags.fill(0);
    this.from.fill(0);
    this.markCount = 0;
    this.chained = false;
    this.cursor = end - this.delay;
    this.hpX = this.hpY = 0;
  }

  /** Takes the newest input; `history` ends with the latest hop, which completes `end` samples. */
  push(history: Float32Array, end: number): void {
    this.hops++;
    this.lowPass(history, end);
    this.search();
    this.placeMarks(end - this.delay);
  }

  /** The period in samples at a moment, or 0 where the voice is not vibrating. */
  periodAt(time: number): number {
    const f = (time - this.frameTime(0)) / this.hop;
    const newest = this.hops - LOOKAHEAD;
    const near = Math.min(newest, Math.max(newest - FRAMES + 1, Math.round(f)));
    const a = this.periods[near & (FRAMES - 1)]!;
    if (a === 0) return 0;
    const other = f > near ? near + 1 : near - 1;
    if (other > newest || other <= newest - FRAMES) return a;
    const b = this.periods[other & (FRAMES - 1)]!;
    if (b === 0 || b > a * 1.3 || a > b * 1.3) return a;
    return a + (b - a) * Math.min(1, Math.abs(f - near));
  }

  /**
   * Finds the marks on either side of a moment, no further than `reach` away. Fills `before` and `after`,
   * repeating the only one if the other is missing; false if there is none.
   */
  bracket(time: number, reach: number): boolean {
    let before = NaN;
    let after = NaN;
    const first = Math.max(0, this.markCount - MARKS);
    for (let i = this.markCount - 1; i >= first; i--) {
      const m = this.marks[i & (MARKS - 1)]!;
      if (m > time) after = m;
      else {
        before = m;
        break;
      }
    }
    const hasBefore = time - before < reach;
    const hasAfter = after - time < reach;
    this.before = hasBefore ? before : after;
    this.after = hasAfter ? after : before;
    return hasBefore || hasAfter;
  }

  private frameTime(frame: number): number {
    return (frame * this.hopLow - this.behind - this.ahead) * this.step;
  }

  /** Low-rate sample index of the first element of `low`. */
  private get lowStart(): number {
    return this.hops * this.hopLow - this.behind + 1 - this.low.length;
  }

  private lowPass(history: Float32Array, end: number): void {
    const { low, fir, hopLow, step, half } = this;
    low.copyWithin(0, hopLow);
    const newest = this.hops * hopLow - this.behind;
    const offset = history.length - end;
    // A gentle high-pass keeps rumble and mains hum out of the correlation.
    const r = 1 - (2 * Math.PI * 50 * step) / (this.hop * 200);
    for (let k = hopLow - 1; k >= 0; k--) {
      const at = (newest - k) * step + offset - half;
      let sum = 0;
      for (let i = 0; i < fir.length; i++) sum += fir[i]! * history[at + i]!;
      const y = sum - this.hpX + r * this.hpY;
      this.hpX = sum;
      this.hpY = Math.abs(y) < 1e-20 ? 0 : y;
      low[low.length - 1 - k] = y;
    }
    let e = 0;
    let mean = 0;
    const last = newest * step + offset;
    for (let i = last - this.hop + 1; i <= last; i++) {
      e += history[i]! * history[i]!;
      mean += history[i]!;
    }
    mean /= this.hop;
    this.hopEnergy[this.hops & 15] = e / this.hop - mean * mean;
  }

  private search(): void {
    const { low, energy, ncc, window, minLag, maxLag } = this;
    const centre = low.length - 1 - this.ahead;
    const begin = centre - ((maxLag + 1 + window) >> 1);
    const span = maxLag + 1 + window;
    energy[0] = 0;
    for (let i = 0; i <= span; i++) energy[i + 1] = energy[i]! + low[begin + i]! * low[begin + i]!;
    const lowPower = energy[span + 1]! / (span + 1);

    const slot = this.hops % (LOOKAHEAD + 1);
    const base = slot * (CANDIDATES + 1);
    let count = 0;

    if (lowPower > SILENCE * SILENCE) {
      // A quick pass over every other sample finds the peaks; only those are then measured in full.
      for (let lag = minLag - 1; lag <= maxLag + 1; lag++) ncc[lag] = this.likeness(centre, begin, lag, 2, lowPower);
      for (let lag = minLag; lag <= maxLag; lag++) {
        if (ncc[lag]! < 0.22 || ncc[lag]! < ncc[lag - 1]! || ncc[lag]! <= ncc[lag + 1]!) continue;
        const y = this.likeness(centre, begin, lag, 1, lowPower);
        if (y < 0.25) continue;
        const l = this.likeness(centre, begin, lag - 1, 1, lowPower);
        const r = this.likeness(centre, begin, lag + 1, 1, lowPower);
        const bend = l - 2 * y + r;
        const shift = bend < 0 ? Math.max(-1, Math.min(1, (0.5 * (l - r)) / bend)) : 0;
        const exact = lag + shift;
        const score = 1 - (y - 0.25 * (l - r) * shift) * (1 - (LONG_PERIOD_PENALTY * exact) / maxLag - PER_OCTAVE_PENALTY * Math.log2(exact / minLag));
        let at = count;
        if (count === CANDIDATES) {
          at = 0;
          for (let c = 1; c < CANDIDATES; c++) if (this.nextCost[c + 1]! > this.nextCost[at + 1]!) at = c;
          if (this.nextCost[at + 1]! <= score) continue;
        } else count++;
        this.nextCost[at + 1] = score;
        this.lags[base + at + 1] = exact;
      }
    }

    // Hiss keeps little energy in the low band, so ask for a clearer match before calling it a voice.
    const near = this.hops - Math.round(this.ahead / this.hopLow);
    const full = (this.hopEnergy[near & 15]! + this.hopEnergy[(near - 1) & 15]! + this.hopEnergy[(near + 1) & 15]!) / 3;
    const share = Math.min(1, lowPower / (full + 1e-12));
    this.nextCost[0] = 0.6 - 0.22 * Math.max(0, 1 - share * 4);
    this.lags[base] = 0;
    this.counts[slot] = count;

    const before = ((this.hops + LOOKAHEAD) % (LOOKAHEAD + 1)) * (CANDIDATES + 1);
    const earlier = this.counts[(this.hops + LOOKAHEAD) % (LOOKAHEAD + 1)]!;
    let lowest = Infinity;
    let winner = 0;
    for (let c = 0; c <= count; c++) {
      const lag = this.lags[base + c]!;
      let best = Infinity;
      let source = 0;
      for (let p = 0; p <= earlier; p++) {
        const old = this.lags[before + p]!;
        let move = 0;
        if (lag === 0 !== (old === 0)) move = VOICING_CHANGE_COST;
        else if (lag !== 0) {
          const jump = Math.abs(Math.log(lag / old));
          move = JUMP_COST * Math.min(jump, 0.25 + Math.abs(jump - Math.LN2));
        }
        const total = this.cost[p]! + move;
        if (total < best) {
          best = total;
          source = p;
        }
      }
      this.nextCost[c]! += best;
      this.from[base + c] = source;
      if (this.nextCost[c]! < lowest) {
        lowest = this.nextCost[c]!;
        winner = c;
      }
    }
    for (let c = 0; c <= count; c++) this.nextCost[c]! -= lowest;
    const swap = this.cost;
    this.cost = this.nextCost;
    this.nextCost = swap;

    let state = winner;
    for (let back = 0; back < LOOKAHEAD; back++) {
      const s = (this.hops - back + (LOOKAHEAD + 1) * 2) % (LOOKAHEAD + 1);
      state = this.from[s * (CANDIDATES + 1) + state]!;
    }
    const decided = (this.hops + 1) % (LOOKAHEAD + 1);
    this.periods[(this.hops - LOOKAHEAD) & (FRAMES - 1)] = this.lags[decided * (CANDIDATES + 1) + state]! * this.step;
  }

  /** How well the signal around `centre` matches itself one lag later, up to 1. */
  private likeness(centre: number, begin: number, lag: number, stride: number, power: number): number {
    const { low, energy, window } = this;
    const a = centre - ((lag + window) >> 1);
    const b = a + lag;
    let sum = 0;
    for (let i = 0; i < window; i += stride) sum += low[a + i]! * low[b + i]!;
    const floor = (power * window) / 50;
    const ea = energy[a - begin + window]! - energy[a - begin]!;
    const eb = energy[b - begin + window]! - energy[b - begin]!;
    return (sum * stride) / Math.sqrt((ea + floor) * (eb + floor));
  }

  private placeMarks(known: number): void {
    for (;;) {
      if (!this.chained) {
        while (this.cursor <= known && this.periodAt(this.cursor) === 0) this.cursor += this.hop / 2;
        if (this.cursor > known) return;
        const period = this.periodAt(this.cursor);
        this.addMark(this.loudest(this.cursor + period / 2, period));
        this.chained = true;
      }
      const last = this.marks[(this.markCount - 1) & (MARKS - 1)]!;
      const period = this.periodAt(Math.min(last, known)) || this.periodAt(Math.min(last + this.hop, known));
      const guess = last + period;
      if (period !== 0 && guess > known) return;
      if (period === 0 || this.periodAt(guess) === 0) {
        this.chained = false;
        this.cursor = Math.max(this.cursor, last) + this.hop / 2;
        continue;
      }
      let mark = this.match(last, guess, period);
      // Creep towards the burst of energy in each period so grains are cut where the voice is quiet.
      const pull = this.loudest(mark, period) - mark;
      if (Math.abs(pull) > period * 0.08) mark += Math.sign(pull) * period * 0.01;
      this.addMark(mark);
    }
  }

  private addMark(time: number): void {
    this.marks[this.markCount++ & (MARKS - 1)] = time;
    this.cursor = time;
  }

  /** Slides the waveform around `last` along the signal near `guess` to find where it repeats. */
  private match(last: number, guess: number, period: number): number {
    const { low, step } = this;
    const start = this.lowStart;
    const a = Math.round(last / step);
    const g = Math.round(guess / step);
    const half = Math.max(6, Math.round((0.6 * period) / step));
    const reach = Math.max(2, Math.round((0.12 * period) / step));
    const from = a - half - start;
    if (from < 0 || g + reach + 1 + half - start >= low.length) return guess;
    let best = -2;
    let at = 0;
    let left = 0;
    let right = 0;
    let previous = 0;
    let ea = 1e-12;
    for (let i = 0; i <= 2 * half; i++) ea += low[from + i]! * low[from + i]!;
    for (let k = -reach - 1; k <= reach + 1; k++) {
      const to = g + k - half - start;
      let sum = 0;
      let eb = 1e-12;
      for (let i = 0; i <= 2 * half; i++) {
        const v = low[to + i]!;
        sum += low[from + i]! * v;
        eb += v * v;
      }
      const c = sum / Math.sqrt(ea * eb);
      if (k === at + 1) right = c;
      if (k > -reach - 1 && k <= reach && c > best) {
        best = c;
        at = k;
        left = previous;
        right = c;
      }
      previous = c;
    }
    if (best < 0.3 || Math.abs(at) === reach) return guess;
    const bend = left - 2 * best + right;
    const shift = bend < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (left - right)) / bend)) : 0;
    // `last` was rounded to the low rate; carry the remainder over.
    return (g + at + shift) * step + (last - a * step);
  }

  /** Where the energy is greatest within half a period of `centre`. */
  private loudest(centre: number, period: number): number {
    const { low, step } = this;
    const c = Math.round(centre / step) - this.lowStart;
    const reach = Math.floor(period / step / 2);
    const smooth = Math.max(1, Math.round(period / step / 5));
    if (c - reach - smooth < 0 || c + reach + smooth >= low.length) return centre;
    let best = -1;
    let at = 0;
    for (let k = -reach; k <= reach; k++) {
      let sum = 0;
      for (let i = -smooth; i <= smooth; i++) {
        const v = low[c + k + i]!;
        sum += v * v * (smooth + 1 - Math.abs(i));
      }
      if (sum > best) {
        best = sum;
        at = k;
      }
    }
    return centre + at * step;
  }
}
