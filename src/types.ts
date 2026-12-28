/** Everything that shapes the voice. All "amount" values run from 0 (off) to 1. */
export interface VoiceSettings {
  /** Pitch change in semitones, -12 to 12. */
  pitch: number;
  /** Throat size in semitones, -12 (big, deep) to 12 (small, childlike), independent of pitch. */
  formant: number;
  /** Flattens the voice to one steady mechanical note. */
  robot: number;
  /** Replaces the voiced sound with breath. */
  whisper: number;
  /** Ring modulation, the classic alien warble. */
  warble: number;
  /** Rough, overdriven sound. */
  distortion: number;
  /** Several slightly detuned copies at once. */
  chorus: number;
  /** Repeats that fade away. */
  echo: number;
  /** The sound of a large room. */
  reverb: number;
  /** Narrows the sound to a small speaker, as on a phone line. */
  phone: number;
  /** Output volume, 0 to 2, where 1 leaves it as it was. */
  volume: number;
}

export interface Preset {
  id: string;
  name: string;
  /** One emoji shown on the button. */
  icon: string;
  settings: VoiceSettings;
}

/** A piece of mono sound held in memory. Never change `samples` after creating one. */
export interface Clip {
  samples: Float32Array<ArrayBuffer>;
  sampleRate: number;
}

export type ExportFormat = 'wav' | 'mp3';

/** Why the engine could not do something; the UI turns the code into words. */
export type AudioProblem =
  | 'mic-denied'
  | 'mic-missing'
  | 'mic-busy'
  | 'unsupported'
  | 'bad-file'
  | 'file-too-long'
  | 'file-too-big'
  | 'empty'
  | 'failed';

export class AudioError extends Error {
  constructor(
    readonly code: AudioProblem,
    options?: ErrorOptions,
  ) {
    super(code, options);
    this.name = 'AudioError';
  }
}

/** The browser-facing audio API. Failures reject with AudioError; aborts with an AbortError. */
export interface AudioEngine {
  /** Longest clip accepted, in seconds. Recording stops by itself at this length. */
  readonly maxSeconds: number;
  /**
   * Call straight from a tap, before work that ends in play(): phones refuse to start sound later than that.
   * Never fails.
   */
  unlock(): void;
  /** Loads the parts that are otherwise fetched at first use. Never fails. */
  prepare(): Promise<void>;
  /**
   * `level` gets the loudness (0 to 1) and the seconds recorded so far, about 20+ times a second.
   * `limit` fires when the recording ended by itself: at maxSeconds, or because the microphone was lost.
   */
  startRecording(on: { level(level: number, seconds: number): void; limit(): void }): Promise<void>;
  /** Ends the recording and releases the microphone. */
  stopRecording(): Promise<Clip>;
  loadFile(file: File): Promise<Clip>;
  /** Applies the settings off the main thread. `progress` gets 0 to 1. */
  render(clip: Clip, settings: VoiceSettings, options?: { signal?: AbortSignal; progress?(done: number): void }): Promise<Clip>;
  export(clip: Clip, format: ExportFormat): Promise<Blob>;
  /** Plays a clip, stopping any other. `ended` fires only when it finishes by itself. */
  play(clip: Clip, on: { ended(): void; time?(seconds: number): void }, fromSeconds?: number): Promise<void>;
  stopPlaying(): void;
  /** Speaks the microphone back through the effect while running. */
  startLive(settings: VoiceSettings, on: { level(level: number): void; ended(): void }): Promise<void>;
  setLiveSettings(settings: VoiceSettings): void;
  stopLive(): Promise<void>;
}
