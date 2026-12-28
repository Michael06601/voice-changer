import { describe, expect, it } from 'vitest';
import type { AudioProblem } from '../src/types.ts';
import { clockTime, fileName, problemText, readable, spokenLength, type Doing } from '../src/ui/text.ts';

describe('times', () => {
  it('writes a clock', () => {
    expect([0, 9.99, 60, 125.4, -1].map(clockTime)).toEqual(['0:00', '0:09', '1:00', '2:05', '0:00']);
  });
  it('says a length', () => {
    expect([0, 1, 59.6, 90, 300].map(spokenLength)).toEqual(['0 seconds', '1 second', '1 minute', '1 minute 30 seconds', '5 minutes']);
  });
});

describe('file names', () => {
  it('uses the voice and the local date', () => {
    expect(fileName('robot', 'mp3', new Date(2026, 11, 28, 23, 59))).toBe('voice-robot-2026-12-28.mp3');
    expect(fileName('Old Radio!', 'wav', new Date(2027, 0, 5))).toBe('voice-old-radio-2027-01-05.wav');
    expect(fileName('***', 'wav', new Date(2027, 0, 5))).toBe('voice-changed-2027-01-05.wav');
  });
});

describe('slider words', () => {
  it('names direction and size', () => {
    expect(readable('pitch', 0)).toBe('As it is');
    expect(readable('pitch', 1)).toBe('1 step higher');
    expect(readable('pitch', -4.5)).toBe('4.5 steps lower');
    expect(readable('formant', 3)).toBe('3 steps smaller');
    expect(readable('formant', -3)).toBe('3 steps bigger');
    expect(readable('echo', 0)).toBe('Off');
    expect(readable('echo', 0.35)).toBe('35%');
    expect(readable('volume', 1)).toBe('100%');
  });
});

describe('problems', () => {
  const codes: AudioProblem[] = ['mic-denied', 'mic-missing', 'mic-busy', 'unsupported', 'bad-file', 'file-too-long', 'empty', 'failed'];
  const doings: Doing[] = ['record', 'live', 'file', 'render', 'play', 'export'];
  it('always has something to say', () => {
    for (const code of codes) for (const doing of doings) expect(problemText(code, doing, 300).length).toBeGreaterThan(20);
  });
  it('names the right button and limit', () => {
    expect(problemText('mic-denied', 'live', 300)).toContain('Start live');
    expect(problemText('file-too-long', 'file', 300)).toContain('5 minutes');
    expect(problemText('unsupported', 'record', 300)).toContain('https');
  });
});
