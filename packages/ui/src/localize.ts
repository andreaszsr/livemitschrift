/**
 * Fill static markup from a message catalogue: `data-i18n` sets the text,
 * `data-i18n-title` the tooltip and `data-i18n-label` the accessible name.
 * Values are inserted as text, never as HTML. Unknown keys are reported, so a
 * missing message shows up in tests instead of leaving the German default.
 */
export function localize(root: ParentNode, messages: object): string[] {
    const lookup = messages as Record<string, unknown>, missing: string[] = [];
    const value = (key: string): string | null => {
        const message = lookup[key];
        if (typeof message === 'string') return message;
        missing.push(key);
        return null;
    };
    for (const node of root.querySelectorAll<HTMLElement>('[data-i18n], [data-i18n-title], [data-i18n-label]')) {
        const text = node.dataset.i18n, title = node.dataset.i18nTitle, label = node.dataset.i18nLabel;
        if (text) { const message = value(text); if (message !== null) node.textContent = message; }
        if (title) { const message = value(title); if (message !== null) node.title = message; }
        if (label) { const message = value(label); if (message !== null) node.setAttribute('aria-label', message); }
    }
    return missing;
}
