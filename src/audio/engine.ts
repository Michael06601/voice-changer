import { AudioError } from '../types';
import type { AudioEngine, AudioProblem, Clip, ExportFormat, VoiceSettings } from '../types';
import liveUrl from './live.worklet.ts?worker&url';
import recordUrl from './record.worklet.ts?worker&url';
import type { Job, Reply } from './render.worker';

const MAX_SECONDS = 300;
/** Five minutes of phone video can be this big; more would not fit in a phone's memory. */
const MAX_FILE_BYTES = 600 * 1024 * 1024;
const FILE_RATE = 48000;
const IDLE_MS = 5000;

// Echo cancelling makes phones switch to call-quality sound, and nothing plays while recording.
const RECORD_MIC: MediaTrackConstraints = {
  channelCount: { ideal: 1 },
  echoCancellation: false,
  noiseSuppression: true,
  autoGainControl: true,
};

// Live, the speakers feed back into the microphone and would howl without echo cancelling.
// Automatic gain would push that loop further, so it is off.
const LIVE_MIC: MediaTrackConstraints = {
  channelCount: { ideal: 1 },
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: false,
};

const aborted = () => new DOMException('Stopped', 'AbortError');
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Gives a failure the shape the UI knows. A browser's own AbortError is no exception, since it
 * stands for real failures such as a worklet that did not load.
 */
function problem(error: unknown): AudioError {
  return error instanceof AudioError ? error : new AudioError('failed', { cause: error });
}

/** Places a signal's RMS on a 0 to 1 scale that follows hearing: -60 dB is 0, full scale is 1. */
function loudness(rms: number): number {
  return rms > 0 ? Math.min(1, Math.max(0, 1 + (20 * Math.log10(rms)) / 60)) : 0;
}

/** Whichever of recording, playing and live is going on; there is one at most. */
interface Activity {
  /** Ends it without telling anyone, because something else takes over. */
  stop(): void;
}

/** The AudioContext that everything shares, opened at first use. */
class Sound {
  private context: AudioContext | undefined;
  private modules = new Map<string, Promise<void>>();
  private active: Activity | undefined;
  private idle: ReturnType<typeof setTimeout> | undefined;
  private held: { clip: Clip; buffer: AudioBuffer } | undefined;

  /** Stops whatever is going on and makes `next` the current activity. */
  take(next: Activity): void {
    clearTimeout(this.idle);
    const previous = this.active;
    this.active = next;
    previous?.stop();
  }

  release(activity: Activity): void {
    if (this.active !== activity) return;
    this.active = undefined;
    this.rest();
  }

  /** Starts sound during a tap, for something that plays a moment later. */
  unlock(): void {
    if (this.active) return;
    try {
      this.open('playback');
      this.rest();
    } catch {
      // Playing will report it.
    }
  }

  /** The clip in the form that plays. Kept, since a long one takes tens of megabytes at every seek. */
  buffer(context: AudioContext, clip: Clip): AudioBuffer {
    if (this.held?.clip !== clip) {
      this.held = undefined;
      const buffer = context.createBuffer(1, clip.samples.length, clip.sampleRate);
      buffer.copyToChannel(clip.samples, 0);
      this.held = { clip, buffer };
    }
    return this.held.buffer;
  }

  private rest(): void {
    // A running context keeps the sound hardware on and laptops awake.
    clearTimeout(this.idle);
    this.idle = setTimeout(() => void this.context?.suspend().catch(() => {}), IDLE_MS);
  }

  stop(): void {
    this.active?.stop();
  }

  /**
   * Must be called straight from the user's tap: browsers refuse to start sound any later than that.
   * `use` tells iPhones to play even when silenced, or to allow the microphone.
   */
  open(use: 'playback' | 'play-and-record'): AudioContext {
    if (typeof AudioContext === 'undefined') throw new AudioError('unsupported');
    const session = (navigator as { audioSession?: { type: string } }).audioSession;
    if (session) session.type = use;
    if (!this.context || this.context.state === 'closed') this.create();
    const context = this.context!;
    context.resume().catch(() => {});
    return context;
  }

  /** Waits until sound really runs, since resume() may never settle when the browser is unwilling. */
  async running(context: AudioContext): Promise<void> {
    if (context.state === 'running') return;
    await Promise.race([context.resume(), wait(3000)]);
    if ((context.state as string) !== 'running') throw new AudioError('failed');
  }

