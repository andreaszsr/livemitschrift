interface Position {x: number; y: number}
interface Bounds {left: number; top: number; width: number}
export interface ZoomPreferences {value: string; locked: boolean}
interface ZoomOptions {
  native?: boolean;
  enabled?(): boolean;
  beforeChange?(): void;
  gesture?(): void;
  changed(): void;
  /** Height of the used part of the page (slide and annotations) in document units, or null for an empty page. */
  contentHeight?(): number | null;
}
/**
 * Magnification bounds in percent. Below the smallest step (25 %) only "Ganze
 * Seite" and pinching go, so that long pages fit a small window.
 */
const MIN_ZOOM = 10, MAX_ZOOM = 400;
/** Named modes: fit the window width, or show the whole used page (width and height). */
const MODES = ['fit', 'page'];
export function zoomPreferences(value: unknown): ZoomPreferences {
  const candidate = value && typeof value === 'object' ? value as Partial<ZoomPreferences> : {};
  const number = Number(candidate.value);
  const mode = MODES.includes(String(candidate.value)) ? String(candidate.value) : !Number.isFinite(number) || number < MIN_ZOOM || number > MAX_ZOOM ? 'fit' : String(number);
  return {value: mode, locked: candidate.locked === true};
}
/** Screen → document before resizing, then document → screen afterwards. */
export function zoomAnchor(bounds: Bounds, width: number, position: Position): Position {
  const scale = bounds.width / width;
  return {x: (position.x - bounds.left) / scale, y: (position.y - bounds.top) / scale};
}
export function zoomScrollDelta(bounds: Bounds, width: number, anchor: Position, target: Position): Position {
  const scale = bounds.width / width;
  return {x: bounds.left + anchor.x * scale - target.x, y: bounds.top + anchor.y * scale - target.y};
}
/** Zoom steps of the zoom menu and the ⌘+/⌘− shortcuts, in percent. */
export const ZOOM_STEPS = [25, 50, 75, 100, 125, 150, 200, 300, 400];
/** The next step above (direction 1) or below (−1) a magnification; half a percent counts as equal. */
export function zoomStep(percent: number, direction: 1 | -1): number {
  const next = direction > 0 ? ZOOM_STEPS.find(step => step > percent + .5) : [...ZOOM_STEPS].reverse().find(step => step < percent - .5);
  return next ?? (direction > 0 ? ZOOM_STEPS.at(-1)! : ZOOM_STEPS[0]!);
}
/** Document zoom shared by native AppKit pinch, browser trackpads and touch. */
export class ViewportZoom {
  private state: ZoomPreferences = {value: 'fit', locked: false};
  private pending: {factor: number; from: Position; to: Position} | null = null;
  private frame: number | null = null;
  private safariScale: number | null = null;
  private touch: {distance: number; center: Position} | null = null;
  constructor(
    private readonly paper: HTMLElement,
    private readonly viewport: HTMLElement,
    private readonly page: {width: number; height: number},
    private readonly options: ZoomOptions,
  ) {
    viewport.addEventListener('wheel', event => {
      if (!event.ctrlKey) return;
      event.preventDefault();
      if (options.native || this.safariScale !== null) return;
      const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewport.clientHeight : 1);
      this.queue(Math.exp(-delta * .01), {x: event.clientX, y: event.clientY});
    }, {passive: false});
    for (const name of ['gesturestart', 'gesturechange', 'gestureend'] as const) {
      viewport.addEventListener(name, event => {
        event.preventDefault();
        if (options.native) return;
        const gesture = event as Event & {scale: number; clientX: number; clientY: number};
        if (name === 'gestureend') {this.safariScale = null; return;}
        if (!Number.isFinite(gesture.scale) || gesture.scale <= 0) return;
        const previous = this.safariScale ?? gesture.scale;
        this.safariScale = gesture.scale;
        if (name === 'gesturechange') this.queue(gesture.scale / previous, {x: gesture.clientX, y: gesture.clientY});
      }, {passive: false});
    }
    window.addEventListener('livemitschrift-native-zoom', event => {
      if (!options.native) return;
      const sample = (event as CustomEvent<unknown>).detail as {phase?: string; magnification?: number; x?: number; y?: number} | null;
      if (!sample || ![sample.x, sample.y, sample.magnification].every(value => typeof value === 'number' && Number.isFinite(value))) return;
      const rect = viewport.getBoundingClientRect();
      if (sample.x! < rect.left || sample.x! > rect.right || sample.y! < rect.top || sample.y! > rect.bottom) return;
      if (sample.phase === 'change' || sample.phase === 'start') this.queue(1 + sample.magnification!, {x: sample.x!, y: sample.y!});
    });
    const touches = (event: TouchEvent): void => {
      if (event.touches.length !== 2) {this.touch = null; return;}
      event.preventDefault();
      const [a, b] = [event.touches[0]!, event.touches[1]!];
      const next = {distance: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), center: {x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2}};
      if (this.touch && this.touch.distance > 0) this.queue(next.distance / this.touch.distance, next.center, this.touch.center);
      this.touch = next;
    };
    viewport.addEventListener('touchstart', touches, {passive: false});
    viewport.addEventListener('touchmove', touches, {passive: false});
    viewport.addEventListener('touchend', touches, {passive: false});
    viewport.addEventListener('touchcancel', () => {this.touch = null;}, {passive: true});
    window.addEventListener('blur', () => {this.cancel(); this.touch = null; this.safariScale = null;});
  }
  get preferences(): ZoomPreferences {return {...this.state};}
  get value(): string {return this.state.value;}
  get locked(): boolean {return this.state.locked;}
  get label(): string {return `${Math.round(this.paper.getBoundingClientRect().width / this.page.width * 100)} %`;}
  /** Current magnification in percent, also for the named modes. */
  get percent(): number {return this.paper.getBoundingClientRect().width / this.page.width * 100;}
  /** Short state for the zoom button: a named mode or the percentage. */
  get modeLabel(): string {return this.state.value === 'page' ? 'Ganze Seite' : this.state.value === 'fit' ? 'Fensterbreite' : this.label;}
  /** One zoom step up or down, kept centered. */
  step(direction: 1 | -1): void {this.set(String(zoomStep(this.percent, direction)));}
  configure(value: unknown): void {this.state = zoomPreferences(value); this.resize(); if (this.state.locked && MODES.includes(this.state.value)) {this.state.value = String(this.paper.getBoundingClientRect().width / this.page.width * 100); this.resize();}}
  /**
   * Paper width in CSS pixels for "whole page": the document height of the used
   * page (slide and annotations) maps to the viewport's inner height, so
   * width = innerHeight * pageWidth / contentHeight. An empty page fits the width.
   */
  private pageModeWidth(): string {
    const slide = this.options.contentHeight?.() ?? null;
    if (!slide || slide <= 0) return '100%';
    const style = getComputedStyle(this.viewport);
    const height = this.viewport.clientHeight - parseFloat(style.paddingTop || '0') - 4;
    return `min(100%, ${Math.max(100, height * this.page.width / slide)}px)`;
  }
  resize(): void {
    this.paper.style.width = this.state.value === 'fit' ? '100%' : this.state.value === 'page' ? this.pageModeWidth() : `${this.page.width * Number(this.state.value) / 100}px`;
    const width = this.paper.getBoundingClientRect().width;
    if (width) this.paper.style.height = `${this.page.height * width / this.page.width}px`;
  }
  private center(): Position {const rect = this.viewport.getBoundingClientRect(); return {x: rect.left + this.viewport.clientWidth / 2, y: rect.top + this.viewport.clientHeight / 2};}
  set(value: string): void {
    if (this.locked) return;
    this.cancel(); this.apply(zoomPreferences({value}).value, this.center(), this.center());
  }
  /**
   * "Ganze Seite": one fixed magnification at which the used page (slide and
   * annotations) fits the window, shown from the top. Later content does not
   * change it; choosing it again fits again.
   */
  fitPage(): void {
    if (this.locked) return;
    this.cancel();
    const previous = this.state.value;
    this.state.value = 'page'; this.resize();
    const percent = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, this.percent));
    this.state.value = previous; this.resize();
    this.apply(String(Math.round(percent * 10) / 10), this.center(), this.center());
    this.viewport.scrollTop = 0; this.viewport.scrollLeft = 0;
  }
  setLocked(locked: boolean): void {
    this.cancel(); this.options.beforeChange?.();
    // Freeze the actual magnification, including a currently fitted page.
    if (locked && MODES.includes(this.value)) this.state.value = String(this.paper.getBoundingClientRect().width / this.page.width * 100);
    this.state.locked = locked; this.resize(); this.options.changed();
  }
  private cancel(): void {if (this.frame !== null) cancelAnimationFrame(this.frame); this.frame = null; this.pending = null;}
  private queue(factor: number, to: Position, from = to): void {
    if (this.locked || this.options.enabled?.() === false || document.querySelector('dialog[open]') || !Number.isFinite(factor) || factor <= 0) return;
    if (Math.abs(factor - 1) < 1e-8 && from.x === to.x && from.y === to.y) return;
    this.options.gesture?.();
    if (this.pending) {this.pending.factor *= factor; this.pending.to = to;}
    else this.pending = {factor, from, to};
    if (this.frame !== null) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = null; const pending = this.pending; this.pending = null;
      if (!pending || this.locked || this.options.enabled?.() === false || document.querySelector('dialog[open]')) return;
      const percent = this.paper.getBoundingClientRect().width / this.page.width * 100;
      this.apply(String(Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, percent * pending.factor))), pending.from, pending.to);
    });
  }
  private apply(value: string, from: Position, to: Position): void {
    this.options.beforeChange?.();
    const anchor = zoomAnchor(this.paper.getBoundingClientRect(), this.page.width, from);
    this.state.value = value; this.resize();
    const delta = zoomScrollDelta(this.paper.getBoundingClientRect(), this.page.width, anchor, to);
    this.viewport.scrollLeft += delta.x; this.viewport.scrollTop += delta.y;
    this.options.changed();
  }
}

