/**
 * UI languages. Each package keeps its own message catalogue per language,
 * with German as the reference: the English catalogue is typed as
 * `typeof de`, so the compiler reports missing or extra keys. Messages with
 * parameters are functions. The active language is chosen once at start-up;
 * changing it reloads the page instead of re-rendering every view.
 */
export const LOCALES = ['de', 'en'] as const;
export type Locale = typeof LOCALES[number];

let active: Locale = 'de';

export function isLocale(value: unknown): value is Locale {
    return typeof value === 'string' && (LOCALES as readonly string[]).includes(value);
}

/**
 * An explicit choice wins; otherwise the first supported language of the
 * system or browser preferences (BCP 47 tags such as "en-GB"). Other
 * languages get English, which more international readers understand.
 */
export function chooseLocale(choice: unknown, preferred: readonly string[]): Locale {
    if (isLocale(choice)) return choice;
    for (const tag of preferred) {
        const language = tag.toLowerCase().split('-')[0];
        if (isLocale(language)) return language;
    }
    return 'en';
}

export function setLocale(locale: Locale): void { active = locale; }
export function currentLocale(): Locale { return active; }

/** Messages of the active language, looked up on every call, so modules may read them before `setLocale`. */
export function catalog<T>(catalogs: Record<Locale, T>): () => T {
    return () => catalogs[active];
}

/**
 * Differences between catalogues (missing, extra or mistyped keys, empty
 * texts), for tests. The type check already catches most of them; this also
 * covers catalogues assembled at runtime.
 */
export function catalogProblems(catalogs: Record<Locale, object>): string[] {
    const reference = catalogs.de as Record<string, unknown>, problems: string[] = [];
    for (const locale of LOCALES) {
        const messages = catalogs[locale] as Record<string, unknown>;
        for (const key of Object.keys(reference))
            if (!(key in messages)) problems.push(`${locale}: missing ${key}`);
        for (const [key, value] of Object.entries(messages)) {
            if (!(key in reference)) problems.push(`${locale}: extra ${key}`);
            else if (typeof value !== typeof reference[key]) problems.push(`${locale}: ${key} is a ${typeof value}`);
            else if (typeof value === 'string' && !value.trim()) problems.push(`${locale}: ${key} is empty`);
        }
    }
    return problems;
}
