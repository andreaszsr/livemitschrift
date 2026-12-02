import { invoke } from '@tauri-apps/api/core';
import type { Locale } from '@livemitschrift/core';

/** App preference with the chosen language; empty or missing means "follow the system". */
export const LANGUAGE_KEY = 'language';

/** Each language is named in itself, so users find theirs in any interface language. */
export const LANGUAGE_NAMES: Record<Locale, string> = {de: 'Deutsch', en: 'English'};

/** The system's preferred languages, read once at start-up (see main.ts). */
export const startup = {languages: [] as readonly string[]};

/** macOS languages from the Rust layer; WKWebView would report the app bundle's language instead. */
export function systemLanguages(): Promise<string[]> {
    return invoke('preferred_languages');
}
