export interface ProbeSample {x: number; y: number; time: number}
export interface ProbeResult {pointsPerSecond: number | null; seconds: number; points: number; strokes: number; fractional: boolean}

/**
 * Measures pen contacts for the Pointer Events pen check: the sample rate and
 * whether positions carry sub-pixel precision. The rate sums all strokes since
 * the start, so short strokes still count. Coordinates stay in memory only.
 */
export class PointerProbe {
  private first: number | null = null;
  private last: number | null = null;
  private strokePoints = 0;
  private intervals = 0;
  private milliseconds = 0;
  private points = 0;
  private strokes = 0;
  private fractional = false;

  start(): void {this.end(); this.first = this.last = null; this.strokePoints = 0;}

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
      this.strokePoints++;
    }
  }

  /** Completes the current stroke; a single sample has no duration and is not counted. */
  end(): void {
    if (this.first !== null && this.last !== null && this.strokePoints > 1 && this.last > this.first) {
      this.intervals += this.strokePoints - 1;
      this.milliseconds += this.last - this.first;
      this.points += this.strokePoints;
      this.strokes++;
    }
    this.first = this.last = null;
    this.strokePoints = 0;
  }

  result(): ProbeResult | null {
    if (!this.strokes) return null;
    const seconds = this.milliseconds / 1000;
    // Rates from less than a quarter second of contact are mostly noise.
    return {pointsPerSecond: seconds >= 0.25 ? this.intervals / seconds : null, seconds, points: this.points, strokes: this.strokes, fractional: this.fractional};
  }
}
