// Makes a simple voice of a known pitch, and measures the pitch of a sound.

/** An "ah" at `hz`: a pulse per vocal cord beat, through four mouth resonances. */
export function voice(hz, seconds, rate) {
  const out = new Float32Array(Math.round(seconds * rate));
  let phase = 0;
  for (let i = 0; i < out.length; i++) {
    phase += hz / rate;
    if (phase >= 1) {
      phase -= 1;
      out[i] = 1;
    }
  }
  for (const [centre, width] of [[700, 90], [1220, 110], [2600, 160], [3500, 200]]) {
    const r = Math.exp((-Math.PI * width) / rate);
    const a = 2 * r * Math.cos((2 * Math.PI * centre) / rate);
    let y1 = 0;
    let y2 = 0;
    for (let i = 0; i < out.length; i++) {
      const y = (1 - r) * out[i] + a * y1 - r * r * y2;
      y2 = y1;
      y1 = y;
      out[i] = y;
    }
  }
  const peak = out.reduce((most, s) => Math.max(most, Math.abs(s)), 0);
  return out.map((s) => (s / peak) * 0.6);
}

/** The typical pitch in Hz between 60 and 500, by autocorrelation. */
export function pitchOf({ samples, sampleRate }) {
  const size = Math.round(sampleRate * 0.05);
  const from = Math.floor(sampleRate / 500);
  const to = Math.ceil(sampleRate / 60);
  const found = [];
  for (let start = Math.round(sampleRate * 0.5); start + size + to < samples.length && found.length < 15; start += Math.round(sampleRate * 0.13)) {
    const scores = [];
    for (let lag = from; lag <= to; lag++) {
      let both = 0;
      let a = 0;
      let b = 0;
      for (let i = start; i < start + size; i++) {
        both += samples[i] * samples[i + lag];
        a += samples[i] ** 2;
        b += samples[i + lag] ** 2;
      }
      scores.push(both / Math.sqrt(a * b + 1e-12));
    }
    const best = Math.max(...scores);
    if (best < 0.5) continue;
    // The first strong peak, since twice the period matches just as well.
    let k = scores.findIndex((s, i) => s > best * 0.93 && s >= (scores[i - 1] ?? 0) && s >= (scores[i + 1] ?? 0));
    if (k < 0) k = scores.indexOf(best);
    found.push(sampleRate / (from + k));
  }
  assertFound(found);
  return found.sort((x, y) => x - y)[found.length >> 1];
}

function assertFound(found) {
  if (!found.length) throw new Error('no steady pitch found');
}

export function rms(samples) {
  return Math.sqrt(samples.reduce((sum, s) => sum + s * s, 0) / samples.length);
}

export function writeWav(samples, rate) {
  const out = Buffer.alloc(44 + samples.length * 2);
  out.write('RIFF', 0);
  out.writeUInt32LE(36 + samples.length * 2, 4);
  out.write('WAVEfmt ', 8);
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20);
  out.writeUInt16LE(1, 22);
  out.writeUInt32LE(rate, 24);
  out.writeUInt32LE(rate * 2, 28);
  out.writeUInt16LE(2, 32);
  out.writeUInt16LE(16, 34);
  out.write('data', 36);
  out.writeUInt32LE(samples.length * 2, 40);
  samples.forEach((s, i) => out.writeInt16LE(Math.round(s * 32767), 44 + i * 2));
  return out;
}

/** Reads the plain 16-bit mono WAV files that the app writes. */
export function readWav(bytes) {
  if (bytes.toString('latin1', 0, 4) !== 'RIFF' || bytes.toString('latin1', 36, 40) !== 'data') throw new Error('not a plain WAV');
  if (bytes.readUInt16LE(22) !== 1 || bytes.readUInt16LE(34) !== 16) throw new Error('not 16-bit mono');
  const sampleRate = bytes.readUInt32LE(24);
  const samples = new Float32Array(bytes.readUInt32LE(40) / 2);
  for (let i = 0; i < samples.length; i++) samples[i] = bytes.readInt16LE(44 + i * 2) / 32768;
  return { sampleRate, samples, seconds: samples.length / sampleRate };
}
