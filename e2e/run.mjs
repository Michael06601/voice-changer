// Drives the built app in Edge (or the browser in E2E_BROWSER, such as "chrome").
// The browser's microphone is replaced by a made-up voice of a known pitch, so the
// downloads can be measured. Optional argument: a folder to save screenshots in.
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { build, preview } from 'vite';
import { pitchOf, readWav, rms, voice, writeWav } from './sound.mjs';

const shots = process.argv[2];
const port = 4183;
const url = `http://localhost:${port}/`;
const channel = process.env.E2E_BROWSER ?? 'msedge';
const VOICE_HZ = 140;

if (shots) await mkdir(shots, { recursive: true });
const temp = await mkdtemp(join(tmpdir(), 'voice-e2e-'));
const voiceFile = join(temp, 'my voice.wav');
await writeFile(voiceFile, writeWav(voice(VOICE_HZ, 6, 48000), 48000));
const longFile = join(temp, 'long.wav');
await writeFile(longFile, writeWav(voice(VOICE_HZ, 90, 48000), 48000));

await build({ logLevel: 'warn', build: { outDir: 'dist-test', emptyOutDir: true } });
const serve = (port) => preview({ logLevel: 'warn', build: { outDir: 'dist-test' }, preview: { port, strictPort: true } });
const server = await serve(port);

const launch = (mic) =>
  chromium.launch({
    channel,
    args: [
      '--use-fake-device-for-media-stream',
      `--use-file-for-fake-audio-capture=${voiceFile}`,
      ...(mic ? ['--use-fake-ui-for-media-stream'] : []),
    ],
  });
const [withMic, withoutMic] = await Promise.all([launch(true), launch(false)]);

const phone = { viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true };
const laptop = { viewport: { width: 1280, height: 800 } };

const id = (page, name) => page.getByTestId(name);
const shot = async (page, name) => shots && page.screenshot({ path: join(shots, `${name}.png`), fullPage: true });

async function downloadWav(page) {
  await page.locator('[data-testid=download-wav][aria-disabled=false]').waitFor({ timeout: 20000 });
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 20000 }), id(page, 'download-wav').click()]);
  return { name: download.suggestedFilename(), ...readWav(await readFile(await download.path())) };
}

async function pick(page, preset) {
  await id(page, `preset-${preset}`).click();
  assert.equal(await id(page, `preset-${preset}`).getAttribute('aria-pressed'), 'true');
}

function near(actual, expected, tolerance, what) {
  assert.ok(Math.abs(actual / expected - 1) < tolerance, `${what}: expected about ${expected.toFixed(1)}, got ${actual.toFixed(1)}`);
}

async function noSidewaysScroll(page) {
  const extra = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  assert.ok(extra <= 0, `page is ${extra}px too wide`);
}

