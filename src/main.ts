import { createEngine } from './audio/engine.ts';
import { startApp } from './ui/app.ts';
import { readyForOffline } from './ui/offline.ts';

const engine = createEngine();
startApp(engine);
// After the page has settled, so that it doesn't compete with showing it.
window.addEventListener('load', () => setTimeout(() => void readyForOffline(engine), 500));
