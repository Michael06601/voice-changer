/** Made-up voices and simple measurements for the sound tests. */

export const RATE = 48000;

/** Repeatable noise between -1 and 1. */
export function hiss(length: number, level: number): Float32Array {
  let seed = 12345;
  return new Float32Array(length).map(() => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return level * (seed / 0x40000000 - 1);
  });
}

/**
 * Pulses like those of the vocal cords, sent through resonances like those of the throat.
 * `tilt` is where the pulses start to lose their highs; 0 keeps them flat, so one resonance stands alone.
 */
export function vowel(
  seconds: number,
  pitch: (time: number) => number,
  formants: [hz: number, width: number][] = [[600, 80], [1200, 90], [2600, 140]],
  rate = RATE,
  tilt = 150,
): Float32Array {
  const x = new Float32Array(Math.round(seconds * rate));
  let phase = 0;
  for (let i = 0; i < x.length - 1; i++) {
    const step = pitch(i / rate) / rate;
    phase += step;
    if (phase >= 1) {
      phase -= 1;
      const late = phase / step;
      x[i]! += 1 - late;
      x[i + 1]! += late;
    }
  }
  const filters: [number, number][] = tilt ? [[Math.exp((-2 * Math.PI * tilt) / rate), 0]] : [];
  for (const [hz, width] of formants) {
    const r = Math.exp((-Math.PI * width) / rate);
    filters.push([2 * r * Math.cos((2 * Math.PI * hz) / rate), -r * r]);
  }
  for (const [a, b] of filters) {
    let y1 = 0;
    let y2 = 0;
    for (let i = 0; i < x.length; i++) {
      const y = x[i]! + a * y1 + b * y2;
      y2 = y1;
      y1 = y;
      x[i] = y;
    }
  }
  const peak = x.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  return x.map((v) => (v * 0.4) / peak);
}

export function rms(x: Float32Array, from = 0, to = x.length): number {
  let sum = 0;
  for (let i = from; i < to; i++) sum += x[i]! * x[i]!;
  return Math.sqrt(sum / (to - from));
}

export const decibels = (ratio: number): number => 20 * Math.log10(ratio);

/** Pitch around a sample by autocorrelation, written separately from the tracker under test. */
export function pitchAt(x: Float32Array, at: number, rate = RATE): number {
  const size = Math.round(rate * 0.04);
  const scores: number[] = [];
  const shortest = Math.floor(rate / 600);
  const longest = Math.ceil(rate / 45);
  for (let lag = shortest; lag <= longest; lag++) {
    let sum = 0;
    let a = 1e-12;
    let b = 1e-12;
    for (let i = at; i < at + size; i += 2) {
      sum += x[i]! * x[i + lag]!;
      a += x[i]! * x[i]!;
      b += x[i + lag]! * x[i + lag]!;
    }
    scores.push(sum / Math.sqrt(a * b));
  }
  const best = Math.max(...scores);
  for (let i = 1; i < scores.length - 1; i++) {
    const [l, m, r] = [scores[i - 1]!, scores[i]!, scores[i + 1]!];
    if (m >= best * 0.96 && m >= l && m > r) return rate / (shortest + i + (0.5 * (l - r)) / (l - 2 * m + r));
  }
  return NaN;
}

/** Power at each hertz step of `step` between two frequencies, over a Hann window. */
export function spectrum(x: Float32Array, at: number, size: number, low: number, high: number, step: number, rate = RATE): number[] {
  const windowed = new Float64Array(size);
  for (let i = 0; i < size; i++) windowed[i] = x[at + i]! * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size));
  const result: number[] = [];
  for (let hz = low; hz < high; hz += step) {
    const turn = 2 * Math.cos((2 * Math.PI * hz) / rate);
    let s1 = 0;
    let s2 = 0;
    for (let i = 0; i < size; i++) {
      const s = windowed[i]! + turn * s1 - s2;
      s2 = s1;
      s1 = s;
    }
    result.push(s1 * s1 + s2 * s2 - turn * s1 * s2);
  }
  return result;
}

/** The middle of the energy between two frequencies; for a voice with one resonance, that resonance. */
export function centre(x: Float32Array, at: number, low: number, high: number): number {
  const power = spectrum(x, at, 9600, low, high, 10);
  return power.reduce((s, p, i) => s + p * (low + i * 10), 0) / power.reduce((s, p) => s + p, 0);
}
