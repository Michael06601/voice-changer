import { bar, fit, repaintWhenNeeded } from './canvas.ts';

const STEP = 7;
const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');

/** Recent loudness as bars that move in from the right, or one still bar with reduced motion. */
export class Meter {
  private levels: number[] = [];
  private frame = 0;

  constructor(private canvas: HTMLCanvasElement) {
    repaintWhenNeeded(canvas, () => this.draw());
  }

  push(level: number): void {
    this.levels.push(Math.min(1, Math.max(0, level || 0)));
    if (this.levels.length > 400) this.levels.splice(0, 200);
    this.frame ||= requestAnimationFrame(() => {
      this.frame = 0;
      this.draw();
    });
  }

  clear(): void {
    this.levels = [];
    this.draw();
  }

  private draw(): void {
    const area = fit(this.canvas);
    if (!area) return;
    const { g, width, height } = area;
    const last = this.levels.at(-1) ?? 0;
    g.fillStyle = getComputedStyle(this.canvas).color;
    if (reduced.matches) {
      g.globalAlpha = 0.25;
      g.fillRect(0, height / 2 - 6, width, 12);
      g.globalAlpha = 1;
      g.fillRect(0, height / 2 - 6, width * Math.sqrt(last), 12);
      return;
    }
    const count = Math.floor(width / STEP);
    for (let i = 0; i < count; i++) {
      // Square root, so quiet speech still visibly moves.
      const level = Math.sqrt(this.levels[this.levels.length - count + i] ?? 0);
      bar(g, i * STEP + 1, height / 2, 4, Math.max(4, level * height));
    }
  }
}
