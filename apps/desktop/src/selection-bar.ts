import { button } from '@livemitschrift/ui';
import { text as t } from './messages.js';

export interface SelectionBarAction {
  label: string;
  icon: string;
  description: string;
  run(): void;
}
export interface SelectionBounds { left: number; top: number; right: number; bottom: number }

const units = (value: number): string => `calc(100cqw * ${value / 1200})`;

/**
 * A small floating bar for the current selection (strokes, an image or a text
 * box), so copying, cutting, deleting and editing do not depend on shortcuts
 * or double taps. It sits above the selection in document units, so it moves
 * and zooms with the page, and below it when there is no room above in view.
 */
export class SelectionBar {
  private readonly root = document.createElement('div');

  constructor(private readonly paper: HTMLElement) {
    this.root.className = 'selection-bar';
    this.root.setAttribute('role', 'toolbar');
    this.root.setAttribute('aria-label', t().selection);
    this.root.hidden = true;
    // Keep the pen and the selection: a press on the bar must not start drawing or deselect.
    this.root.addEventListener('pointerdown', event => event.stopPropagation());
    paper.append(this.root);
  }

  show(bounds: SelectionBounds, actions: SelectionBarAction[]): void {
    this.root.replaceChildren(...actions.map(action => {
      const node = button(action.label, action.icon, action.run, action.description);
      node.append(document.createTextNode(action.label));
      return node;
    }));
    this.root.style.left = units(Math.max(0, bounds.left));
    this.root.style.top = units(bounds.top);
    this.root.dataset.bottom = String(bounds.bottom);
    this.root.classList.remove('below');
    this.root.hidden = false;
    const view = (this.paper.closest('.viewport') ?? this.paper).getBoundingClientRect(), bar = this.root.getBoundingClientRect();
    if (bar.top < view.top + 4) {
      this.root.classList.add('below');
      this.root.style.top = units(bounds.bottom);
    }
  }

  hide(): void { this.root.hidden = true; }
}
