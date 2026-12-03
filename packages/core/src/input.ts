import { toDocumentPoint } from "./coordinates.js";
import type { PageSize, Point } from "./protocol.js";

export interface InputObservation {
  source?: "pointer" | "appkit";
  pointerType: string;
  pressure: number;
  button: number;
  buttons: number;
  phase: string;
  sampleCount: number;
  coalesced: boolean;
  inContact: boolean;
  eraser: boolean;
  timestamp?: number;
  sequence?: number;
  sentAt?: number;
  queueDelayMs?: number;
  mouseCoalescingEnabled?: boolean;
  pointerId?: number;
  primary?: boolean;
}

export interface InputHandlers {
  enabled(): boolean;
  start(point: Point): void;
  points(points: Point[]): void;
  end(): void;
  observe?(observation: InputObservation): void;
  processed?(milliseconds: number): void;
  temporaryTool?(tool: 'eraser' | null): void;
}

/** Diagnostic snapshot of a Pointer Event, shared with the desktop pen check. */
export function pointerObservation(event: PointerEvent, sampleCount: number, inContact: boolean): InputObservation {
  return {
    pointerType: event.pointerType,
    pressure: event.pressure,
    button: event.button,
    buttons: event.buttons,
    phase: event.type,
    sampleCount,
    coalesced: typeof event.getCoalescedEvents === "function",
    inContact,
    eraser: penEraser(event),
    pointerId: event.pointerId,
    primary: event.isPrimary,
  };
}

// Pointer Events report a pen's eraser end as button 5 / buttons bit 32 and the
// (lower) barrel button as buttons bit 2.
function penEraser(event: PointerEvent): boolean {
  return event.pointerType === "pen" && (event.button === 5 || (event.buttons & 32) !== 0);
}

function penBarrel(event: PointerEvent): boolean {
  return event.pointerType === "pen" && (event.buttons & 2) !== 0;
}

/**
 * Moving average over the last few pen positions. Chromium on Windows reports
 * pen positions in whole pixels; at 240 samples/s neighbours lie only 1–5 px
 * apart, so the rounding turns into visible wobble. Four samples (about 15 ms)
 * cancel it while keeping corners. The stroke still starts and ends exactly at
 * the reported positions: the first sample passes unchanged and `flush` lets
 * the average converge onto the last one.
 */
export class PositionSmoother {
  private recent: Array<{x: number; y: number}> = [];

  constructor(private readonly window = 4) {}

  reset(): void {this.recent = [];}

  push(x: number, y: number): {x: number; y: number} {
    this.recent.push({x, y});
    if (this.recent.length > this.window) this.recent.shift();
    return this.average();
  }

  /** Remaining positions from the current average to the last sample. */
  flush(): Array<{x: number; y: number}> {
    const tail: Array<{x: number; y: number}> = [];
    while (this.recent.length > 1) {
      this.recent.shift();
      tail.push(this.average());
    }
    this.recent = [];
    return tail;
  }

  private average(): {x: number; y: number} {
    let x = 0, y = 0;
    for (const position of this.recent) {x += position.x; y += position.y;}
    return {x: x / this.recent.length, y: y / this.recent.length};
  }
}

