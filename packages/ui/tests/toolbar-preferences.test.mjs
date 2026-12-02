import test from 'node:test';
import assert from 'node:assert/strict';
import {toolbarPreferences} from '../dist/index.js';

test('pinned actions from the "…" menu survive a reload; unknown ones are dropped', () => {
  const saved = {floating: false, pinned: ['zoom', 'language', 'removed']};
  assert.deepEqual(toolbarPreferences(saved, ['zoom'], false, ['zoom', 'language']).pinned, ['zoom', 'language']);
  assert.deepEqual(toolbarPreferences(saved, ['zoom'], false).pinned, ['zoom']);
});
