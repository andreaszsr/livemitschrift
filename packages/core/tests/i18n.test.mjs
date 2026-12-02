import test from 'node:test';
import assert from 'node:assert/strict';
import {catalog, catalogProblems, chooseLocale, currentLocale, setLocale} from '../dist/index.js';

test('an explicit choice wins, then the preferred languages, then English', () => {
  assert.equal(chooseLocale('en', ['de-DE']), 'en');
  assert.equal(chooseLocale(null, ['fr-FR', 'en-GB', 'de']), 'en');
  assert.equal(chooseLocale('xx', ['DE-at']), 'de');
  assert.equal(chooseLocale(undefined, ['fr', 'pl']), 'en');
  assert.equal(chooseLocale(null, []), 'en');
});

test('catalog follows the active language', () => {
  const text = catalog({de: {hello: 'Hallo'}, en: {hello: 'Hello'}});
  try {
    setLocale('en');
    assert.equal(currentLocale(), 'en');
    assert.equal(text().hello, 'Hello');
  } finally { setLocale('de'); }
  assert.equal(text().hello, 'Hallo');
});

test('catalogProblems reports missing, extra, mistyped and empty messages', () => {
  assert.deepEqual(catalogProblems({de: {a: 'A', b: () => 'B'}, en: {a: 'A', b: () => 'B'}}), []);
  assert.deepEqual(catalogProblems({de: {a: 'A', b: () => 'B', c: 'C'}, en: {a: ' ', b: 'B', d: 'D'}}),
    ['en: missing c', 'en: a is empty', 'en: b is a string', 'en: extra d']);
});