  load(context: AudioContext, url: string): Promise<void> {
    let module = this.modules.get(url);
    if (!module) {
      module = context.audioWorklet.addModule(url);
      this.modules.set(url, module);
      // Forgotten on failure, so that the next attempt tries again.
      module.catch(() => this.modules.delete(url));
    }
    return module;
  }

  /** Swaps in a context at another rate, for browsers that cannot convert the microphone's. */
  replace(sampleRate: number): AudioContext {
    void this.context?.close().catch(() => {});
    this.create(sampleRate);
    return this.context!;
  }

  private create(sampleRate?: number): void {
    const first = !this.context;
    const context = new AudioContext({ latencyHint: 'interactive', sampleRate });
    this.context = context;
    this.modules = new Map();
    // A phone call or a switch to another app pauses the sound; pick up again afterwards.
    context.addEventListener('statechange', () => this.revive());
    if (first) document.addEventListener('visibilitychange', () => this.revive());
  }

  private revive(): void {
    const state = this.context?.state;
    if (this.active && !document.hidden && state !== 'running' && state !== 'closed') {
      this.context?.resume().catch(() => {});
    }
  }
}

function micProblem(error: unknown): AudioError {
  const name = error instanceof Error || error instanceof DOMException ? error.name : '';
  const code =
    name === 'NotAllowedError' || name === 'SecurityError'
      ? 'mic-denied'
      : name === 'NotFoundError' || name === 'OverconstrainedError'
        ? 'mic-missing'
        : name === 'NotReadableError' || name === 'AbortError'
          ? 'mic-busy'
          : 'failed';
  return new AudioError(code, { cause: error });
}

interface MicOptions {
  constraints: MediaTrackConstraints;
  url: string;
  processor: string;
  /** Read once the microphone is open, as it may change while waiting for permission. */
  processorOptions?(): unknown;
  message(data: unknown): void;
  /** The microphone was unplugged, or the processing crashed. */
  lost(): void;
}

/** The microphone connected to a worklet. */
class Mic {
  node: AudioWorkletNode | undefined;
  private context: AudioContext;
  private stream: MediaStream | undefined;
  private source: MediaStreamAudioSourceNode | undefined;
  private closed = false;
  private opened = false;
  private cancel!: (reason: unknown) => void;
  private readonly cancelled = new Promise<never>((_, reject) => (this.cancel = reject));

  constructor(
    private readonly sound: Sound,
    private readonly options: MicOptions,
  ) {
    if (!navigator.mediaDevices?.getUserMedia) throw new AudioError('unsupported');
    this.context = sound.open('play-and-record');
    if (!this.context.audioWorklet) throw new AudioError('unsupported');
    this.cancelled.catch(() => {});
  }

  /** Resolves when sound flows. Rejects with an AbortError if closed before that. */
  async open(): Promise<void> {
    const connected = this.connect().catch((error: unknown) => {
      throw problem(error);
    });
    try {
      // The race lets go at once when closed, even while the permission question is still showing.
      await Promise.race([connected, this.cancelled]);
      this.opened = true;
    } catch (error) {
      this.close();
      throw error;
    }
  }

  /** Whether the worklet can still answer. */
  get live(): boolean {
    return !this.closed && !!this.node && this.context.state === 'running';
  }

  close(reason: unknown = aborted()): void {
    if (this.closed) return;
    this.closed = true;
    this.cancel(reason);
    this.stream?.getTracks().forEach((track) => track.stop());
    this.source?.disconnect();
    if (this.node) {
      this.node.port.onmessage = null;
      this.node.port.postMessage(null);
      this.node.disconnect();
    }
  }

  /** The sound stopped by itself: before it was open that is an error, later it is news. */
  private lose(code: AudioProblem): void {
    if (this.closed) return;
    if (this.opened) this.options.lost();
    else this.close(new AudioError(code));
  }