const flows = {
  async 'record on a phone, change it and save it'(page) {
    await shot(page, 'phone-start');
    await noSidewaysScroll(page);
    await id(page, 'record').click();
    await id(page, 'stop-record').waitFor();
    await page.waitForTimeout(3000);
    await shot(page, 'phone-recording');
    await id(page, 'stop-record').click();
    await pick(page, 'normal');
    const plain = await downloadWav(page);
    assert.ok(plain.seconds > 2 && plain.seconds < 9, `recording lasts ${plain.seconds}s`);
    assert.ok(rms(plain.samples) > 0.01, 'recording is silent');
    near(pitchOf(plain), VOICE_HZ, 0.05, 'recorded pitch');

    await pick(page, 'deep');
    const deep = await downloadWav(page);
    assert.match(deep.name, /deep.*\.wav$/);
    assert.ok(pitchOf(deep) < VOICE_HZ * 0.9, `deep voice is at ${pitchOf(deep)} Hz`);
    await shot(page, 'phone-changed');
    await noSidewaysScroll(page);
  },

  async 'open a file on a laptop, every voice works'(page) {
    await id(page, 'file-input').setInputFiles(voiceFile);
    const presets = await page.$$eval('[data-testid^=preset-]', (all) => all.map((b) => b.dataset.testid.slice(7)));
    assert.ok(presets.length >= 10, `${presets.length} presets`);
    const seen = new Set();
    for (const preset of presets) {
      await pick(page, preset);
      const result = await downloadWav(page);
      assert.ok(result.name.includes(preset), `${result.name} for ${preset}`);
      assert.ok(rms(result.samples) > 0.01, `${preset} is silent`);
      assert.ok(result.seconds > 5.9 && result.seconds < 16, `${preset} lasts ${result.seconds}s`);
      seen.add(Math.round(rms(result.samples) * 1e6) + ':' + result.samples.length + ':' + result.samples[100000]);
    }
    assert.equal(seen.size, presets.length, 'some voices sound the same');
    await shot(page, 'laptop-changed');
    await noSidewaysScroll(page);
  },

  async 'fine-tune sets an exact pitch, last choice wins'(page) {
    await id(page, 'file-input').setInputFiles(voiceFile);
    await pick(page, 'normal');
    await id(page, 'fine-tune').click();
    const slider = id(page, 'slider-pitch');
    // Many quick changes: only the last may end up in the file.
    for (const value of [-12, -5, 3, 12, 7]) {
      await slider.evaluate((el, value) => {
        el.value = value;
        el.dispatchEvent(new Event('input', { bubbles: true }));
      }, value);
      await page.waitForTimeout(120);
    }
    await page.waitForTimeout(700);
    await shot(page, 'laptop-fine-tune');
    near(pitchOf(await downloadWav(page)), VOICE_HZ * 2 ** (7 / 12), 0.03, 'pitch after +7');
    await id(page, 'reset').click();
    await page.waitForTimeout(700);
    near(pitchOf(await downloadWav(page)), VOICE_HZ, 0.03, 'pitch after reset');
  },

  async 'MP3 download plays back'(page) {
    await id(page, 'file-input').setInputFiles(voiceFile);
    await pick(page, 'high');
    await page.locator('[data-testid=download-mp3][aria-disabled=false]').waitFor({ timeout: 20000 });
    const [download] = await Promise.all([page.waitForEvent('download', { timeout: 20000 }), id(page, 'download-mp3').click()]);
    assert.match(download.suggestedFilename(), /high.*\.mp3$/);
    const bytes = await readFile(await download.path());
    const decoded = await page.evaluate(async (base64) => {
      const data = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
      const sound = await new OfflineAudioContext(1, 1, 48000).decodeAudioData(data.buffer);
      return { rate: sound.sampleRate, samples: Array.from(sound.getChannelData(0)) };
    }, bytes.toString('base64'));
    const seconds = decoded.samples.length / decoded.rate;
    assert.ok(seconds > 5.8 && seconds < 9, `MP3 lasts ${seconds}s`);
    assert.ok(pitchOf({ samples: Float32Array.from(decoded.samples), sampleRate: decoded.rate }) > VOICE_HZ * 1.1, 'MP3 is not higher');
  },

  async 'live voice starts, changes and stops'(page) {
    const live = id(page, 'live');
    await live.click();
    await page.waitForTimeout(1500);
    await shot(page, 'live');
    const levelsNow = await page.evaluate(() => window.__micTracks.map((t) => t.readyState));
    assert.deepEqual(levelsNow, ['live']);
    await id(page, 'preset-robot').click();
    await page.waitForTimeout(500);
    await live.click();
    await page.waitForFunction(() => window.__micTracks.every((t) => t.readyState === 'ended'), null, { timeout: 5000 });
  },

  async 'a microphone unplugged on a phone keeps the recording'(page) {
    await id(page, 'record').click();
    await id(page, 'stop-record').waitFor();
    await page.waitForTimeout(1500);
    const said = page.getByText('The microphone stopped').first().waitFor();
    // Unplugging is news from outside; stop() alone would not tell the page.
    await page.evaluate(() => window.__micTracks[0].dispatchEvent(new Event('ended')));
    await said;
    await pick(page, 'normal');
    assert.ok((await downloadWav(page)).seconds > 1);
    assert.deepEqual(await page.evaluate(() => window.__micTracks.map((t) => t.readyState)), ['ended']);
  },

  async 'the first voice after opening a file starts sound within the tap'(page) {
    await id(page, 'file-input').setInputFiles(voiceFile);
    await page.getByText('is ready').first().waitFor();
    await pick(page, 'child');
    await page.getByText('Playing: Child').first().waitFor();
    assert.deepEqual(await page.evaluate(() => window.__madeInTap), [true]);
  },

  async 'an unsaved recording is guarded, original can be saved'(page) {
    const leave = () => page.evaluate(() => !window.dispatchEvent(new Event('beforeunload', { cancelable: true })));
    assert.equal(await leave(), false, 'warns with nothing to lose');
    await id(page, 'file-input').setInputFiles(voiceFile);
    await pick(page, 'deep');
    assert.equal(await leave(), true, 'no warning');
    await id(page, 'view-original').click();
    const original = await downloadWav(page);
    assert.match(original.name, /original/);
    near(pitchOf(original), VOICE_HZ, 0.03, 'original pitch');
    assert.equal(await leave(), false, 'warns after saving');
  },

  async 'a microphone question that nobody answers can be cancelled'(page) {
    await page.evaluate(() => (window.__nobodyAnswers = true));
    for (const [button, said] of [['record', 'Recording cancelled'], ['live', 'Live is off']]) {
      await id(page, button).click();
      await page.getByRole('button', { name: 'Cancel' }).waitFor();
      await id(page, button).click();
      await page.getByText(said).first().waitFor();
    }
    await page.evaluate(() => (window.__nobodyAnswers = false));
    await id(page, 'record').click();
    await id(page, 'stop-record').waitFor();
    await id(page, 'stop-record').click();
    await id(page, 'download-wav').waitFor();
  },

  async 'an old voice stays quiet once recording starts'(page) {
    await id(page, 'file-input').setInputFiles(longFile);
    await page.getByText('is ready').first().waitFor({ timeout: 20000 });
    await id(page, 'preset-ghost').click();
    await id(page, 'record').click();
    await id(page, 'replace-yes').click();
    await id(page, 'stop-record').waitFor();
    await page.waitForTimeout(4000);
    assert.match(await id(page, 'status').textContent(), /^Recording/);
    await id(page, 'stop-record').click();
    assert.ok((await downloadWav(page)).seconds < 15, 'old sound came back');
  },

  async 'works without a connection after the first visit'(page) {
    // A server of its own, switched off halfway.
    const other = await serve(port + 1);
    await page.goto(`http://localhost:${port + 1}/`);
    // The last thing to be fetched ahead is the part that makes MP3 files.
    const stored = () => page.evaluate(async () => (await (await caches.open('voice-changer')).keys()).map((r) => r.url).join(' '));
    const until = Date.now() + 15000;
    while (!/mp3-/.test(await stored())) {
      assert.ok(Date.now() < until, `only stored ${await stored()}`);
      await page.waitForTimeout(200);
    }
    const closed = other.close();
    other.httpServer.closeAllConnections();
    await closed;
    await page.reload();
    await id(page, 'file-input').setInputFiles(voiceFile);
    await pick(page, 'robot');
    await page.locator('[data-testid=download-mp3][aria-disabled=false]').waitFor({ timeout: 20000 });
    await Promise.all([page.waitForEvent('download', { timeout: 20000 }), id(page, 'download-mp3').click()]);
    await id(page, 'live').click();
    await page.getByText('Live: Robot').first().waitFor();
    await id(page, 'live').click();
  },

  async 'a file that is not sound is refused, and the app goes on'(page) {
    const status = id(page, 'status');
    const bad = join(temp, 'notes.mp3');
    await writeFile(bad, 'these are only words');
    const before = await status.textContent();
    await id(page, 'file-input').setInputFiles(bad);
    await page.waitForFunction((before) => document.querySelector('[data-testid=status]').textContent !== before, before);
    await page.waitForTimeout(500);
    await shot(page, 'bad-file');
    await id(page, 'file-input').setInputFiles(voiceFile);
    await pick(page, 'robot');
    assert.ok(rms((await downloadWav(page)).samples) > 0.01);
  },
};

