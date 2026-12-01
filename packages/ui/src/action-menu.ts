import { icon } from './index.js';

export interface ActionMenuItem {
  label: string;
  description: string;
  /** An icon name, or a stroke width shown as a bar of that thickness. */
  icon?: string;
  strokeWidth?: number;
  checked?: boolean;
  /** Stable hook for tests and styling, e.g. the index of a width. */
  value?: string;
  run(): void;
}

/** The bar used for stroke widths in the toolbar and in menus. */
export function strokeWidthBar(width: number): string {
  const thickness = Math.min(12, 1 + width * .55), inset = 3 + thickness / 2;
  return `<svg class="pen-width-bar" viewBox="0 0 24 24" aria-hidden="true"><path d="M${inset} 12H${24 - inset}" fill="none" stroke="currentColor" stroke-width="${thickness.toFixed(2)}" stroke-linecap="round"/></svg>`;
}

/**
 * A small menu below a toolbar button (beside a vertical rail) instead of a
 * dialog. A choice, Escape, a click elsewhere, blur or resize closes it; a
 * second call while it is open just closes it.
 */
export function openActionMenu(anchor: HTMLElement, title: string, items: ActionMenuItem[]): void {
  const open = document.querySelector('.action-menu');
  if (open) { open.dispatchEvent(new Event('close')); return; }
  const menu = document.createElement('div');
  menu.className = 'toolbar-menu action-menu';
  menu.setAttribute('role', 'menu');
  menu.setAttribute('aria-label', title);
  const close = (): void => {
    menu.remove();
    document.removeEventListener('pointerdown', outside, true);
    window.removeEventListener('keydown', escape, true);
    window.removeEventListener('blur', close); window.removeEventListener('resize', close);
  };
  const outside = (event: PointerEvent): void => { if (!menu.contains(event.target as Node) && !anchor.contains(event.target as Node)) close(); };
  const escape = (event: KeyboardEvent): void => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); anchor.focus(); } };
  menu.addEventListener('close', close);
  for (const item of items) {
    const node = document.createElement('button');
    node.type = 'button'; node.title = item.description;
    node.setAttribute('role', 'menuitemradio');
    node.setAttribute('aria-checked', String(item.checked ?? false));
    if (item.value !== undefined) node.dataset.value = item.value;
    node.innerHTML = item.strokeWidth !== undefined ? strokeWidthBar(item.strokeWidth) : icon(item.icon ?? 'more');
    const text = document.createElement('span'); text.textContent = item.label; node.append(text);
    node.addEventListener('click', () => { close(); item.run(); });
    menu.append(node);
  }
  document.body.append(menu);
  const rect = anchor.getBoundingClientRect(), host = anchor.closest('.toolbar-host');
  const beside = host !== null && getComputedStyle(host).flexDirection === 'column';
  const left = beside ? rect.right + 6 : rect.left, top = beside ? rect.top : rect.bottom + 6;
  menu.style.left = `${Math.max(8, Math.min(left, window.innerWidth - menu.offsetWidth - 8))}px`;
  menu.style.top = `${Math.max(8, Math.min(top, window.innerHeight - menu.offsetHeight - 8))}px`;
  document.addEventListener('pointerdown', outside, true);
  window.addEventListener('keydown', escape, true);
  window.addEventListener('blur', close); window.addEventListener('resize', close);
  (menu.querySelector<HTMLButtonElement>('[aria-checked=true]') ?? menu.querySelector<HTMLButtonElement>('button'))?.focus();
}

/** The visible button of a toolbar action, or "…" when the action sits in the overflow menu. */
export function actionAnchor(id: string): HTMLElement {
  return [...document.querySelectorAll<HTMLElement>(`#toolbar [data-action="${id}"], #toolbar .toolbar-more`)].find(node => node.offsetParent !== null) ?? document.getElementById('toolbar')!;
}
