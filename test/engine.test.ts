import { expect, it, vi } from 'vitest';
import { createEngine } from '../src/audio/engine';

it('touches nothing until used, then says what is missing', async () => {
  const opened = vi.fn();
  vi.stubGlobal('AudioContext', opened);
  vi.stubGlobal('navigator', {}); // as on a plain http page
  const engine = createEngine();
  const on = { level() {}, limit() {}, ended() {} };
  await expect(engine.startRecording(on)).rejects.toMatchObject({ code: 'unsupported' });
  await expect(engine.stopRecording()).rejects.toMatchObject({ code: 'empty' });
  await expect(engine.play({ samples: new Float32Array(0), sampleRate: 48000 }, on)).rejects.toMatchObject({ code: 'empty' });
  engine.stopPlaying();
  await engine.stopLive();
  expect(opened).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});
