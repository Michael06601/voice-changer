# Voice Changer

Record your voice, or open a sound file, and hear it as someone else. It runs in the browser on a phone or a computer. Everything happens on your device: no recording is ever uploaded.

**[Try it now](https://voicechanger.melvindynamic.workers.dev/)**, with nothing to install.

![The app on a laptop](docs/laptop.png)

<img src="docs/phone.png" alt="The app on a phone" width="260">

## What it does

- **Records** from the microphone, up to 5 minutes, or opens a sound or video file.
- **16 voices**: Normal, Deep, High, Woman, Man, Child, Chipmunk, Robot, Monster, Alien, Ghost, Whisper, Telephone, Cave, Crowd and Stadium.
- **Fine-tune**: sliders for pitch, throat size, robot, whisper, warble, roughness, chorus, echo, room, phone line and volume.
- **Try it live**: hear yourself changed as you speak. Wear headphones, or the sound loops back and squeals.
- **Saves** as MP3 or WAV, or shares straight to another app where the phone allows it.

- **Works offline** after the first visit.

## Run it

You need [Node.js](https://nodejs.org) 22.12 or newer (an even-numbered version).

```
npm install
npm run dev
```

Open the address it prints. Browsers only allow the microphone on `localhost` or on an `https://` address, so to use it on a phone, put it online first.

## Put it online

```
npm run build
```

This makes a `dist` folder of plain files. Upload it to any static host, such as Cloudflare, Netlify or GitHub Pages. No server or account is needed behind it.

## Tests

```
npm test            # sound processing and file formats
npm run test:e2e    # the whole app, in Microsoft Edge with a made-up microphone
```

Set `E2E_BROWSER=chrome` to use Chrome instead.

## How it is built

TypeScript and Vite, without a framework.

| Where | What |
| --- | --- |
| `src/audio/chain.ts`, `src/audio/dsp/` | The voice effects. The same code runs live and on recordings. |
| `src/audio/presets.ts` | The voices. Add one here and its button appears. |
| `src/audio/engine.ts` | Microphone, files, playback and saving |
| `src/ui/` | The page |

Please only change or share other people's voices with their permission.

## Licence

[MIT](LICENSE). MP3 files are made with [lamejs](https://www.npmjs.com/package/@breezystack/lamejs), which has its own licence, the LGPL.
