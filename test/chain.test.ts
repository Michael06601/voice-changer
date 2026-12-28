import { describe, expect, it } from 'vitest';
import { tailSeconds, VoiceChain } from '../src/audio/chain.ts';
import { NEUTRAL, PRESETS } from '../src/audio/presets.ts';
import type { VoiceSettings } from '../src/types.ts';
import { centre, decibels, hiss, pitchAt, RATE, rms, spectrum, vowel } from './signals.ts';

const settings = (changes: Partial<VoiceSettings>): VoiceSettings => ({ ...NEUTRAL, ...changes });

/** Runs a whole signal and lines the result up with it. */
function run(x: Float32Array, change: Partial<VoiceSettings>, block: number | (() => number) = 128, rate = RATE): Float32Array {
  const chain = new VoiceChain(rate, settings(change));
  const padded = new Float32Array(x.length + chain.latency);
  padded.set(x);
  const y = new Float32Array(padded.length);
  for (let at = 0; at < y.length; ) {
    const size = typeof block === 'number' ? block : block();
    const piece = padded.subarray(at, at + size);
    chain.process(piece, y.subarray(at, at + piece.length));
    at += size;
  }
  return y.subarray(chain.latency);
}

const semitones = (ratio: number): number => 12 * Math.log2(ratio);

describe('neutral settings', () => {
  it.each([8000, 16000, 44100, 48000, 96000])('leave the sound alone at %i Hz', (rate) => {
    const x = vowel(0.5, () => 140, undefined, rate);
    const y = run(x, {}, 128, rate);
    let worst = 0;
    for (let i = 0; i < x.length; i++) worst = Math.max(worst, Math.abs(y[i]! - x[i]!));
    expect(worst).toBeLessThan(1e-6);
  });

  it('keep the live delay under 60 ms at every rate', () => {
    for (const rate of [8000, 11025, 16000, 22050, 32000, 44100, 48000, 88200, 96000]) {
      const ms = (new VoiceChain(rate, NEUTRAL).latency / rate) * 1000;
      expect(ms).toBeGreaterThan(0);
      expect(ms).toBeLessThan(60);
    }
  });
});

describe('pitch and throat size', () => {
  it.each([
    [110, -7],
    [110, 5],
    [110, 12],
    [220, -12],
    [220, -4],
    [220, 7],
  ])('moves a %i Hz voice by %i semitones and leaves the vowel where it was', (hz, pitch) => {
    const x = vowel(0.8, () => hz, [[1000, 120]], RATE, 0);
    const y = run(x, { pitch });
    expect(Math.abs(semitones(pitchAt(y, 20000) / hz) - pitch)).toBeLessThan(0.2);
    expect(Math.abs(semitones(centre(y, 18000, 300, 2500) / centre(x, 18000, 300, 2500)))).toBeLessThan(1);
    expect(Math.abs(decibels(rms(y, 15000, 30000) / rms(x, 15000, 30000)))).toBeLessThan(3);
  });

  it.each([-6, -3, 4, 8])('moves the vowel by %i semitones and leaves the pitch where it was', (formant) => {
    const x = vowel(0.8, () => 120, [[1000, 120]], RATE, 0);
    const y = run(x, { formant });
    expect(Math.abs(semitones(pitchAt(y, 20000) / 120))).toBeLessThan(0.15);
    const moved = semitones(centre(y, 18000, 300, 3500) / centre(x, 18000, 300, 3500));
    expect(Math.abs(moved - formant)).toBeLessThan(1);
  });

  it('works at 16 kHz too', () => {
    const y = run(vowel(0.8, () => 150, undefined, 16000), { pitch: 5 }, 128, 16000);
    expect(Math.abs(semitones(pitchAt(y, 6000, 16000) / 150) - 5)).toBeLessThan(0.2);
  });

  it('adds almost nothing between the harmonics', () => {
    const y = run(vowel(1, () => 100), { pitch: 7, formant: 2 });
    const hz = 100 * 2 ** (7 / 12);
    const on = spectrum(y, 15000, 24000, hz, hz * 12, hz);
    const off = spectrum(y, 15000, 24000, hz * 1.5, hz * 12, hz);
    const sum = (list: number[]): number => list.reduce((a, b) => a + b, 0);
    expect(sum(off) / sum(on)).toBeLessThan(1e-3);
  });

  it('keeps consonants as they are when only the pitch moves', () => {
    const x = hiss(24000, 0.2);
    const y = run(x, { pitch: 7 });
    let error = 0;
    for (let i = 5000; i < 20000; i++) error += (y[i]! - x[i]!) ** 2;
    expect(Math.sqrt(error / 15000) / rms(x)).toBeLessThan(0.05);
  });
});

describe('robot and whisper', () => {
  it('holds one note while the voice glides', () => {
    const x = vowel(1.2, (t) => 110 + 80 * t);
    const y = run(x, { robot: 1 });
    const notes = [12000, 20000, 28000, 36000, 44000].map((at) => pitchAt(y, at));
    expect(pitchAt(x, 44000) / pitchAt(x, 12000)).toBeGreaterThan(1.3);
    expect(Math.max(...notes) / Math.min(...notes)).toBeLessThan(1.01);
  });

  it('takes the note out of a whisper but keeps the vowel', () => {
    const x = vowel(0.8, () => 130, [[1000, 120]], RATE, 0);
    const y = run(x, { whisper: 1 });
    const contrast = (s: Float32Array): number => {
      const on = spectrum(s, 12000, 19200, 520, 1500, 130).reduce((a, b) => a + b, 0);
      const off = spectrum(s, 12000, 19200, 585, 1500, 130).reduce((a, b) => a + b, 0);
      return decibels(Math.sqrt(on / off));
    };
    expect(contrast(x)).toBeGreaterThan(25);
    expect(Math.abs(contrast(y))).toBeLessThan(8);
    expect(Math.abs(semitones(centre(y, 18000, 300, 2500) / centre(x, 18000, 300, 2500)))).toBeLessThan(2);
  });
});

