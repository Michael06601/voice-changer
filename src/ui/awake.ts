let wanted = false;
let lock: WakeLockSentinel | null = null;
let asking = false;

/** Keeps the screen on while recording or live, because phones pause the microphone when it goes off. */
export function keepAwake(on: boolean): void {
  if (wanted === on) return;
  wanted = on;
  void apply();
}

async function apply(): Promise<void> {
  if (!wanted) {
    void lock?.release().catch(() => {});
    lock = null;
    return;
  }
  if (asking || document.hidden || !navigator.wakeLock || (lock && !lock.released)) return;
  asking = true;
  try {
    lock = await navigator.wakeLock.request('screen');
  } catch {
    // Refused, for example to save battery.
  }
  asking = false;
  if (!wanted) void apply();
}

// The browser drops the lock whenever the page is hidden.
document.addEventListener('visibilitychange', () => void apply());
