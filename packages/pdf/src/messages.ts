import { catalog } from '@livemitschrift/core';

/** Texts of PDF import, previews and export (including reader notes). */
const de = {
    pdfTooLarge: 'Die PDF darf höchstens 50 MB groß sein.',
    pdfTooManyPages: 'Die PDF darf höchstens 1000 Seiten enthalten.',
    previewTop: 'Vorschau des oberen Seitenbereichs',
    previewUnavailable: 'Vorschau nicht verfügbar',
    exportTooLong: 'Der Export umfasst mehr als 2000 Druckseiten. Bitte das Thema aufteilen.',
    exportFontsMissing: 'Die Schriften für Textfelder fehlen.',
    invalidCrop: 'Ungültiger PDF-Seitenausschnitt.',
    unsupportedRotation: 'Nicht unterstützte PDF-Seitendrehung.',
    invalidScale: 'Ungültige PDF-Skalierung.',
    noteTitle: (number: number) => `Notiz ${number}`,
    notesForPage: (topic: string, page: number) => `${topic} · Notizen zu Seite ${page}`,
};

const en: typeof de = {
    pdfTooLarge: 'The PDF must not be larger than 50 MB.',
    pdfTooManyPages: 'The PDF must not have more than 1000 pages.',
    previewTop: 'Preview of the top of the page',
    previewUnavailable: 'Preview not available',
    exportTooLong: 'The export would have more than 2000 printed pages. Please split the topic.',
    exportFontsMissing: 'The fonts for text boxes are missing.',
    invalidCrop: 'Invalid PDF page area.',
    unsupportedRotation: 'Unsupported PDF page rotation.',
    invalidScale: 'Invalid PDF scaling.',
    noteTitle: number => `Note ${number}`,
    notesForPage: (topic, page) => `${topic} · Notes on page ${page}`,
};

export const pdfCatalogs = {de, en};
export const text = catalog(pdfCatalogs);
