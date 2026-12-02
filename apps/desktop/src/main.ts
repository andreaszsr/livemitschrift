import { chooseLocale, currentLocale, setLocale } from '@livemitschrift/core';
import { localize } from '@livemitschrift/ui';
import { desktopStorageAvailable } from './local-store.js';
import { loadLibrary } from './notebook-store.js';
import { LANGUAGE_KEY, startup, systemLanguages } from './language.js';
import { text } from './messages.js';

/**
 * Choose the UI language before the editor renders anything: the saved choice,
 * otherwise the macOS languages. Failures fall back silently; the editor loads
 * the library again and reports any storage error itself.
 */
async function start(): Promise<void> {
    let choice: string | undefined;
    startup.languages = navigator.languages ?? [navigator.language];
    if (desktopStorageAvailable()) {
        try { choice = (await loadLibrary()).preferences[LANGUAGE_KEY]; } catch { /* reported by the editor */ }
        try { const languages = await systemLanguages(); if (languages.length) startup.languages = languages; } catch { /* keep the WebView languages */ }
    }
    setLocale(chooseLocale(choice, startup.languages));
    document.documentElement.lang = currentLocale();
    for (const key of localize(document, text())) console.error(`Missing message: ${key}`);
    await import('./editor.js');
}
void start();
