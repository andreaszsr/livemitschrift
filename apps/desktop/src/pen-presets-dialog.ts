import {button} from '@livemitschrift/ui';
import {penPreferences} from './pen-presets.js';
import type {PenPreferences} from './pen-presets.js';
import {text as t} from './messages.js';

/** Edit a draft; closing the dialog without applying never changes drawing. */
export function penPresetsForm(dialog: HTMLDialogElement, current: PenPreferences,
    save: (next: PenPreferences) => void): void {
    let colors = [...current.colors], widths = [...current.widths], markerColors = [...current.markerColors], markerWidths = [...current.markerWidths], nibWidths = [...current.nibWidths];
    const form = document.createElement('form');
    form.className = 'pen-presets-form';
    const hint = document.createElement('p');
    hint.textContent = t().presetsIntro;
    dialog.append(hint, form);
    const render = (): void => {
        form.replaceChildren();
        const columns = document.createElement('div'); columns.className = 'pen-presets-columns';
        const group = (title: string): HTMLFieldSetElement => {
            const field = document.createElement('fieldset'), legend = document.createElement('legend');
            legend.textContent = title; field.append(legend); columns.append(field); return field;
        };
        const paletteEditor = (title: string, kind: string, get: () => string[]): void => {
            const colors = get();
            const palette = group(title);
            colors.forEach((value, index) => {
                const row = document.createElement('div'); row.className = 'pen-preset-row';
                const label = document.createElement('label'); label.textContent = t().presetColor(index + 1);
                const input = document.createElement('input'); input.type = 'color'; input.value = value;
                input.title = t().presetColorHint;
                input.dataset.penColor = `${kind}-${index}`;
                const hex = document.createElement('input'); hex.type = 'text'; hex.value = value;
                hex.required = true; hex.pattern = '#[a-fA-F0-9]{6}'; hex.maxLength = 7;
                hex.setAttribute('aria-label', t().presetColorValue(index + 1)); hex.dataset.penColorHex = `${kind}-${index}`;
                hex.title = t().presetColorValueHint;
                hex.addEventListener('input', () => {colors[index] = hex.value.toLowerCase(); if (hex.checkValidity()) input.value = hex.value;});
                input.addEventListener('input', () => {colors[index] = input.value; hex.value = input.value;}); label.append(input, hex);
                const remove = button(t().presetColorRemove(index + 1), 'close', () => {colors.splice(index, 1); render();});
                remove.title = t().presetColorRemoveHint;
                remove.disabled = colors.length === 1; row.append(label, remove); palette.append(row);
            });
            const addColor = button(t().presetColorAdd, 'plus', () => {
                let value = 0;
                const hex = (): string => `#${value.toString(16).padStart(6, '0')}`;
                while (colors.includes(hex())) value++;
                colors.push(hex());
                render();
                const input = form.querySelector<HTMLInputElement>(`[data-pen-color-hex="${kind}-${colors.length - 1}"]`);
                input?.focus(); input?.select();
            });
            addColor.append(document.createTextNode(t().presetColorAdd)); palette.append(addColor);
            addColor.title = t().presetColorAddHint;
        };
        paletteEditor(t().presetColors, 'pen', () => colors);
        paletteEditor(t().presetMarkerColors, 'marker', () => markerColors);
        const widthEditor = (title: string, kind: string, get: () => number[]): void => {
            const widths = get();
            const sizes = group(title);
            widths.forEach((value, index) => {
                const row = document.createElement('div'); row.className = 'pen-preset-row';
                const label = document.createElement('label'); label.textContent = t().presetWidth(index + 1);
                const input = document.createElement('input'); input.type = 'number'; input.min = '.5'; input.max = '20'; input.step = 'any';
                input.title = t().presetWidthHint;
                input.required = true; input.value = Number.isFinite(value) ? String(value) : ''; input.dataset.penWidth = `${kind}-${index}`;
                input.addEventListener('input', () => {widths[index] = input.valueAsNumber;}); label.append(input);
                const remove = button(t().presetWidthRemove(index + 1), 'close', () => {widths.splice(index, 1); render();});
                remove.title = t().presetWidthRemoveHint;
                remove.disabled = widths.length === 1; row.append(label, remove); sizes.append(row);
            });
            const addWidth = button(t().presetWidthAdd, 'plus', () => {
                widths.push(NaN); render();
                form.querySelector<HTMLInputElement>(`[data-pen-width="${kind}-${widths.length - 1}"]`)?.focus();
            });
            addWidth.append(document.createTextNode(t().presetWidthAddShort)); sizes.append(addWidth);
            addWidth.title = t().presetWidthAddHint;
        };
        widthEditor(t().presetWidths, 'pen', () => widths);
        widthEditor(t().presetNibWidths, 'nib', () => nibWidths);
        widthEditor(t().presetMarkerWidths, 'marker', () => markerWidths);
        const error = document.createElement('p'); error.id = 'pen-presets-error'; error.setAttribute('role', 'alert'); error.hidden = true;
        const actions = document.createElement('div'); actions.className = 'dialog-actions';
        const reset = document.createElement('button'); reset.type = 'button'; reset.textContent = t().presetDefaults;
        reset.title = t().presetDefaultsHint;
        reset.addEventListener('click', () => {const defaults = penPreferences(null); colors = defaults.colors; widths = defaults.widths; markerColors = defaults.markerColors; markerWidths = defaults.markerWidths; nibWidths = defaults.nibWidths; render();});
        const cancel = document.createElement('button'); cancel.type = 'button'; cancel.textContent = t().cancel; cancel.addEventListener('click', () => dialog.close());
        cancel.title = t().presetCancelHint;
        const submit = document.createElement('button'); submit.type = 'submit'; submit.className = 'primary'; submit.textContent = t().presetApply;
        submit.title = t().presetApplyHint;
        actions.append(reset, cancel, submit); form.append(columns, error, actions);
    };
    form.addEventListener('submit', event => {
        event.preventDefault();
        if (!form.reportValidity()) return;
        if (new Set(colors).size !== colors.length || new Set(widths).size !== widths.length || new Set(markerColors).size !== markerColors.length || new Set(markerWidths).size !== markerWidths.length || new Set(nibWidths).size !== nibWidths.length) {
            const error = form.querySelector<HTMLElement>('#pen-presets-error')!;
            error.textContent = t().presetDuplicates; error.hidden = false; return;
        }
        save(penPreferences({...current, colors, widths, markerColors, markerWidths, nibWidths})); dialog.close();
    });
    render();
}
