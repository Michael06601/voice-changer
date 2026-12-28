import type { VoiceSettings } from '../types';
import { VoiceChain } from './chain';

// The DOM typings leave out what exists only inside an AudioWorklet.
declare const sampleRate: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(
  name: string,
  processor: new (options: { processorOptions: VoiceSettings }) => AudioWorkletProcessor,
): void;

/** Runs the microphone through the effect. Takes new settings, or null to finish; sends the mic's RMS level. */
class LiveVoice extends AudioWorkletProcessor {
  private readonly chain: VoiceChain;
  private readonly silence = new Float32Array(128);
  private readonly interval = Math.ceil(sampleRate / 25);
  private stopped = false;
  private power = 0;
  private counted = 0;

  constructor(options: { processorOptions: VoiceSettings }) {
    super();
    this.chain = new VoiceChain(sampleRate, options.processorOptions);
    this.port.onmessage = (event: MessageEvent<VoiceSettings | null>) => {
      if (event.data) this.chain.setSettings(event.data);
      else this.stopped = true;
    };
  }

  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    if (this.stopped) return false;
    const output = outputs[0][0];
    // With no input the chain still runs, so that an echo can die away.
    const input = inputs[0][0] ?? this.silence.subarray(0, output.length);
    this.chain.process(input, output);

    for (let i = 0; i < input.length; i++) this.power += input[i] * input[i];
    this.counted += input.length;
    if (this.counted >= this.interval) {
      this.port.postMessage(Math.sqrt(this.power / this.counted));
      this.power = 0;
      this.counted = 0;
    }
    return true;
  }
}

registerProcessor('live-voice', LiveVoice);