export class PenInput {
  private pointerId: number | null = null;
  private lastPoint: Point | null = null;
  private temporaryEraser = false;
  private readonly smoother = new PositionSmoother();

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly page: PageSize,
    private readonly handlers: InputHandlers,
    private readonly mapPoint?: (x: number, y: number, pressure: number) => Point,
  ) {
    canvas.addEventListener("pointerdown", (event) => this.start(event));
    canvas.addEventListener("pointermove", (event) => this.move(event));
    canvas.addEventListener("pointerup", (event) => {
      // Pen-up commonly reports zero pressure; keep the last contact pressure.
      this.move(event, true);
      if (event.pointerId === this.pointerId) this.end();
    });
    for (const name of ["pointercancel", "lostpointercapture"] as const) {
      canvas.addEventListener(name, (event) => {
        this.observe(event, 1);
        if (event.pointerId === this.pointerId) this.finish();
      });
    }
    canvas.addEventListener("pointerleave", (event) => {
      if (event.pointerId !== this.pointerId) this.setTemporaryEraser(false);
    });
    // The barrel button and Windows' press-and-hold gesture open the WebView's
    // context menu, which would also swallow the pointer's release.
    canvas.addEventListener("contextmenu", (event) => event.preventDefault());
    window.addEventListener("blur", () => this.finish());
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) this.finish();
    });
  }

  finish(): void {
    this.end();
    this.setTemporaryEraser(false);
  }

  private end(): void {
    if (this.pointerId === null) return;
    const pointerId = this.pointerId;
    this.pointerId = null;
    this.lastPoint = null;
    if (this.canvas.hasPointerCapture(pointerId)) this.canvas.releasePointerCapture(pointerId);
    this.handlers.end();
  }

  /** Barrel button or eraser end select the eraser while held, as on macOS. */
  private wantsEraser(event: PointerEvent): boolean {
    return !!this.handlers.temporaryTool && (penBarrel(event) || penEraser(event));
  }

  private setTemporaryEraser(pressed: boolean): void {
    if (this.temporaryEraser === pressed) return;
    this.temporaryEraser = pressed;
    this.handlers.temporaryTool?.(pressed ? "eraser" : null);
  }

  private pressure(event: PointerEvent, releasing = false): number {
    return event.pointerType === "pen"
      ? releasing ? this.lastPoint?.pressure ?? 0.5 : event.pressure
      : 0.5;
  }

  private mapped(x: number, y: number, pressure: number): Point {
    if (this.mapPoint) return this.mapPoint(x, y, pressure);
    return toDocumentPoint(x, y, pressure, this.canvas.getBoundingClientRect(), this.page);
  }

  /** First point of a stroke; it also restarts the pen smoothing. */
  private firstPoint(event: PointerEvent): Point {
    this.smoother.reset();
    const position = this.smoother.push(event.clientX, event.clientY);
    return this.mapped(position.x, position.y, this.pressure(event));
  }

  /** Pen positions are smoothed; mouse positions pass unchanged. */
  private samplePoints(sample: PointerEvent, releasing: boolean): Point[] {
    const pressure = this.pressure(sample, releasing);
    if (sample.pointerType !== "pen") return [this.mapped(sample.clientX, sample.clientY, pressure)];
    const positions = [this.smoother.push(sample.clientX, sample.clientY)];
    if (releasing) positions.push(...this.smoother.flush());
    return positions.map(position => this.mapped(position.x, position.y, pressure));
  }

  private start(event: PointerEvent): void {
    this.observe(event, 1);
    // A second down of the same pointer, or a stroke whose capture is gone,
    // means its release never arrived (for example a context menu took it).
    // Never let such a stale stroke block all further input.
    if (this.pointerId !== null
      && (event.pointerId === this.pointerId || !this.canvas.hasPointerCapture(this.pointerId))) this.end();
    // Only one stroke exists at a time, so isPrimary is not required: WebView2
    // can lose a pen's release (for example on a closing menu) and then reports
    // every later contact of that pen as non-primary.
    if (!this.handlers.enabled() || this.pointerId !== null || event.pointerType === "touch") return;
    const eraser = this.wantsEraser(event);
    // Pen contact with a held barrel button or the eraser end reports button
    // 2 or 5 instead of 0. A hovering pen (pressure 0) never starts a stroke.
    const contact = event.button === 0 || (eraser && event.pressure > 0 && (event.button === 2 || event.button === 5));
    if (!contact) return;
    event.preventDefault();
    if (event.pointerType === "pen") this.setTemporaryEraser(eraser);
    this.pointerId = event.pointerId;
    this.lastPoint = this.firstPoint(event);
    this.canvas.setPointerCapture(event.pointerId);
    this.handlers.start(this.lastPoint);
  }

  private move(event: PointerEvent, releasing = false): void {
    const coalesced = !releasing && typeof event.getCoalescedEvents === "function";
    const samples = coalesced ? event.getCoalescedEvents() : [];
    this.observe(event, samples.length || 1);
    if (event.pointerId !== this.pointerId) {
      // Show the temporary eraser while a pen hovers with the button held.
      if (this.pointerId === null && event.pointerType === "pen" && !releasing) this.setTemporaryEraser(this.wantsEraser(event));
      return;
    }
    if (event.pointerType === "pen" && !releasing && this.wantsEraser(event) !== this.temporaryEraser) {
      // Finish in the previous tool before switching. Never connect pen
      // geometry to an eraser gesture; continue with a new stroke.
      this.handlers.end();
      this.setTemporaryEraser(!this.temporaryEraser);
      this.lastPoint = this.firstPoint(event);
      this.handlers.start(this.lastPoint);
      return;
    }
    // The captured pointer ends on up/cancel/capture loss. The buttons bitmask
    // alone is not a reliable cancellation signal for generated input events.
    const points: Point[] = [];
    for (const sample of samples.length ? samples : [event]) {
      for (const point of this.samplePoints(sample, releasing)) {
        if (point.x === this.lastPoint?.x && point.y === this.lastPoint.y
          && point.pressure === this.lastPoint.pressure) continue;
        points.push(point);
        this.lastPoint = point;
      }
    }
    if (points.length) this.handlers.points(points);
  }

  private observe(event: PointerEvent, sampleCount: number): void {
    this.handlers.observe?.(pointerObservation(event, sampleCount, event.type === "pointerdown"
      || (event.type === "pointermove" && this.pointerId === event.pointerId)));
  }
}
