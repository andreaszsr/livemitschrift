import { gridSpacingUnits } from '@livemitschrift/core';
import type { Grid } from '@livemitschrift/core';

/** Notebook page width in document units. */
const PAGE_WIDTH = 1200;

/** CSS properties set on the grid layer; every other grid property is cleared. */
const GRID_CSS_PROPERTIES = ['background-image', 'mask-image', 'mask-composite', '-webkit-mask-image', '-webkit-mask-composite'] as const;

/**
 * CSS for the grid layer. The period uses container query units of the paper
 * (100cqw = paper width = 1200 document units), so the grid zooms without
 * JavaScript. Repeating gradients span the whole layer: WebKit rounds the
 * size of background tiles to whole pixels, which would let a tiled grid drift
 * away from the snapping grid, while a gradient period stays fractional.
 * Lines and dots are centred on multiples of the spacing from the page's top
 * left corner. Dots are the intersection of vertical and horizontal stripes.
 */
export function gridBackground(grid: Grid): Partial<Record<typeof GRID_CSS_PROPERTIES[number], string>> | null {
    if (grid.style === 'none') return null;
    const cell = `calc(100cqw * ${gridSpacingUnits(grid.spacing) / PAGE_WIDTH})`;
    const stripes = (direction: string, color: string, half: number): string =>
        `repeating-linear-gradient(${direction}, ${color} -${half}px ${half}px, transparent ${half}px calc(${cell} - ${half}px))`;
    const line = '#dbe2ec';
    switch (grid.style) {
        case 'squares': return {'background-image': `${stripes('to right', line, .5)}, ${stripes('to bottom', line, .5)}`};
        case 'lines': return {'background-image': stripes('to bottom', line, .5)};
        case 'dots': {
            const mask = `${stripes('to right', '#000', 1)}, ${stripes('to bottom', '#000', 1)}`;
            return {'background-image': 'linear-gradient(#aeb9c9, #aeb9c9)', 'mask-image': mask, 'mask-composite': 'intersect',
                '-webkit-mask-image': mask, '-webkit-mask-composite': 'source-in'};
        }
    }
}

/** The bottom layer of the paper, below PDF and ink, shared by editor and reader view. */
export class GridLayer {
    private readonly layer = document.createElement('div');
    constructor(paper: HTMLElement) {
        this.layer.className = 'page-grid';
        this.layer.hidden = true;
        paper.prepend(this.layer);
    }
    render(grid: Grid): void {
        const css = gridBackground(grid);
        this.layer.hidden = !css;
        for (const property of GRID_CSS_PROPERTIES) this.layer.style.setProperty(property, css?.[property] ?? '');
    }
}
