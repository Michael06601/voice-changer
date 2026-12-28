import { describe, expect, it } from 'vitest';
import { tailSeconds } from '../src/audio/chain.ts';
import { NEUTRAL, PRESETS } from '../src/audio/presets.ts';
import { renderVoice } from '../src/audio/render.ts';
import { decibels, hiss, RATE, rms, spectrum, vowel } from './signals.ts';

/** Two vowels with a hiss and a pause between, roughly like a word. */
const word = ((): Float32Array => {
  const x = new Float32Array(RATE * 1.5);
  x.set(vowel(0.5, (t) => 130 + 40 * t), 4800);
  x.set(hiss(4800, 0.05), 31000);
  x.set(vowel(0.5, (t) => 170 - 60 * t, [[350, 70], [2100, 110], [2900, 150]]), 40000);
  return x;
})();

describe('renderVoice', () => {
  it('returns the same sound for neutral settings', () => {
    const y = renderVoice(word, RATE, NEUTRAL);
    expect(y.length).toBe(word.length);
    expect(y.every((v, i) => Math.abs(v - word[i]!) < 1e-6)).toBe(true);
  });

  it('lines the result up with the input', () => {
    const x = new Float32Array(RATE);
    x.set(hiss(2400, 0.3), 20000);
    for (const id of ['woman', 'monster', 'telephone', 'whisper']) {
      const y = renderVoice(x, RATE, PRESETS.find((p) => p.id === id)!.settings);
      const start = y.findIndex((v) => Math.abs(v) > 0.03);
      expect(Math.abs(start - 20000)).toBeLessThan(RATE * 0.006);
    }
  });

  it('adds a tail that ends in silence', () => {
    const settings = PRESETS.find((p) => p.id === 'cave')!.settings;
    const y = renderVoice(word, RATE, settings);
    expect(y.length).toBe(word.length + Math.ceil(tailSeconds(settings) * RATE));
    expect(rms(y, word.length, word.length + 9600)).toBeGreaterThan(0.001);
    expect(decibels(rms(y, y.length - 4800) / rms(word))).toBeLessThan(-40);
    expect(Math.abs(y[y.length - 1]!)).toBe(0);
  });

  it('copes with empty and very short clips', () => {
    expect(renderVoice(new Float32Array(0), RATE, PRESETS[3]!.settings).length).toBe(0);
    for (const length of [1, 2, 127, 500]) {
      const y = renderVoice(new Float32Array(length).fill(0.5), RATE, PRESETS[3]!.settings);
      expect(y.length).toBe(length);
      expect(y.every((v) => Math.abs(v) <= 1)).toBe(true);
    }
  });

  it('reports progress up to 1 and leaves the input alone', () => {
    const copy = word.slice();
    const seen: number[] = [];
    renderVoice(word, RATE, PRESETS[1]!.settings, (done) => seen.push(done));
    expect(seen.length).toBeGreaterThan(5);
    expect(seen.every((v, i) => i === 0 || v > seen[i - 1]!)).toBe(true);
    expect(seen.at(-1)).toBe(1);
    expect(word).toEqual(copy);
  });

  it('runs well ahead of real time', () => {
    const x = vowel(4, (t) => 140 + 20 * Math.sin(5 * t));
    const settings = PRESETS.find((p) => p.id === 'ghost')!.settings;
    renderVoice(x, RATE, settings);
    // Processor time, not the clock, and well below the usual 25: a busy computer must not fail this.
    const start = process.cpuUsage();
    renderVoice(x, RATE, settings);
    const { user, system } = process.cpuUsage(start);
    expect(4_000_000 / (user + system)).toBeGreaterThan(2);
  });
});

describe('presets', () => {
  const rendered = PRESETS.map((p) => renderVoice(word, RATE, p.settings));

  it('start with an untouched voice and have unique ids and names', () => {
    expect(PRESETS[0]!.id).toBe('normal');
    expect(PRESETS[0]!.settings).toEqual(NEUTRAL);
    expect(new Set(PRESETS.map((p) => p.id)).size).toBe(PRESETS.length);
    expect(new Set(PRESETS.map((p) => p.name)).size).toBe(PRESETS.length);
  });

  it.each(PRESETS.map((p, i) => [p.id, i] as const))('%s is about as loud as the voice', (_, i) => {
    expect(Math.abs(decibels(rms(rendered[i]!, 0, word.length) / rms(word)))).toBeLessThan(6);
  });

  it('all sound different', () => {
    // Two moments in the vowels and one just after the last, where only echoes remain. The root of the
    // amplitude is closer to loudness as heard, so quiet echoes count too.
    const shape = (y: Float32Array): number[] => {
      const bands = [10000, 45000, 65500].flatMap((at) => spectrum(y, at, 4800, 60, 4000, 20)).map((p) => p ** 0.25);
      const total = Math.sqrt(bands.reduce((s, v) => s + v * v, 0));
      return bands.map((v) => v / total);
    };
    const shapes = rendered.map(shape);
    for (let a = 0; a < shapes.length; a++) {
      for (let b = a + 1; b < shapes.length; b++) {
        const alike = shapes[a]!.reduce((s, v, i) => s + v * shapes[b]![i]!, 0);
        expect(alike, `${PRESETS[a]!.id} and ${PRESETS[b]!.id}`).toBeLessThan(0.98);
      }
    }
  });
});
