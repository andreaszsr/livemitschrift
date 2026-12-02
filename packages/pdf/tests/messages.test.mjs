import test from 'node:test';
import assert from 'node:assert/strict';
import {catalogProblems} from '@livemitschrift/core';
import {pdfCatalogs} from '../dist/messages.js';

test('the PDF texts exist in every language', () => {
  assert.deepEqual(catalogProblems(pdfCatalogs), []);
});
