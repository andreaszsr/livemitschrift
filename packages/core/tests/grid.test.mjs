import test from 'node:test';
import assert from 'node:assert/strict';
import { effectiveGrid, gridSpacingUnits, NO_GRID, parseGrid, validGrid, validNotebookSnapshot } from '../dist/index.js';

const squares = {style: 'squares', spacing: 5}, dots = {style: 'dots', spacing: 8}, off = {style: 'none', spacing: 5};

test('a page uses its own grid, else its topic grid, else the notebook default', () => {
  assert.deepEqual(effectiveGrid({}, {}, {}), NO_GRID);
  assert.deepEqual(effectiveGrid({grid: squares}, {}, {}), squares);
  assert.deepEqual(effectiveGrid({grid: squares}, {grid: dots}, {}), dots);
  assert.deepEqual(effectiveGrid({grid: squares}, {grid: dots}, {grid: off}), off);
});

test('grids are validated, stored choices fall back to no grid', () => {
  assert.equal(validGrid({style: 'hex', spacing: 5}), false);
  assert.equal(validGrid({style: 'lines', spacing: 7}), false);
  assert.deepEqual(parseGrid(JSON.stringify(dots)), dots);
  for (const text of [undefined, 'null', '{broken']) assert.deepEqual(parseGrid(text), NO_GRID);
  assert.ok(Math.abs(gridSpacingUnits(5) - 5 * 1200 / 210) < 1e-9);
});

test('snapshots accept optional grids on notebook, topic and page', () => {
  const snapshot = (book, topic, page) => ({type: 'notebook', position: {pageId: 'p', y: 0}, notebook: {id: 'n', title: 'N', ...book,
    topics: [{id: 't', title: 'T', ...topic, pages: [{id: 'p', title: 'P', width: 1200, height: 1600, background: null, strokes: [], nextOrder: 0, ...page}]}]}});
  assert.ok(validNotebookSnapshot(snapshot({}, {}, {})));
  assert.ok(validNotebookSnapshot(snapshot({grid: squares}, {grid: dots}, {grid: off})));
  const bad = {grid: {style: 'lines', spacing: 7}};
  for (const parts of [[bad, {}, {}], [{}, bad, {}], [{}, {}, bad]]) assert.equal(validNotebookSnapshot(snapshot(...parts)), false);
});