/** Refusing the microphone needs a browser that does not say yes by itself. */
const refusedFlows = {
  async 'a refused microphone is explained'(page) {
    await id(page, 'record').click();
    await page.getByText(/allow|permission/i).first().waitFor({ timeout: 8000 });
    await shot(page, 'mic-refused');
    assert.ok(await id(page, 'record').isVisible(), 'cannot try again');
  },
};

async function run(browser, name, flow, options) {
  const context = await browser.newContext({ ...options, acceptDownloads: true });
  const problems = [];
  try {
    await context.addInitScript(() => {
      window.__micTracks = [];
      // Whether each AudioContext was made during a tap, which iPhones insist on.
      window.__madeInTap = [];
      window.AudioContext = class extends AudioContext {
        constructor(options) {
          super(options);
          window.__madeInTap.push(!!window.event?.isTrusted);
        }
      };
      const media = navigator.mediaDevices;
      const real = media.getUserMedia.bind(media);
      media.getUserMedia = async (wanted) => {
        if (window.__nobodyAnswers) return new Promise(() => {});
        const stream = await real(wanted);
        window.__micTracks.push(...stream.getTracks());
        return stream;
      };
    });
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    page.on('pageerror', (e) => problems.push(String(e)));
    page.on('console', (m) => m.type() === 'error' && problems.push(m.text()));
    page.on('request', (r) => {
      if (!/^(blob:|data:)/.test(r.url()) && !r.url().startsWith('http://localhost:')) problems.push(`request to ${r.url()}`);
    });
    await page.goto(url);
    await flow(page);
    assert.deepEqual(problems, []);
    console.log(`ok   ${name}`);
    return true;
  } catch (error) {
    console.log(`FAIL ${name}\n     ${error.message.replaceAll('\n', '\n     ')}`);
    if (problems.length) console.log(`     page said: ${problems.join('; ')}`);
    return false;
  } finally {
    await context.close();
  }
}

const jobs = [
  ...Object.entries(flows).map(([name, flow]) => () => run(withMic, name, flow, /phone|live/.test(name) ? phone : laptop)),
  ...Object.entries(refusedFlows).map(([name, flow]) => () => run(withoutMic, name, flow, phone)),
];
const results = [];
// A few at a time: with everything at once, a slow laptop starts to miss its own deadlines.
await Promise.all(
  Array.from({ length: 4 }, async () => {
    for (let job = jobs.shift(); job; job = jobs.shift()) results.push(await job());
  }),
);

await Promise.all([withMic.close(), withoutMic.close(), server.close()]);
await rm(temp, { recursive: true, force: true });
console.log(`${results.filter(Boolean).length} of ${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
