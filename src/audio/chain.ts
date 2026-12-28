/** The whole voice effect: mono, any block size, a fixed delay, and no allocation while it runs. */
import type { VoiceSettings } from '../types.ts';
import {
  Chorus,
  Distortion,
  Echo,
  ECHO_SECONDS,
  echoFeedback,
  Limiter,
  Phone,
  Reverb,
  reverbSeconds,
  Volume,
  Warble,
} from './dsp/effects.ts';
import { VoiceShifter } from './dsp/shifter.ts';

const within = (value: number, low: number, high: number, fallback: number): number =>
  Number.isFinite(value) ? Math.min(high, Math.max(low, value)) : fallback;
const part = (value: number): number => within(value, 0, 1, 0);

export class VoiceChain {
  /** Samples between a sound going in and coming out. */
  readonly latency: number;

  private readonly shape = { pitch: 0, formant: 0, robot: 0, whisper: 0 };
  private readonly shifter: VoiceShifter;
  private readonly warble: Warble;
  private readonly distortion: Distortion;
  private readonly chorus: Chorus;
  private readonly phone: Phone;
  private readonly echo: Echo;
  private readonly reverb: Reverb;
  private readonly volume: Volume;
  private readonly limiter: Limiter;

  // Everything runs in hops of about 5 ms, which is what makes the block size irrelevant.
  private readonly input: Float32Array;
  private readonly output: Float32Array;
  private filled = 0;

  constructor(sampleRate: number, settings: VoiceSettings) {
    this.shifter = new VoiceShifter(sampleRate, this.shapeOf(settings));
    const hop = this.shifter.hop;
    this.warble = new Warble(sampleRate, hop, part(settings.warble));
    this.distortion = new Distortion(sampleRate, hop, part(settings.distortion));
    this.chorus = new Chorus(sampleRate, hop, part(settings.chorus));
    this.phone = new Phone(sampleRate, hop, part(settings.phone));
    this.echo = new Echo(sampleRate, hop, part(settings.echo));
    this.reverb = new Reverb(sampleRate, hop, part(settings.reverb));
    this.volume = new Volume(sampleRate, hop, within(settings.volume, 0, 2, 1));
    this.limiter = new Limiter(sampleRate);
    this.input = new Float32Array(hop);
    this.output = new Float32Array(hop);
    this.latency = this.shifter.latency + this.limiter.latency;
  }

  setSettings(settings: VoiceSettings): void {
    this.shifter.set(this.shapeOf(settings));
    this.warble.set(part(settings.warble));
    this.distortion.set(part(settings.distortion));
    this.chorus.set(part(settings.chorus));
    this.phone.set(part(settings.phone));
    this.echo.set(part(settings.echo));
    this.reverb.set(part(settings.reverb));
    this.volume.set(within(settings.volume, 0, 2, 1));
  }

  process(input: Float32Array, output: Float32Array): void {
    const hop = this.input.length;
    for (let i = 0; i < input.length; i++) {
      const v = input[i]!;
      // Broken samples become silence; the comparison is also false for NaN.
      this.input[this.filled++] = Math.abs(v) <= 8 ? v : 0;
      if (this.filled === hop) {
        this.filled = 0;
        this.runHop();
      }
      output[i] = this.output[this.filled]!;
    }
  }

  private runHop(): void {
    const x = this.output;
    this.shifter.process(this.input, x);
    this.warble.process(x);
    this.distortion.process(x);
    this.chorus.process(x);
    this.phone.process(x);
    this.echo.process(x);
    this.reverb.process(x);
    this.volume.process(x);
    this.limiter.process(x);
  }

  private shapeOf(settings: VoiceSettings): typeof this.shape {
    const { shape } = this;
    shape.pitch = within(settings.pitch, -12, 12, 0);
    shape.formant = within(settings.formant, -12, 12, 0);
    shape.robot = part(settings.robot);
    shape.whisper = part(settings.whisper);
    return shape;
  }
}

/** Seconds the echo and reverb keep ringing after the voice stops, down to about -50 dB. */
export function tailSeconds(settings: VoiceSettings): number {
  const echo = part(settings.echo);
  const reverb = part(settings.reverb);
  const quiet = Math.log(10 ** (-50 / 20));
  const repeats = echo > 0 ? Math.max(1, Math.ceil((quiet - Math.log(0.65 * echo)) / Math.log(echoFeedback(echo))) + 1) : 0;
  const a = repeats * ECHO_SECONDS;
  const b = reverb > 0 ? reverbSeconds(reverb) * (50 / 60) : 0;
  // One feeds the other, so together they last a little longer than the longer one.
  return Math.max(a, b) + 0.3 * Math.min(a, b) + (part(settings.chorus) > 0 ? 0.05 : 0);
}
