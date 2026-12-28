/** Windowed-sinc kernels for reading a signal between its samples, faster or slower than it was recorded. */

export const TAPS = 24;
export const PHASES = 512;
const SPEEDS = 9;

let table: Float32Array | undefined;

function bessel(x: number): number {
  let sum = 1;
  let term = 1;
  for (let k = 1; k < 30; k++) {
    term *= (x / (2 * k)) ** 2;
    sum += term;
  }
  return sum;
}

/** One block of kernels per playback speed from 1 to 2, each low-passed enough to avoid aliasing. */
export function kernels(): Float32Array {
  if (table) return table;
  const size = (PHASES + 1) * TAPS;
  const made = new Float32Array(SPEEDS * size);
  const beta = 6.5;
  const edge = bessel(beta);
  const window = new Float64Array(size);
  for (let p = 0; p <= PHASES; p++) {
    for (let t = 0; t < TAPS; t++) {
      const u = (t - (TAPS / 2 - 1) - p / PHASES) / (TAPS / 2);
      window[p * TAPS + t] = Math.abs(u) >= 1 ? 0 : bessel(beta * Math.sqrt(1 - u * u)) / edge;
    }
  }
  for (let s = 0; s < SPEEDS; s++) {
    const cutoff = s === 0 ? 1 : 1 / (1 + s / (SPEEDS - 1));
    for (let p = 0; p <= PHASES; p++) {
      const row = s * size + p * TAPS;
      let sum = 0;
      for (let t = 0; t < TAPS; t++) {
        const x = t - (TAPS / 2 - 1) - p / PHASES;
        const sinc = x === 0 ? 1 : Math.sin(Math.PI * cutoff * x) / (Math.PI * cutoff * x);
        const v = sinc * window[p * TAPS + t]!;
        made[row + t] = v;
        sum += v;
      }
      for (let t = 0; t < TAPS; t++) made[row + t]! /= sum;
    }
  }
  return (table = made);
}

/** Where the kernels for a playback speed start in the table. */
export function kernelOffset(speed: number): number {
  const s = Math.max(0, Math.min(SPEEDS - 1, Math.ceil((speed - 1) * (SPEEDS - 1) - 0.25)));
  return s * (PHASES + 1) * TAPS;
}
