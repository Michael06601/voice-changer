import type { Preset, VoiceSettings } from '../types.ts';

export const NEUTRAL: VoiceSettings = {
  pitch: 0,
  formant: 0,
  robot: 0,
  whisper: 0,
  warble: 0,
  distortion: 0,
  chorus: 0,
  echo: 0,
  reverb: 0,
  phone: 0,
  volume: 1,
};

const preset = (id: string, name: string, icon: string, changes: Partial<VoiceSettings> = {}): Preset => ({
  id,
  name,
  icon,
  settings: { ...NEUTRAL, ...changes },
});

export const PRESETS: Preset[] = [
  preset('normal', 'Normal', '🙂'),
  preset('deep', 'Deep', '🐻', { pitch: -4, formant: -2.5 }),
  preset('high', 'High', '🐦', { pitch: 5, formant: 1 }),
  preset('woman', 'Woman', '👩', { pitch: 8, formant: 2.8 }),
  preset('man', 'Man', '👨', { pitch: -8, formant: -3 }),
  preset('child', 'Child', '🧒', { pitch: 10, formant: 5 }),
  preset('chipmunk', 'Chipmunk', '🐿️', { pitch: 12, formant: 9 }),
  preset('robot', 'Robot', '🤖', { robot: 1, chorus: 0.25, phone: 0.15 }),
  preset('monster', 'Monster', '👹', { pitch: -9, formant: -6, distortion: 0.35, reverb: 0.12 }),
  preset('alien', 'Alien', '👽', { pitch: 4, formant: -3, warble: 0.6, chorus: 0.4 }),
  preset('ghost', 'Ghost', '👻', { pitch: 3, whisper: 0.75, chorus: 0.4, reverb: 0.65 }),
  preset('whisper', 'Whisper', '🤫', { whisper: 1 }),
  preset('telephone', 'Telephone', '📞', { phone: 1, distortion: 0.08 }),
  preset('cave', 'Cave', '🦇', { pitch: -1, echo: 0.6, reverb: 0.6 }),
  preset('crowd', 'Crowd', '👥', { chorus: 1, reverb: 0.2 }),
  preset('stadium', 'Stadium', '🏟️', { echo: 0.55, reverb: 0.4, phone: 0.5, distortion: 0.12 }),
];
