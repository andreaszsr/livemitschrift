export interface ProbeSample {x: number; y: number; time: number}
export interface ProbeResult {pointsPerSecond: number | null; seconds: number; points: number; fractional: boolean}

/**
 * Measures one pen contact in the Pointer Events pen check: the sample rate and
 * whether positions carry sub-pixel precision. Coordinates stay in memory only.
 */
export class PointerProbe {
  private first: number | null = null;
  private last: number | null = null;
  private points = 0;
  private fractional = false;

  start(): void {this.first = this.last = null; this.points = 0; this.fractional = false;}

  /** Adds the coalesced samples of one event; client pixels are CSS pixels scaled by `ratio`. */
  add(samples: readonly ProbeSample[], ratio: number): void {
    for (const sample of samples) {
      if (!Number.isFinite(sample.time)) continue;
      // Integer device pixels become fractional CSS pixels at scale factors
      // other than 1, so test precision in device pixels.
      const offset = (value: number): number => Math.abs(value * ratio - Math.round(value * ratio));
      if (offset(sample.x) > 0.01 || offset(sample.y) > 0.01) this.fractional = true;
      this.first ??= sample.time;
      this.last = sample.time;
      this.points++;
    }
  }

  result(): ProbeResult | null {
    if (this.first === null || this.last === null || this.points === 0) return null;
    const seconds = (this.last - this.first) / 1000;
    // Rates from contacts shorter than a quarter second are mostly noise.
    return {pointsPerSecond: seconds >= 0.25 ? (this.points - 1) / seconds : null, seconds, points: this.points, fractional: this.fractional};
  }
}