interface ZoomMenuOptions {
  /** Show the desktop keyboard shortcuts next to the entries. */
  shortcuts?: boolean;
}
/**
 * A small menu below (or beside a vertical rail) the zoom button instead of a
 * dialog: whole page, window width, steps and the lock. It closes on a choice,
 * Escape, a click elsewhere, blur or resize; steps keep it open.
 */
export function openZoomMenu(zoom: ViewportZoom, anchor: HTMLElement, options: ZoomMenuOptions = {}): void {
  // A second click on the zoom button closes the menu.
  const open = document.querySelector('.zoom-menu');
  if (open) { open.dispatchEvent(new Event('close')); return; }
  const menu = document.createElement('div');
  menu.className = 'toolbar-menu zoom-menu';
  menu.setAttribute('role', 'menu');
  menu.setAttribute('aria-label', 'Zoom');
  const close = (): void => {
    menu.remove();
    document.removeEventListener('pointerdown', outside, true);
    window.removeEventListener('keydown', escape, true);
    window.removeEventListener('blur', close); window.removeEventListener('resize', close);
  };
  const outside = (event: PointerEvent): void => { if (!menu.contains(event.target as Node) && !anchor.contains(event.target as Node)) close(); };
  const escape = (event: KeyboardEvent): void => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); anchor.focus(); } };
  menu.addEventListener('close', close);
  const entry = (mode: 'page' | 'fit', label: string, key: string, description: string): HTMLButtonElement => {
    const node = document.createElement('button');
    node.type = 'button'; node.dataset.zoom = mode; node.title = description;
    node.setAttribute('role', mode === 'fit' ? 'menuitemradio' : 'menuitem');
    const text = document.createElement('span'); text.textContent = label; node.append(text);
    if (options.shortcuts) { const hint = document.createElement('kbd'); hint.textContent = key; node.append(hint); }
    node.addEventListener('click', () => { if (mode === 'page') zoom.fitPage(); else zoom.set(mode); close(); });
    return node;
  };
  const page = entry('page', 'Ganze Seite', '⌘9', 'Alles auf der Seite ohne Scrollen zeigen: Folie, Striche, Bilder und Textfelder.');
  const fit = entry('fit', 'Fensterbreite', '⌘0', 'Die Seite an die Fensterbreite anpassen.');
  const steps = document.createElement('div'); steps.className = 'zoom-steps';
  const value = document.createElement('output'); value.setAttribute('aria-live', 'polite');
  const stepButton = (direction: 1 | -1): HTMLButtonElement => {
    const node = document.createElement('button');
    node.type = 'button'; node.dataset.zoomStep = String(direction); node.textContent = direction > 0 ? '+' : '−';
    node.setAttribute('aria-label', direction > 0 ? 'Größer' : 'Kleiner');
    node.title = (direction > 0 ? 'Eine Stufe größer' : 'Eine Stufe kleiner') + (options.shortcuts ? (direction > 0 ? ' (⌘+).' : ' (⌘−).') : '.');
    node.addEventListener('click', () => { zoom.step(direction); sync(); });
    return node;
  };
  const smaller = stepButton(-1), larger = stepButton(1);
  steps.append(smaller, value, larger);
  const lockLabel = document.createElement('label'); lockLabel.className = 'zoom-lock';
  const lock = document.createElement('input'); lock.type = 'checkbox'; lock.setAttribute('role', 'switch'); lock.dataset.zoom = 'lock';
  lockLabel.title = lock.title = 'Aktuelle Vergrößerung sperren. Zwei-Finger-Gesten und Zoomauswahl verändern sie dann nicht.';
  lockLabel.append(document.createTextNode('Zoom fixieren'), lock);
  lock.addEventListener('change', () => { zoom.setLocked(lock.checked); sync(); });
  const sync = (): void => {
    value.textContent = zoom.label;
    for (const node of [page, fit, smaller, larger]) node.disabled = zoom.locked;
    fit.setAttribute('aria-checked', String(zoom.value === 'fit'));
    lock.checked = zoom.locked;
  };
  const separator = (): HTMLHRElement => document.createElement('hr');
  menu.append(page, fit, separator(), steps, separator(), lockLabel);
  document.body.append(menu);
  sync();
  // Below a horizontal bar or panel; beside a vertical rail.
  const rect = anchor.getBoundingClientRect(), host = anchor.closest('.toolbar-host');
  const beside = host !== null && getComputedStyle(host).flexDirection === 'column';
  const left = beside ? rect.right + 6 : rect.left, top = beside ? rect.top : rect.bottom + 6;
  menu.style.left = `${Math.max(8, Math.min(left, window.innerWidth - menu.offsetWidth - 8))}px`;
  menu.style.top = `${Math.max(8, Math.min(top, window.innerHeight - menu.offsetHeight - 8))}px`;
  document.addEventListener('pointerdown', outside, true);
  window.addEventListener('keydown', escape, true);
  window.addEventListener('blur', close); window.addEventListener('resize', close);
  (zoom.locked ? lock : page).focus();
}
