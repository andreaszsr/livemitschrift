import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {catalogProblems, setLocale} from '@livemitschrift/core';
import {desktopCatalogs, errorText, formatNumber} from '../.test-build/messages.js';

test('the desktop texts exist in every language', () => {
  assert.deepEqual(catalogProblems(desktopCatalogs), []);
});

test('every data-i18n key of index.html is a plain text in every language', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const keys = [...html.matchAll(/data-i18n(?:-title|-label)?="([^"]+)"/g)].map(match => match[1]);
  assert.ok(keys.length > 30);
  for (const key of keys) for (const [locale, messages] of Object.entries(desktopCatalogs))
    assert.equal(typeof messages[key], 'string', `${locale}: ${key}`);
});

test('error codes from the Rust layer are translated; other errors stay as they are', () => {
  assert.equal(errorText('LM:page-texts:50'), 'Höchstens 50 Textfelder pro Seite.');
  assert.equal(errorText(new Error('LM:last-notebook')), 'Das letzte Notizbuch kann nicht gelöscht werden.');
  assert.equal(errorText('disk I/O error'), 'disk I/O error');
  assert.equal(errorText('LM:unknown-code'), 'LM:unknown-code');
  try {
    setLocale('en');
    assert.equal(errorText('LM:page-images:20'), 'At most 20 images per page.');
    assert.equal(formatNumber(2.5), '2.5');
  } finally { setLocale('de'); }
  assert.equal(formatNumber(2.5), '2,5');
});

test('shortcut hints follow the platform', () => {
  // Node reports the host platform: CI on Windows and Linux checks the Strg/Ctrl
  // names, a Mac checks ⌘.
  const mac = /Mac/.test(navigator.platform || navigator.userAgent);
  assert.match(desktopCatalogs.de.copyHint, mac ? /⌘C/ : /Strg\+C/);
  assert.match(desktopCatalogs.en.zoomHint, mac ? /⌘9/ : /Ctrl\+9/);
  assert.match(desktopCatalogs.en.imageHint, mac ? /Finder/ : /Explorer/);
  if (!mac) for (const catalog of Object.values(desktopCatalogs))
    for (const value of Object.values(catalog)) if (typeof value === 'string') assert.doesNotMatch(value, /⌘|⌫/);
});
