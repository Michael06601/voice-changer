import { keepAwake } from './awake.ts';
import { PRESETS } from '../audio/presets.ts';
import { AudioError, type AudioEngine, type Clip, type ExportFormat, type VoiceSettings } from '../types.ts';
import { Meter } from './meter.ts';
import { buildSliders } from './sliders.ts';
import { clockTime, fileName, problemText, spokenLength, type Doing } from './text.ts';
import { Waveform } from './waveform.ts';

const REMEMBER = 'voice-changer:preset';
const SLIDER_PAUSE = 250;

const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const isAbort = (e: unknown) => (e as { name?: string } | null)?.name === 'AbortError';
const same = (a: VoiceSettings, b: VoiceSettings) =>
  (Object.keys(a) as (keyof VoiceSettings)[]).every((k) => a[k] === b[k]);

function remembered(): string | null {
  try {
    return localStorage.getItem(REMEMBER);
  } catch {
    return null;
  }
}

function remember(id: string): void {
  try {
    localStorage.setItem(REMEMBER, id);
  } catch {
    // Storage can be switched off; the app works without it.
  }
}

export function startApp(engine: AudioEngine): void {
  const first = PRESETS.find((p) => p.id === remembered()) ?? PRESETS[0];

  /** The last preset tapped, which Reset goes back to. */
  let base = first;
  let settings: VoiceSettings = { ...first.settings };
  let voiceId = first.id;

  let phase: 'idle' | 'starting' | 'recording' | 'stopping' | 'loading' = 'idle';
  let live: 'off' | 'starting' | 'on' | 'stopping' = 'off';
  let clip: Clip | null = null;
  let changed: Clip | null = null;
  let changedWith: VoiceSettings | null = null;
  let view: 'original' | 'changed' = 'changed';
  let playing = false;
  let position = 0;
  let saved = false;
  let exporting: ExportFormat | 'share' | null = null;
  /** What to do if the user agrees to replace the current recording. */
  let replaceWith: (() => void) | null = null;
  let leaving = false;

  let rendering: AbortController | null = null;
  let playWhenReady = false;
  let playNumber = 0;
  let sliderTimer = 0;
  let recorded = 0;
  /** The microphone question has been open for a while, so the button offers a way out. */
  let canCancel = false;
  let cancelled = false;
  let cancelTimer = 0;
  let exported: { clip: Clip; files: Map<ExportFormat, Blob> } | null = null;
  const urls = new Set<string>();

  const stage = el('stage');
  const status = el('status');
  const recordMeter = new Meter(el<HTMLCanvasElement>('record-meter'));
  const liveMeter = new Meter(el<HTMLCanvasElement>('live-meter'));
  const waveform = new Waveform(el<HTMLCanvasElement>('waveform'), {
    seek(seconds) {
      position = seconds;
      if (playing) void playShown(position);
      else showTime();
    },
    preview(seconds) {
      position = seconds;
      showTime();
    },
    toggle: () => togglePlay(),
  });

  const voiceName = () => PRESETS.find((p) => p.id === voiceId)?.name ?? 'Custom';
  const stale = () => !changed || !changedWith || !same(changedWith, settings);
  const shown = () => (view === 'original' ? clip : (changed ?? clip));
  const lengthOf = (c: Clip | null) => (c ? c.samples.length / c.sampleRate : 0);

  // ---- Showing things ----

  function say(text: string, kind: 'info' | 'problem' = 'info'): void {
    status.textContent = text;
    status.dataset.kind = kind;
    update();
  }

  function fail(error: unknown, doing: Doing): void {
    if (isAbort(error)) return;
    const code = error instanceof AudioError ? error.code : 'failed';
    if (code === 'failed') console.error(error);
    say(problemText(code, doing, engine.maxSeconds), 'problem');
    if (doing === 'live') {
      // Repeated beside the button, because the status line may be off screen on a phone.
      el('live-problem').textContent = status.textContent;
      el('live-problem').hidden = false;
    }
  }

  function showTime(): void {
    el('time').textContent = `${clockTime(position)} / ${clockTime(lengthOf(shown()))}`;
  }

  /** Hiding the focused button would drop keyboard users back at the top of the page. */
  function swapFocus(from: string, to: string): void {
    if (document.activeElement === el(from) || document.activeElement === document.body) el(to).focus({ preventScroll: true });
  }

  /** Not `disabled`, which would throw keyboard and screen reader users off the button. The actions check for themselves. */
  function turnOff(button: HTMLElement, off: boolean): void {
    button.setAttribute('aria-disabled', String(off));
  }

  function update(): void {
    const recording = phase === 'recording' || phase === 'stopping';
    const busyMic = phase !== 'idle' || live === 'starting' || live === 'stopping';
    const name = voiceName();
    const active = playing || (!!rendering && playWhenReady);

    stage.dataset.state = recording ? 'recording' : clip ? 'clip' : 'empty';
    stage.setAttribute('aria-busy', String(!!rendering || phase === 'loading' || !!exporting));
    el('empty').hidden = recording || !!clip;
    el('recording').hidden = !recording;
    el('player').hidden = recording || !clip;
    el('keep').hidden = recording || !clip || !!replaceWith;
    el('ask').hidden = !replaceWith;
    el('source-hint').hidden = recording || !!clip;

    const record = el<HTMLButtonElement>('record');
    record.hidden = recording;
    turnOff(record, busyMic && !(phase === 'starting' && canCancel));
    el('record-label').textContent = phase === 'starting' ? (canCancel ? 'Cancel' : 'Waiting…') : clip ? 'Record again' : 'Record';
    el('stop-record').hidden = !recording;
    turnOff(el('stop-record'), phase === 'stopping');
    const choose = el<HTMLButtonElement>('choose');
    choose.hidden = recording;
    turnOff(choose, busyMic);
    choose.textContent = phase === 'loading' ? 'Opening…' : clip ? 'Choose another file' : 'Choose a sound file';

    const play = el('play');
    play.classList.toggle('on', active);
    play.setAttribute('aria-label', active ? 'Pause' : 'Play');
    el('view-original').setAttribute('aria-pressed', String(view === 'original'));
    el('view-changed').setAttribute('aria-pressed', String(view === 'changed'));
    el('progress').hidden = !rendering;

    const keepable = canKeep();
    for (const [id, format, words] of [
      ['download-mp3', 'mp3', 'Download MP3'],
      ['download-wav', 'wav', 'Download WAV'],
      ['share', 'share', 'Share'],
    ] as const) {
      const button = el<HTMLButtonElement>(id);
      turnOff(button, !keepable);
      button.textContent = exporting === format ? 'Preparing…' : words;
    }

    for (const button of el('presets').children) {
      button.setAttribute('aria-pressed', String((button as HTMLElement).dataset.id === voiceId));
    }
    el('voice-name').textContent = name;
    const reset = el<HTMLButtonElement>('reset');
    turnOff(reset, same(settings, base.settings));
    reset.textContent = `Reset to ${base.name}`;

    const liveButton = el<HTMLButtonElement>('live');
    turnOff(liveButton, (live === 'starting' && !canCancel) || live === 'stopping' || (phase !== 'idle' && phase !== 'recording'));
    liveButton.textContent = live === 'starting' ? (canCancel ? 'Cancel' : 'Starting…') : live === 'on' || live === 'stopping' ? 'Stop live' : 'Start live';
    el('live-meter').hidden = live !== 'on';
    el('live-section').classList.toggle('on', live === 'on');
    el('live-note').textContent =
      live === 'on' ? `Voice: ${name}. Pick another at any time.` : `Hear yourself changed as you speak. Voice: ${name}.`;

    keepAwake(phase === 'recording' || live === 'on');
    waveform.show(shown());
    waveform.follow(position);
    showTime();
    updateDock();
  }

  // ---- Dock ----

  const inView = new Map<Element, boolean>();
  const watcher = new IntersectionObserver((entries) => {
    for (const entry of entries) inView.set(entry.target, entry.isIntersecting);
    updateDock();
  });
  for (const id of ['play', 'live', 'stop-record']) watcher.observe(el(id));

  function updateDock(): void {
    const away = (id: string) => inView.get(el(id)) === false;
    const kind =
      live === 'on' ? (away('live') ? 'live' : null)
      : phase === 'recording' ? (away('stop-record') ? 'record' : null)
      : clip && phase === 'idle' && live === 'off' && away('play') ? 'play'
      : null;
    el('dock').hidden = !kind;
    if (!kind) return;
    el('dock').dataset.kind = kind;
    el('dock-text').textContent = kind === 'live' ? `Live: ${voiceName()}` : kind === 'record' ? 'Recording' : status.textContent;
    el('dock-button').textContent =
      kind === 'live' ? 'Stop live' : kind === 'record' ? 'Stop' : playing || (rendering && playWhenReady) ? 'Pause' : 'Play';
  }

  // ---- Playing ----

  function stopPlayback(): void {
    playNumber++;
    playWhenReady = false;
    if (playing) engine.stopPlaying();
    playing = false;
  }

  async function playShown(from: number): Promise<void> {
    if (!clip || phase !== 'idle' || live === 'starting' || live === 'stopping') return;
    if (live === 'on') await endLive(false);
    if (view === 'changed' && stale()) return renderVoice(true);
    const sound = shown()!;
    // Starting at the very end would finish at once, which looks like a dead button.
    position = from >= lengthOf(sound) - 0.05 ? 0 : from;
    const number = ++playNumber;
    playing = true;
    say(view === 'original' ? 'Playing the original.' : `Playing: ${voiceName()}.`);
    try {
      await engine.play(
        sound,
        {
          ended() {
            if (number !== playNumber) return;
            playing = false;
            position = 0;
            if (rendering) update();
            else say(view === 'original' ? 'That was the original.' : `That was ${voiceName()}. Download it, or try another voice.`);
          },
          time(seconds) {
            if (number !== playNumber) return;
            position = seconds;
            waveform.follow(seconds);
            showTime();
          },
        },
        position,
      );
      // Stopped while the sound was still being set up.
      if (number !== playNumber && !playing) engine.stopPlaying();
    } catch (error) {
      if (number !== playNumber) return;
      playing = false;
      fail(error, 'play');
      update();
    }
  }

  function togglePlay(): void {
    if (playing || (rendering && playWhenReady)) {
      stopPlayback();
      say(rendering ? `Making ${voiceName()}…` : 'Paused.');
    } else if (rendering && view === 'changed') {
      playWhenReady = true;
      update();
    } else void playShown(position);
  }

  function setView(next: typeof view): void {
    if (view === next) return;
    view = next;
    position = Math.min(position, lengthOf(shown()));
    if (playing) void playShown(position);
    else update();
  }

  // ---- Changing the voice ----

  async function renderVoice(play: boolean, news = ''): Promise<void> {
    if (!clip) return;
    rendering?.abort();
    const mine = (rendering = new AbortController());
    const wanted = settings;
    const bar = el<HTMLProgressElement>('progress');
    playWhenReady = play;
    view = 'changed';
    bar.value = 0;
    say(`Making ${voiceName()}…`);
    try {
      const result = await engine.render(clip, wanted, {
        signal: mine.signal,
        progress(done) {
          if (rendering === mine) bar.value = done;
        },
      });
      // Checked here too: a finished render can still arrive after a newer one has begun.
      if (rendering !== mine) return;
      rendering = null;
      changed = result;
      changedWith = wanted;
      position = Math.min(position, lengthOf(result));
      if (playWhenReady) {
        playWhenReady = false;
        await playShown(position);
      } else say(`${news}${voiceName()} is ready. Press play, or pick another voice.`);
    } catch (error) {
      if (rendering !== mine) return;
      rendering = null;
      stopPlayback();
      fail(error, 'render');
      update();
    }
  }

  /** A render that is under way must not speak up once something else has begun. */
  function dropRender(): void {
    rendering?.abort();
    rendering = null;
  }

  /** Called after `settings` changed. */
  function voiceChanged(keepPlace: boolean): void {
    clearTimeout(sliderTimer);
    if (live !== 'off') {
      // While starting, the newest settings are sent as soon as it is up.
      if (live === 'on') engine.setLiveSettings(settings);
      say(live === 'on' ? `Live: ${voiceName()}.` : status.textContent!);
      return;
    }
    if (!clip || phase !== 'idle') {
      if (phase === 'idle') say(`${voiceName()} chosen. Record something to hear it.`);
      else update();
      return;
    }
    if (!keepPlace) {
      stopPlayback();
      position = 0;
      void renderVoice(true);
      return;
    }
    // The old sound plays on until the new one takes over from the same place.
    if (playing && view === 'original') stopPlayback();
    dropRender();
    view = 'changed';
    update();
    sliderTimer = window.setTimeout(() => {
      if (phase === 'idle' && live === 'off') void renderVoice(true);
    }, SLIDER_PAUSE);
  }

  function choosePreset(preset: (typeof PRESETS)[number]): void {
    base = preset;
    voiceId = preset.id;
    settings = { ...preset.settings };
    remember(preset.id);
    setSliders(settings);
    voiceChanged(false);
  }

  const setSliders = buildSliders(el('sliders'), (name, value) => {
    settings = { ...settings, [name]: value };
    voiceId = same(settings, base.settings) ? base.id : 'custom';
    voiceChanged(true);
  });

  for (const preset of PRESETS) {
    const button = document.createElement('button');
    const icon = document.createElement('span');
    const name = document.createElement('span');
    button.type = 'button';
    button.dataset.id = preset.id;
    button.dataset.testid = `preset-${preset.id}`;
    icon.className = 'icon';
    icon.textContent = preset.icon;
    icon.setAttribute('aria-hidden', 'true');
    name.textContent = preset.name;
    button.append(icon, name);
    button.addEventListener('click', () => choosePreset(preset));
    el('presets').append(button);
  }

  // ---- Getting a voice ----

  /** `news` is told once the sound is ready, since anything said before that is gone in a moment. */
  function accept(next: Clip, news = ''): void {
    stopPlayback();
    el('live-problem').hidden = true;
    clip = next;
    changed = changedWith = null;
    exported = null;
    saved = false;
    position = 0;
    view = 'changed';
    phase = 'idle';
    if (leaving) update();
    else void renderVoice(false, news);
  }

  /** Runs `action` at once, or after the user agrees if there is something to lose. */
  function replacing(action: () => void): void {
    if (!clip || saved) {
      closeAsk();
      action();
      return;
    }
    replaceWith = action;
    update();
    el('ask').scrollIntoView({ block: 'nearest' });
    el('ask-keep').focus({ preventScroll: true });
  }

  /** Offers to cancel once it is clear that nobody answers; at once would turn a double tap into a cancel. */
  function waitForMicrophone(): void {
    cancelled = canCancel = false;
    clearTimeout(cancelTimer);
    cancelTimer = window.setTimeout(() => {
      canCancel = true;
      update();
    }, 2000);
    say('Allow the microphone if your browser asks.');
  }

  function doneWaiting(): void {
    clearTimeout(cancelTimer);
    canCancel = false;
  }

  function closeAsk(): void {
    if (!replaceWith) return;
    replaceWith = null;
    update();
  }

  async function startRecording(): Promise<void> {
    if (phase !== 'idle' || live === 'starting' || live === 'stopping') return;
    stopPlayback();
    clearTimeout(sliderTimer);
    dropRender();
    phase = 'starting';
    recorded = 0;
    waitForMicrophone();
    if (live === 'on') await endLive(false);
    recordMeter.clear();
    try {
      await engine.startRecording({
        level(level, seconds) {
          recordMeter.push(level);
          recorded = seconds;
          el('clock').textContent = clockTime(Math.min(engine.maxSeconds, seconds));
        },
        limit: () => void finishRecording('early'),
      });
    } catch (error) {
      doneWaiting();
      phase = 'idle';
      if (isAbort(error)) say('Recording cancelled.');
      fail(error, 'record');
      update();
      afterInterruption();
      return;
    }
    doneWaiting();
    if (cancelled) {
      phase = 'idle';
      say('Recording cancelled.');
      afterInterruption();
      return;
    }
    phase = 'recording';
    if (leaving) return finishRecording('asked');
    say('Recording. Speak now.');
    swapFocus('record', 'stop-record');
  }

  async function finishRecording(why: 'asked' | 'early'): Promise<void> {
    if (phase !== 'recording') return;
    phase = 'stopping';
    // The engine also ends a recording when the microphone is unplugged.
    const full = recorded > engine.maxSeconds - 1;
    say('Finishing…');
    const news =
      why === 'asked'
        ? ''
        : full
          ? `Recording stopped at the limit of ${spokenLength(engine.maxSeconds)}. `
          : 'The microphone stopped, but what you recorded is kept. ';
    const focused = document.activeElement === el('stop-record');
    try {
      accept(await engine.stopRecording(), news);
      if (focused) el('play').focus({ preventScroll: true });
    } catch (error) {
      phase = 'idle';
      fail(error, 'record');
      update();
      if (focused) el('record').focus({ preventScroll: true });
      afterInterruption();
    }
  }

  async function openFile(file: File): Promise<void> {
    if (phase !== 'idle' || live === 'starting' || live === 'stopping') return;
    stopPlayback();
    clearTimeout(sliderTimer);
    dropRender();
    phase = 'loading';
    say(`Opening ${file.name}…`);
    if (live === 'on') await endLive(false);
    try {
      accept(await engine.loadFile(file));
    } catch (error) {
      phase = 'idle';
      fail(error, 'file');
      update();
      afterInterruption();
    }
  }

  /** The old recording is kept when a new one fails, but its voice may have been changed meanwhile. */
  function afterInterruption(): void {
    if (!clip || !stale() || rendering || live !== 'off' || phase !== 'idle') return;
    const { textContent, dataset } = status;
    const kind = dataset.kind as 'info' | 'problem';
    void renderVoice(false).then(() => {
      if (kind === 'problem' && !playing && !rendering && phase === 'idle') say(textContent!, kind);
    });
  }

  function offerFile(file: File | undefined): void {
    if (!file) return;
    if (phase !== 'idle') {
      say(phase === 'recording' ? 'Stop the recording first, then add the file.' : status.textContent!);
      return;
    }
    replacing(() => void openFile(file));
  }

  // ---- Live ----

  async function beginLive(): Promise<void> {
    if (phase === 'recording') await finishRecording('asked');
    if (phase !== 'idle' || live !== 'off') return;
    stopPlayback();
    clearTimeout(sliderTimer);
    dropRender();
    live = 'starting';
    el('live-problem').hidden = true;
    liveMeter.clear();
    waitForMicrophone();
    const sent = settings;
    try {
      await engine.startLive(sent, {
        level: (level) => liveMeter.push(level),
        ended() {
          if (live !== 'on') return;
          live = 'off';
          fail(new AudioError('failed'), 'live');
          afterInterruption();
        },
      });
    } catch (error) {
      doneWaiting();
      live = 'off';
      if (isAbort(error)) say('Live is off.');
      fail(error, 'live');
      update();
      afterInterruption();
      return;
    }
    doneWaiting();
    if (cancelled) {
      live = 'off';
      say('Live is off.');
      afterInterruption();
      return;
    }
    live = 'on';
    if (leaving) return endLive(false);
    if (settings !== sent) engine.setLiveSettings(settings);
    say(`Live: ${voiceName()}.`);
  }

  async function endLive(refresh: boolean): Promise<void> {
    if (live !== 'on') return;
    live = 'stopping';
    update();
    try {
      await engine.stopLive();
    } catch (error) {
      console.error(error);
    }
    live = 'off';
    if (!refresh) return update();
    say('Live is off.');
    if (clip && stale()) void renderVoice(false);
  }

  // ---- Keeping it ----

  /** What is saved is the version that is switched on. */
  function canKeep(): boolean {
    return !!clip && !rendering && !exporting && (view === 'original' || !stale());
  }

  async function makeFile(format: ExportFormat): Promise<File> {
    const sound = shown()!;
    const name = fileName(view === 'original' ? 'original' : voiceId, format);
    if (exported?.clip !== sound) exported = { clip: sound, files: new Map() };
    const { files } = exported;
    let blob = files.get(format);
    if (!blob) {
      blob = await engine.export(sound, format);
      files.set(format, blob);
    }
    return new File([blob], name, { type: format === 'mp3' ? 'audio/mpeg' : 'audio/wav' });
  }

  async function keep(how: ExportFormat | 'share'): Promise<void> {
    if (!canKeep()) return;
    const source = clip;
    exporting = how;
    update();
    let done = '';
    try {
      const file = await makeFile(how === 'share' ? 'mp3' : how);
      if (how === 'share') {
        try {
          await navigator.share({ files: [file] });
          done = 'Shared.';
        } catch (error) {
          if (isAbort(error)) return;
          // Making the file can outlast the tap that sharing depends on. It is ready for the next tap.
          if ((error as Error).name === 'NotAllowedError') {
            exporting = null;
            say('The file is ready. Tap Share once more to send it.');
            return;
          }
          throw error;
        }
      } else {
        const url = URL.createObjectURL(file);
        urls.add(url);
        const link = document.createElement('a');
        link.href = url;
        link.download = file.name;
        link.click();
        // Long enough for slow phones to finish saving.
        setTimeout(() => dropUrl(url), 60_000);
        done = `Downloaded ${file.name}`;
      }
      if (clip === source) saved = true;
      exporting = null;
      if (!rendering && phase === 'idle' && live === 'off') say(done);
    } catch (error) {
      exporting = null;
      fail(error, 'export');
    } finally {
      exporting = null;
      update();
    }
  }

  function dropUrl(url: string): void {
    URL.revokeObjectURL(url);
    urls.delete(url);
  }

  // ---- Wiring ----

  const click = (id: string, action: () => void) => el(id).addEventListener('click', action);
  click('record', () => {
    if (phase === 'starting' && canCancel) {
      cancelled = true;
      engine.stopRecording().catch(() => {});
    } else if (phase === 'idle') replacing(() => void startRecording());
  });
  click('stop-record', () => void finishRecording('asked'));
  click('choose', () => {
    if (phase === 'idle' && live !== 'starting' && live !== 'stopping') el('file-input').click();
  });
  click('play', togglePlay);
  click('view-original', () => setView('original'));
  click('view-changed', () => setView('changed'));
  click('download-mp3', () => void keep('mp3'));
  click('download-wav', () => void keep('wav'));
  click('share', () => void keep('share'));
  click('reset', () => {
    if (!same(settings, base.settings)) choosePreset(base);
  });
  click('live', () => {
    if (live === 'starting' && canCancel) {
      cancelled = true;
      void engine.stopLive();
    } else void (live === 'on' ? endLive(true) : beginLive());
  });
  click('ask-keep', () => {
    closeAsk();
    el('record').focus({ preventScroll: true });
  });
  click('ask-replace', () => {
    const action = replaceWith;
    closeAsk();
    el('record').focus({ preventScroll: true });
    action?.();
  });
  click('dock-button', () => {
    const kind = el('dock').dataset.kind;
    if (kind === 'live') void endLive(true);
    else if (kind === 'record') void finishRecording('asked');
    else togglePlay();
  });
  el('ask').addEventListener('keydown', (e) => {
    if (e.key === 'Escape') el('ask-keep').click();
  });

  const input = el<HTMLInputElement>('file-input');
  input.addEventListener('change', () => {
    const file = input.files?.[0];
    // Cleared so that choosing the same file again still counts as a change.
    input.value = '';
    offerFile(file);
  });

  const hasFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes('Files');
  window.addEventListener('dragover', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    stage.classList.add('dropping');
  });
  window.addEventListener('dragleave', (e) => {
    if (!e.relatedTarget) stage.classList.remove('dropping');
  });
  window.addEventListener('drop', (e) => {
    stage.classList.remove('dropping');
    if (!hasFiles(e)) return;
    e.preventDefault();
    offerFile(e.dataTransfer!.files[0]);
  });

  // Capturing, so that it comes before whatever the tap does.
  for (const type of ['click', 'touchend', 'keydown']) {
    window.addEventListener(type, () => clip && phase === 'idle' && live === 'off' && engine.unlock(), { capture: true, passive: true });
  }

  window.addEventListener('beforeunload', (e) => {
    if (phase === 'recording' || (clip && !saved)) e.preventDefault();
  });
  window.addEventListener('pagehide', () => {
    leaving = true;
    stopPlayback();
    void finishRecording('asked');
    void endLive(false);
    for (const url of [...urls]) dropUrl(url);
  });
  // The browser can bring the page back whole with its Back button.
  window.addEventListener('pageshow', (e) => {
    if (!e.persisted) return;
    leaving = false;
    update();
    afterInterruption();
  });

  const sample = new File(['x'], 'voice.mp3', { type: 'audio/mpeg' });
  el('share').hidden = !(typeof navigator.share === 'function' && navigator.canShare?.({ files: [sample] }));
  const limit = spokenLength(engine.maxSeconds);
  el('source-hint').textContent = window.matchMedia('(hover: hover) and (pointer: fine)').matches
    ? `Up to ${limit}. You can also drop a file anywhere on this page.`
    : `Up to ${limit}, sound or video.`;
  el('clock-limit').textContent = `of ${clockTime(engine.maxSeconds)}`;

  setSliders(settings);
  el('app').hidden = false;
  update();
}
