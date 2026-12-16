import test from 'node:test';
import assert from 'node:assert/strict';
import {gridBackground} from '../dist/page-grid.js';

const squares = {style: 'squares', spacing: 5}, dots = {style: 'dots', spacing: 8}, off = {style: 'none', spacing: 5};

test('the grid scales with the paper width', () => {
    assert.equal(gridBackground(off), null);
    // Repeating gradients over the whole layer (no tiles), period = spacing in container units.
    const squares5 = gridBackground(squares)['background-image'];
    assert.match(squares5, /^repeating-linear-gradient\(to right, #dbe2ec -0\.5px 0\.5px, transparent 0\.5px calc\(calc\(100cqw \* 0\.0238\d+\) - 0\.5px\)\), repeating-linear-gradient\(to bottom/);
    assert.equal(gridBackground({style: 'lines', spacing: 10})['background-image'].includes('to right'), false);
    const dotted = gridBackground(dots);
    assert.match(dotted['mask-image'], /to right, #000 -1px 1px.*to bottom, #000 -1px 1px/);
    assert.equal(dotted['mask-composite'], 'intersect');
});
