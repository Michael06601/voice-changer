// The DOM typings leave out what exists only inside an AudioWorklet.
declare const sampleRate: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, processor: new () => AudioWorkletProcessor): void;

/** Sends the microphone to the page in pieces of about 40 ms; on any message sends the rest, then null. */
class Recorder extends AudioWorkletProcessor {
  private readonly size = Math.ceil(sampleRate / 25);
  private chunk = new Float32Array(this.size);
  private filled = 0;
  /** The microphone's sound breaks once just after opening, so that moment is left out. */
  private skip = Math.ceil(sampleRate * 0.08);
  private stopped = false;

  constructor() {
    super();
    this.port.onmessage = () => {
      this.stopped = true;
      if (this.filled > 0) this.port.postMessage(this.chunk.slice(0, this.filled));
      this.port.postMessage(null);
    };
  }

  process(inputs: Float32Array[][]): boolean {
    if (this.stopped) return false;
    const input = inputs[0][0];
    if (!input) return true;
    if (this.skip > 0) {
      this.skip -= input.length;
      return true;
    }
    for (let at = 0; at < input.length; ) {
      const count = Math.min(input.length - at, this.size - this.filled);
      this.chunk.set(input.subarray(at, at + count), this.filled);
      this.filled += count;
      at += count;
      if (this.filled === this.size) {
        this.port.postMessage(this.chunk, [this.chunk.buffer]);
        this.chunk = new Float32Array(this.size);
        this.filled = 0;
      }
    }
    return true;
  }
}

registerProcessor('recorder', Recorder);
