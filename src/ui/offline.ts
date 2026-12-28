import type { AudioEngine } from '../types.ts';

/** Fetches everything that is needed later, so that losing the connection changes nothing. */
export async function readyForOffline(engine: AudioEngine): Promise<void> {
  try {
    if (import.meta.env.PROD && 'serviceWorker' in navigator) {
      const { serviceWorker } = navigator;
      const controlled = new Promise((resolve) => {
        if (serviceWorker.controller) resolve(null);
        serviceWorker.addEventListener('controllerchange', resolve, { once: true });
        setTimeout(resolve, 5000);
      });
      await serviceWorker.register('./sw.js');
      await controlled;
      // On a first visit these arrived before the service worker could keep them.
      const loaded = performance.getEntriesByType('resource').map((entry) => entry.name);
      const own = loaded.filter((url) => url.startsWith(location.origin));
      await Promise.all([location.href, ...new Set(own)].map((url) => fetch(url)));
    }
  } catch {
    // Private windows can refuse storage; the app then simply needs its connection.
  }
  await engine.prepare();
}