describe('streaming', () => {
  it.each(['monster', 'ghost', 'alien', 'stadium'])('gives the same sound for any block size: %s', (id) => {
    const change = PRESETS.find((p) => p.id === id)!.settings;
    const x = vowel(0.5, (t) => 120 + 60 * t);
    const expected = run(x, change, 128);
    let turn = 0;
    for (const block of [1000, () => [1, 37, 512, 129, 2000][turn++ % 5]!]) {
      const y = run(x, change, block);
      expect(y.every((v, i) => v === expected[i])).toBe(true);
    }
  });

  it('stays finite and within range for hostile input', () => {
    const square = new Float32Array(9600).map((_, i) => (Math.floor(i / 240) % 2 ? 1 : -1));
    const clicks = new Float32Array(9600).map((_, i) => (i % 1777 === 0 ? 1 : 0));
    const broken = vowel(0.2, () => 150).map((v, i) => (i % 500 === 0 ? NaN : i % 777 === 0 ? Infinity : v));
    const loud = hiss(9600, 1).map((v) => v * 1000);
    const everything = settings({
      pitch: 12, formant: -12, robot: 0.5, whisper: 0.5, warble: 1, distortion: 1, chorus: 1, echo: 1, reverb: 1, phone: 1, volume: 2,
    });
    for (const change of [NEUTRAL, everything, settings({ pitch: -12, formant: 12, volume: 2 }), ...PRESETS.map((p) => p.settings)]) {
      for (const x of [new Float32Array(9600), square, clicks, broken, loud]) {
        const y = run(x, change);
        expect(y.every((v) => Math.abs(v) <= 1)).toBe(true);
      }
      expect(rms(run(new Float32Array(9600), change))).toBeLessThan(1e-6);
    }
  });

  it('treats broken settings as off', () => {
    const x = vowel(0.3, () => 150);
    const y = run(x, { pitch: NaN, echo: Infinity, volume: NaN });
    expect(Math.abs(decibels(rms(y) / rms(x)))).toBeLessThan(0.1);
  });

  it('does not click when settings change', () => {
    // Nothing in this voice reaches 9 kHz, so anything found up there comes from a click.
    const x = vowel(1.6, () => 150, [[500, 80], [1000, 100], [1500, 100], [2000, 100]]);
    const high = (y: Float32Array, from: number, to: number): number => {
      let worst = 0;
      for (let at = from; at < to; at += 256) {
        worst = Math.max(worst, spectrum(y, at, 512, 9000, 20000, 500).reduce((s, p) => s + p, 0) / 22);
      }
      return decibels(Math.sqrt(worst) / 128 + 1e-9);
    };
    const byId = (id: string): VoiceSettings => PRESETS.find((p) => p.id === id)!.settings;
    const changes: [VoiceSettings, VoiceSettings][] = [
      ...(['pitch', 'formant', 'robot', 'whisper', 'warble', 'chorus', 'echo', 'reverb', 'phone'] as const).map(
        (key): [VoiceSettings, VoiceSettings] => [NEUTRAL, settings({ [key]: key === 'formant' ? -5 : 1 })],
      ),
      [NEUTRAL, settings({ volume: 0 })],
      [settings({ pitch: 4 }), settings({ pitch: -8 })],
      [byId('ghost'), byId('robot')],
      [byId('cave'), byId('telephone')],
    ];
    for (const [a, b] of changes) {
      const chain = new VoiceChain(RATE, a);
      const y = new Float32Array(x.length);
      for (let at = 0; at < x.length; at += 128) {
        if (at === 128 * 200) chain.setSettings(b);
        if (at === 128 * 400) chain.setSettings(a);
        chain.process(x.subarray(at, at + 128), y.subarray(at, at + 128));
      }
      // Distortion makes its own high harmonics, so allow for what each setting has at rest.
      const resting = Math.max(high(y, 15000, 24000), high(y, 42000, 50000));
      expect(high(y, 25600, 42000)).toBeLessThan(Math.max(-75, resting + 10));
      expect(high(y, 51200, 70000)).toBeLessThan(Math.max(-75, resting + 10));
    }
  });
});

describe('echo', () => {
  it('repeats at a steady distance and fades', () => {
    const x = new Float32Array(RATE * 2);
    x.set(vowel(0.05, () => 200));
    const y = run(x, { echo: 0.8 });
    const loudness = [0, 1, 2, 3, 4].map((n) => rms(y, Math.round(n * 0.28 * RATE), Math.round((n * 0.28 + 0.06) * RATE)));
    const gaps = [0, 1, 2].map((n) => rms(y, Math.round((n * 0.28 + 0.1) * RATE), Math.round((n * 0.28 + 0.25) * RATE)));
    for (let n = 1; n < 5; n++) expect(loudness[n]!).toBeLessThan(loudness[n - 1]! * 0.85);
    expect(loudness[4]!).toBeGreaterThan(0.001);
    for (const gap of gaps) expect(gap).toBeLessThan(1e-4);
  });

  it('has a tail only when something rings', () => {
    expect(tailSeconds(NEUTRAL)).toBe(0);
    expect(tailSeconds(settings({ pitch: 5, robot: 1 }))).toBe(0);
    expect(tailSeconds(settings({ echo: 0.5 }))).toBeGreaterThan(0.5);
    expect(tailSeconds(settings({ reverb: 0.5 }))).toBeGreaterThan(1);
    expect(tailSeconds(settings({ echo: 1, reverb: 1 }))).toBeLessThan(6);
  });
});