  private async connect(): Promise<void> {
    const { constraints, url, processor, processorOptions, message } = this.options;
    // Fetched while the permission question shows; a failure is met further down.
    this.sound.load(this.context, url).catch(() => {});

    const stream = await navigator.mediaDevices.getUserMedia({ audio: constraints }).catch((error: unknown) => {
      throw micProblem(error);
    });
    this.stream = stream;
    if (this.closed) {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }
    const track = stream.getAudioTracks()[0];
    track.addEventListener('ended', () => this.lose('mic-missing'));

    let source: MediaStreamAudioSourceNode;
    try {
      source = this.context.createMediaStreamSource(stream);
    } catch (error) {
      // Some Firefox versions refuse a microphone whose rate differs from the context's.
      const rate = track.getSettings().sampleRate;
      if (!rate || rate === this.context.sampleRate) throw error;
      this.context = this.sound.replace(rate);
      source = this.context.createMediaStreamSource(stream);
    }
    this.source = source;

    await this.sound.running(this.context);
    await this.sound.load(this.context, url);
    if (this.closed) return;

    const node = new AudioWorkletNode(this.context, processor, {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [1],
      // Makes the browser mix a stereo microphone down to one channel.
      channelCount: 1,
      channelCountMode: 'explicit',
      processorOptions: processorOptions?.(),
    });
    this.node = node;
    const flowing = new Promise<void>((resolve) => {
      node.port.onmessage = (event) => {
        resolve();
        message(event.data);
      };
    });
    node.addEventListener('processorerror', () => this.lose('failed'));
    // The recorder outputs silence, but Safari runs only nodes that lead to the speakers.
    source.connect(node).connect(this.context.destination);
    // Sound hardware can take half a second to start; saying "recording" sooner would lose words.
    await Promise.race([flowing, wait(2000)]);
  }
}

class Recording implements Activity {
  private readonly mic: Mic;
  private readonly sampleRate: () => number;
  private chunks: Float32Array[] = [];
  private length = 0;
  private full = false;
  private flushed: (() => void) | undefined;
  private finishing: Promise<void> | undefined;
  private clip: Promise<Clip> | undefined;

  constructor(
    private readonly sound: Sound,
    private readonly on: { level(level: number, seconds: number): void; limit(): void },
  ) {
    this.mic = new Mic(sound, {
      constraints: RECORD_MIC,
      url: recordUrl,
      processor: 'recorder',
      message: (data) => this.receive(data as Float32Array | null),
      lost: () => this.endEarly(),
    });
    this.sampleRate = () => this.mic.node?.context.sampleRate ?? 0;
  }

  async open(): Promise<void> {
    try {
      await this.mic.open();
    } catch (error) {
      this.sound.release(this);
      throw error;
    }
  }

  stop(): void {
    void this.finish();
  }

  collect(): Promise<Clip> {
    return (this.clip ??= this.finish().then(() => this.join()));
  }

  private receive(chunk: Float32Array | null): void {
    if (!chunk) {
      this.flushed?.();
      return;
    }
    if (this.full) return;
    this.chunks.push(chunk);
    this.length += chunk.length;
    let power = 0;
    for (const sample of chunk) power += sample * sample;
    if (!this.finishing) this.on.level(loudness(Math.sqrt(power / chunk.length)), this.length / this.sampleRate());
    if (this.length >= MAX_SECONDS * this.sampleRate()) {
      this.full = true;
      this.endEarly();
    }
  }

  /** The length limit or a lost microphone: what was recorded stays, waiting to be collected. */
  private endEarly(): void {
    if (this.finishing) return;
    void this.finish().then(() => this.on.limit());
  }

  /** Fetches what the worklet still holds and lets go of the microphone. */
  private finish(): Promise<void> {
    return (this.finishing ??= (async () => {
      if (this.mic.live) {
        const rest = new Promise<void>((resolve) => (this.flushed = resolve));
        this.mic.node!.port.postMessage(null);
        await Promise.race([rest, wait(300)]);
      }
      this.mic.close();
      this.sound.release(this);
    })());
  }

  private join(): Clip {
    const sampleRate = this.sampleRate();
    const samples = new Float32Array(Math.min(this.length, MAX_SECONDS * sampleRate));
    let at = 0;
    for (const chunk of this.chunks) {
      samples.set(chunk.subarray(0, samples.length - at), at);
      at += chunk.length;
      if (at >= samples.length) break;
    }
    this.chunks = [];
    // A switched-off microphone delivers perfect silence.
    if (!samples.some((sample) => sample !== 0)) throw new AudioError('empty');
    return { samples, sampleRate };
  }
}

