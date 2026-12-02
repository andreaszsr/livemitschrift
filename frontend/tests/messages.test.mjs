import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {catalogProblems, setLocale} from '@livemitschrift/core';
import {viewerCatalogs} from '../dist/messages.js';
import {exportFilename} from '../dist/topic-export.js';

test('the reader texts exist in every language', () => {
  assert.deepEqual(catalogProblems(viewerCatalogs), []);
});

test('every data-i18n key of notebook.html is a plain text in every language', () => {
  const html = readFileSync(new URL('../notebook.html', import.meta.url), 'utf8');
  const keys = [...html.matchAll(/data-i18n(?:-title|-label)?="([^"]+)"/g)].map(match => match[1]);
  assert.ok(keys.length > 10);
  for (const key of keys) for (const [locale, messages] of Object.entries(viewerCatalogs))
    assert.equal(typeof messages[key], 'string', `${locale}: ${key}`);
});

test('texts follow the chosen language', () => {
  try {
    setLocale('en');
    assert.equal(exportFilename(''), 'Lecture notes.pdf');
  } finally { setLocale('de'); }
  assert.equal(exportFilename(''), 'Mitschrift.pdf');
});
