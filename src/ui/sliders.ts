import type { VoiceSettings } from '../types.ts';
import { readable } from './text.ts';

type Name = keyof VoiceSettings;

const SLIDERS: [name: Name, label: string, min: number, max: number, step: number][] = [
  ['pitch', 'Pitch', -12, 12, 0.5],
  ['formant', 'Throat size', -12, 12, 0.5],
  ['robot', 'Robot', 0, 1, 0.05],
  ['whisper', 'Whisper', 0, 1, 0.05],
  ['warble', 'Warble', 0, 1, 0.05],
  ['distortion', 'Roughness', 0, 1, 0.05],
  ['chorus', 'Chorus', 0, 1, 0.05],
  ['echo', 'Echo', 0, 1, 0.05],
  ['reverb', 'Room', 0, 1, 0.05],
  ['phone', 'Phone line', 0, 1, 0.05],
  ['volume', 'Volume', 0, 2, 0.05],
];

/** Builds the sliders and returns a function that sets them all. */
export function buildSliders(box: HTMLElement, changed: (name: Name, value: number) => void): (s: VoiceSettings) => void {
  const setters = SLIDERS.map(([name, label, min, max, step]) => {
    const row = document.createElement('div');
    const title = document.createElement('label');
    const value = document.createElement('output');
    const input = document.createElement('input');
    row.className = 'slider';
    input.type = 'range';
    input.id = `slider-${name}`;
    input.dataset.testid = `slider-${name}`;
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);
    title.htmlFor = input.id;
    title.textContent = label;
    // The input's own value text already says this to screen readers.
    value.setAttribute('aria-hidden', 'true');
    row.append(title, value, input);
    box.append(row);

    const show = (v: number) => {
      const words = readable(name, v);
      value.textContent = words;
      input.setAttribute('aria-valuetext', words);
      const at = ((v - min) / (max - min)) * 100;
      const from = min < 0 ? 50 : 0;
      input.style.setProperty('--from', `${Math.min(from, at)}%`);
      input.style.setProperty('--to', `${Math.max(from, at)}%`);
    };
    input.addEventListener('input', () => {
      show(input.valueAsNumber);
      changed(name, input.valueAsNumber);
    });
    return (s: VoiceSettings) => {
      input.value = String(s[name]);
      show(s[name]);
    };
  });
  return (s) => setters.forEach((set) => set(s));
}