class Live implements Activity {
  private readonly mic: Mic;

  constructor(
    private readonly sound: Sound,
    private settings: VoiceSettings,
    on: { level(level: number): void; ended(): void },
  ) {
    this.mic = new Mic(sound, {
      constraints: LIVE_MIC,
      url: liveUrl,
      processor: 'live-voice',
      processorOptions: () => ({ ...this.settings }),
      message: (rms) => on.level(loudness(rms as number)),
      lost: () => {
        this.stop();
        on.ended();
      },
    });
  }

  async open(): Promise<void> {
    try {
      await this.mic.open();
    } catch (error) {
      this.sound.release(this);
      throw error;
    }
  }

  set(settings: VoiceSettings): void {
    this.settings = settings;
    this.mic.node?.port.postMessage({ ...settings });
  }

  stop(): void {
    this.mic.close();
    this.sound.release(this);
  }
}

class Playing implements Activity {
  private readonly context: AudioContext;
  private source: AudioBufferSourceNode | undefined;
  private gain: GainNode | undefined;
  private stopped = false;

  constructor(
    private readonly sound: Sound,
    private readonly clip: Clip,
    private readonly on: { ended(): void; time?(seconds: number): void },
  ) {
    this.context = sound.open('playback');
  }

  async start(fromSeconds: number): Promise<void> {
    try {
      const { context, clip } = this;
      const buffer = this.sound.buffer(context, clip);
      await this.sound.running(context);
      if (this.stopped) throw aborted();

      const from = Math.min(Math.max(fromSeconds || 0, 0), buffer.duration);
      const source = (this.source = context.createBufferSource());
      this.gain = context.createGain();
      source.buffer = buffer;
      source.connect(this.gain).connect(context.destination);
      source.onended = () => {
        this.gain?.disconnect();
        if (this.stopped) return;
        this.stop();
        this.on.ended();
      };
      const began = context.currentTime;
      source.start(began, from);

      const tick = () => {
        if (this.stopped) return;
        this.on.time?.(Math.min(from + (context.currentTime - began), buffer.duration));
        requestAnimationFrame(tick);
      };
      if (this.on.time) tick();
    } catch (error) {
      const failure = this.stopped ? aborted() : problem(error);
      this.stop();
      throw failure;
    }
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    if (this.source && this.gain) {
      // A short fade, since cutting a wave off clicks.
      const now = this.context.currentTime;
      this.gain.gain.setTargetAtTime(0, now, 0.005);
      this.source.stop(now + 0.03);
    }
    this.sound.release(this);
  }
}

/** One finished worker is kept, so that the next job need not wait for a new one to load. */
let spare: Worker | undefined;

/** Runs one job in a worker of its own. Aborting kills the worker, which really stops the work. */
function runJob(job: Job, signal?: AbortSignal, progress?: (done: number) => void): Promise<Reply> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(aborted());
    const worker = spare ?? new Worker(new URL('./render.worker.ts', import.meta.url), { type: 'module' });
    spare = undefined;

    const finish = (healthy: boolean) => {
      worker.onmessage = worker.onerror = worker.onmessageerror = null;
      signal?.removeEventListener('abort', abort);
      if (healthy && !spare) spare = worker;
      else worker.terminate();
    };
    const fail = (cause: unknown) => {
      finish(false);
      reject(new AudioError('failed', { cause }));
    };
    const abort = () => {
      finish(false);
      reject(aborted());
    };

    signal?.addEventListener('abort', abort);
    worker.onerror = (event) => {
      event.preventDefault();
      fail(event.message);
    };
    worker.onmessageerror = fail;
    worker.onmessage = (event: MessageEvent<Reply>) => {
      const reply = event.data;
      if (reply.kind === 'progress') progress?.(reply.done);
      else if (reply.kind === 'error') fail(reply.message);
      else {
        finish(true);
        resolve(reply);
      }
    };
    try {
      // Not transferred: the caller keeps its samples, the worker gets a copy.
      worker.postMessage(job);
    } catch (error) {
      fail(error);
    }
  });
}

