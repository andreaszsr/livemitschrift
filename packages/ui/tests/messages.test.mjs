import test from 'node:test';
import assert from 'node:assert/strict';
import {catalogProblems} from '@livemitschrift/core';
import {uiCatalogs} from '../dist/messages.js';

test('the toolbar and zoom texts exist in every language', () => {
  assert.deepEqual(catalogProblems(uiCatalogs), []);
});
