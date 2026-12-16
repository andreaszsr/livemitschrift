/**
 * Page grid chosen by the lecturer and published with the notebook. The grid of
 * a page is its own setting, else its topic's, else the notebook's default;
 * absent everywhere means no grid. `none` switches an inherited grid off.
 */

export const GRID_STYLES = ['squares', 'lines', 'dots'] as const;
export type GridStyle = typeof GRID_STYLES[number];
/** Spacing in millimetres on a page of A4 width. */
export const GRID_SPACINGS = [4, 5, 8, 10] as const;
export type GridSpacing = typeof GRID_SPACINGS[number];

export interface Grid { style: GridStyle | 'none'; spacing: GridSpacing }

export const NO_GRID: Grid = {style: 'none', spacing: 5};
/** Notebook page width in document units; it corresponds to 210 mm (A4 width). */
const PAGE_WIDTH = 1200, PAGE_WIDTH_MM = 210;

export function validGrid(value: unknown): value is Grid {
    if (!value || typeof value !== 'object') return false;
    const grid = value as Record<string, unknown>;
    return (grid.style === 'none' || GRID_STYLES.includes(grid.style as GridStyle)) && GRID_SPACINGS.includes(grid.spacing as GridSpacing);
}

export function parseGrid(text: string | undefined): Grid {
    try {
        const value: unknown = text ? JSON.parse(text) : null;
        return validGrid(value) ? {style: value.style, spacing: value.spacing} : NO_GRID;
    } catch { return NO_GRID; }
}

export function effectiveGrid(notebook: {grid?: Grid}, topic: {grid?: Grid} | undefined, page: {grid?: Grid}): Grid {
    return page.grid ?? topic?.grid ?? notebook.grid ?? NO_GRID;
}

/** Grid spacing in document units. */
export function gridSpacingUnits(spacing: GridSpacing): number {
    return spacing * PAGE_WIDTH / PAGE_WIDTH_MM;
}