/** Asks the browser for a file's length without decoding it; undefined when it cannot tell. */
function probeSeconds(file: File): Promise<number | undefined> {
  return new Promise((resolve) => {
    const video = document.createElement('video');
    const url = URL.createObjectURL(file);
    const done = () => {
      clearTimeout(timer);
      const seconds = video.duration;
      video.onloadedmetadata = video.onerror = null;
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(url);
      resolve(Number.isFinite(seconds) ? seconds : undefined);
    };
    const timer = setTimeout(done, 3000);
    video.onloadedmetadata = video.onerror = done;
    video.preload = 'metadata';
    video.src = url;
  });
}

async function loadFile(file: File): Promise<Clip> {
  if (typeof OfflineAudioContext === 'undefined') throw new AudioError('unsupported');
  if (file.size === 0) throw new AudioError('empty');
  if (file.size > MAX_FILE_BYTES) throw new AudioError('file-too-big');
  // A long podcast is a small file but fills gigabytes once decoded, so its length is checked first.
  // The browser's figure can be a rough guess, hence the margin; the real length is checked below.
  const seconds = await probeSeconds(file);
  if (seconds !== undefined && seconds > MAX_SECONDS * 1.1) throw new AudioError('file-too-long');

  let decoded: AudioBuffer;
  try {
    // An offline context decodes without a tap from the user and without touching the speakers.
    decoded = await new OfflineAudioContext(1, 1, FILE_RATE).decodeAudioData(await file.arrayBuffer());
  } catch (cause) {
    throw new AudioError('bad-file', { cause });
  }
  if (decoded.length === 0) throw new AudioError('empty');
  // MP3 pads its ends, so a clip of the full length comes back slightly longer; that bit is cut off.
  if (decoded.duration > MAX_SECONDS + 1) throw new AudioError('file-too-long');

  const channels = decoded.numberOfChannels;
  const samples = new Float32Array(Math.min(decoded.length, MAX_SECONDS * decoded.sampleRate));
  for (let channel = 0; channel < channels; channel++) {
    const data = decoded.getChannelData(channel);
    for (let i = 0; i < samples.length; i++) samples[i] += data[i] / channels;
  }
  return { samples, sampleRate: decoded.sampleRate };
}

function needSound(clip: Clip): void {
  if (clip.samples.length === 0) throw new AudioError('empty');
}

export function createEngine(): AudioEngine {
  const sound = new Sound();
  let recording: Recording | undefined;
  let live: Live | undefined;
  let playing: Playing | undefined;

  return {
    maxSeconds: MAX_SECONDS,

    unlock: () => sound.unlock(),

    async prepare() {
      await Promise.allSettled([runJob({ kind: 'prepare' }), fetch(liveUrl), fetch(recordUrl)]);
    },

    async startRecording(on) {
      const next = new Recording(sound, on);
      sound.take(next);
      recording = next;
      try {
        await next.open();
      } catch (error) {
        if (recording === next) recording = undefined;
        throw error;
      }
    },

    async stopRecording() {
      const current = recording;
      if (!current) throw new AudioError('empty');
      try {
        return await current.collect();
      } finally {
        if (recording === current) recording = undefined;
      }
    },

    loadFile,

    async render(clip, settings, { signal, progress } = {}) {
      needSound(clip);
      const { samples, sampleRate } = clip;
      const reply = await runJob({ kind: 'render', samples, sampleRate, settings: { ...settings } }, signal, progress);
      if (reply.kind !== 'rendered') throw new AudioError('failed');
      return { samples: reply.samples, sampleRate };
    },

    async export(clip, format: ExportFormat) {
      needSound(clip);
      const { samples, sampleRate } = clip;
      const reply = await runJob({ kind: 'export', samples, sampleRate, format });
      if (reply.kind !== 'exported') throw new AudioError('failed');
      return new Blob([reply.bytes], { type: format === 'wav' ? 'audio/wav' : 'audio/mpeg' });
    },

    async play(clip, on, fromSeconds = 0) {
      needSound(clip);
      const next = new Playing(sound, clip, on);
      sound.take(next);
      playing = next;
      await next.start(fromSeconds);
    },

    stopPlaying() {
      playing?.stop();
      playing = undefined;
    },

    async startLive(settings, on) {
      const next = new Live(sound, settings, on);
      sound.take(next);
      live = next;
      await next.open();
    },

    setLiveSettings(settings) {
      live?.set(settings);
    },

    async stopLive() {
      live?.stop();
      live = undefined;
    },
  };
}
