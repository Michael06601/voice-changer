import type { AudioProblem, VoiceSettings } from '../types.ts';

export type Doing = 'record' | 'live' | 'file' | 'render' | 'play' | 'export';

export function clockTime(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds + 0.001));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

export function spokenLength(seconds: number): string {
  const whole = Math.round(seconds);
  const minutes = Math.floor(whole / 60);
  const rest = whole % 60;
  const parts: string[] = [];
  if (minutes) parts.push(`${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`);
  if (rest || !minutes) parts.push(`${rest} ${rest === 1 ? 'second' : 'seconds'}`);
  return parts.join(' ');
}

/** The date is the user's own, not UTC, so a late-evening file isn't named for tomorrow. */
export function fileName(voiceId: string, extension: string, when = new Date()): string {
  const slug = voiceId.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'changed';
  const day = [
    when.getFullYear(),
    String(when.getMonth() + 1).padStart(2, '0'),
    String(when.getDate()).padStart(2, '0'),
  ].join('-');
  return `voice-${slug}-${day}.${extension}`;
}

const tidy = (n: number) => String(Math.round(n * 10) / 10);
const steps = (n: number) => `${tidy(Math.abs(n))} ${Math.abs(n) === 1 ? 'step' : 'steps'}`;

/** What a slider's value means, in words. */
export function readable(name: keyof VoiceSettings, value: number): string {
  switch (name) {
    case 'pitch':
      return value === 0 ? 'As it is' : `${steps(value)} ${value > 0 ? 'higher' : 'lower'}`;
    case 'formant':
      return value === 0 ? 'As it is' : `${steps(value)} ${value > 0 ? 'smaller' : 'bigger'}`;
    case 'volume':
      return value === 0 ? 'Silent' : `${Math.round(value * 100)}%`;
    default:
      return value === 0 ? 'Off' : `${Math.round(value * 100)}%`;
  }
}

export function problemText(code: AudioProblem, doing: Doing, maxSeconds: number): string {
  const again = doing === 'live' ? 'Start live' : 'Record';
  switch (code) {
    case 'mic-denied':
      return `The microphone is blocked. Tap the icon beside the web address, allow the microphone, then press ${again} again.`;
    case 'mic-missing':
      return `No microphone found. Plug one in or connect a headset, then press ${again} again.`;
    case 'mic-busy':
      return `Another app is using the microphone. Close calls and other recorders, then press ${again} again.`;
    case 'unsupported':
      return doing === 'record' || doing === 'live'
        ? 'The microphone can’t be used here. Open this page over https (or on localhost) in an up-to-date Chrome, Edge, Firefox or Safari.'
        : 'This browser can’t work with sound here. Open this page over https (or on localhost) in an up-to-date Chrome, Edge, Firefox or Safari.';
    case 'bad-file':
      return 'That file couldn’t be read as sound. Try an MP3, WAV or M4A file.';
    case 'file-too-long':
      return `That file is too long. Choose one of up to ${spokenLength(maxSeconds)}, or cut it shorter first.`;
    case 'file-too-big':
      return 'That file is too big for this app. Choose a smaller one, or save only its sound first.';
    case 'empty':
      return doing === 'file'
        ? 'There is no sound in that file. Choose another one.'
        : 'Nothing was recorded. Check that the microphone isn’t muted, then press Record again.';
    case 'failed':
      return {
        record: 'The recording didn’t work. Press Record to try again.',
        live: 'Live voice stopped working. Press Start live to try again.',
        file: 'That file couldn’t be opened. Try again, or choose another one.',
        render: 'The voice couldn’t be changed. Pick the voice again to retry.',
        play: 'The sound couldn’t be played. Press play to try again.',
        export: 'The file couldn’t be made. Try the download again.',
      }[doing];
  }
}
