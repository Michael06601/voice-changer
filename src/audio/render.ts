import type { VoiceSettings } from '../types.ts';
import { tailSeconds, VoiceChain } from './chain.ts';

const BLOCK = 4096;

/** Applies the effect to a whole recording. The result starts in step with the input and includes the tail. */
export function renderVoice(
  samples: Float32Array,
  sampleRate: number,
  settings: VoiceSettings,
  progress?: (done: number) => void,
): Float32Array<ArrayBuffer> {
  if (samples.length === 0) {
    progress?.(1);
    return new Float32Array(0);
  }
  const chain = new VoiceChain(sampleRate, settings);
  const { latency } = chain;
  const tail = Math.ceil(tailSeconds(settings) * sampleRate);
  const result = new Float32Array(samples.length + tail);
  const total = result.length + latency;
  const input = new Float32Array(BLOCK);
  const output = new Float32Array(BLOCK);
  let reported = 0;
  for (let at = 0; at < total; at += BLOCK) {
    const size = Math.min(BLOCK, total - at);
    const piece = samples.subarray(Math.min(at, samples.length), Math.min(at + size, samples.length));
    input.set(piece);
    input.fill(0, piece.length);
    chain.process(input, output);
    const skip = Math.max(0, latency - at);
    if (skip < size) result.set(output.subarray(skip, size), at + skip - latency);
    const done = (at + size) / total;
    if (done - reported >= 0.01 || done === 1) progress?.((reported = done));
  }
  // The tail is cut at a very low level; fading it makes sure the end is silent.
  const fade = Math.min(tail, Math.round(sampleRate * 0.1));
  for (let i = 0; i < fade; i++) result[result.length - 1 - i]! *= i / fade;
  return result;
}
