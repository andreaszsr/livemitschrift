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

export class PenInput {
  private pointerId: number | null = null;
  private lastPoint: Point | null = null;
  private temporaryEraser = false;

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

  private point(event: PointerEvent, releasing = false): Point {
    const pressure = event.pointerType === "pen"
      ? releasing ? this.lastPoint?.pressure ?? 0.5 : event.pressure
      : 0.5;
    if (this.mapPoint) return this.mapPoint(event.clientX, event.clientY, pressure);
    return toDocumentPoint(event.clientX, event.clientY, pressure,
      this.canvas.getBoundingClientRect(), this.page);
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
    this.lastPoint = this.point(event);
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
      this.lastPoint = this.point(event);
      this.handlers.start(this.lastPoint);
      return;
    }
    // The captured pointer ends on up/cancel/capture loss. The buttons bitmask
    // alone is not a reliable cancellation signal for generated input events.
    const points: Point[] = [];
    for (const sample of samples.length ? samples : [event]) {
      const point = this.point(sample, releasing);
      if (point.x === this.lastPoint?.x && point.y === this.lastPoint.y
        && point.pressure === this.lastPoint.pressure) continue;
      points.push(point);
      this.lastPoint = point;
    }
    if (points.length) this.handlers.points(points);
  }

  private observe(event: PointerEvent, sampleCount: number): void {
    this.handlers.observe?.(pointerObservation(event, sampleCount, event.type === "pointerdown"
      || (event.type === "pointermove" && this.pointerId === event.pointerId)));
  }
}
