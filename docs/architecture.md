# Architecture

LiveMitschrift is an offline-first macOS handwriting app for university teaching.
One lecturer owns and writes each notebook. Students read it through a
notebook-specific browser link and either browse on their own or follow the
lecturer's current page and scroll position. Students do not log in, and the
system does not support collaborative editing.

## Guiding constraints

- The app starts, draws and saves without a network connection. Local input
  never waits for network delivery.
- Strokes are stored in device-independent document coordinates. Alignment is
  therefore preserved at any zoom level.
- Original PDFs are stored separately from the handwriting on top of them.
- The desktop is the single, authoritative writer. A server snapshot never
  replaces unsynchronized local edits. This is why no CRDT is used.

## User interface languages

- German and English. `packages/core/src/i18n.ts` holds the active language and
  chooses it from an explicit choice or the system/browser languages; other
  languages get English.
- Each package keeps its texts in a `messages.ts` with one catalogue per
  language. German is the reference; the English catalogue has the type
  `typeof de`, so missing keys fail the build. Texts with parameters are
  functions. Tests also compare the catalogues at runtime.
- Static markup (`frontend/notebook.html`, `apps/desktop/index.html`) names its
  texts with `data-i18n`,
  `data-i18n-title` and `data-i18n-label`; `localize()` in `packages/ui` fills
  them in.
- The language is chosen once at start-up. Switching stores the choice and
  reloads the page. The desktop app first saves all edits and preferences, as
  when quitting, and stores the choice as an app preference in SQLite. It reads
  the macOS languages through the Rust layer, because WKWebView reports the
  app bundle's language. The native smoke tests run in German.
- The Rust layer reports known problems as codes (`LM:<code>[:<number>]`),
  which `errorText()` in `apps/desktop/src/messages.ts` translates. The server
  already reports WebSocket close codes and HTTP status codes, which the app
  translates the same way.
- Pages without scripts (landing page, maintenance page) show both languages.
  Operator tools and logs are English only.

## Components

| Directory | Responsibility |
| --- | --- |
| `packages/core` | Document coordinates, stroke geometry, tools, selection, wire data. No UI or network code. |
| `packages/pdf` | PDF rendering (pdf.js), thumbnails and vector PDF export |
| `packages/ui` | Shared toolbar, drawer and zoom UI |
| `apps/desktop` | Tauri v2 editor (TypeScript UI, Rust platform layer, AppKit tablet adapter, SQLite, outbox) |
| `frontend` | Read-only browser viewer |
| `backend` | FastAPI/WebSocket synchronization server with SQLite storage |
| `deploy` | Docker Compose with Caddy HTTPS proxy, configuration templates; `deploy/vm` for a VM behind an existing proxy (nginx, nftables, `lmctl`) |

### Desktop

- **Input.** The macOS AppKit adapter reports the actual tablet identity,
  pressure, timestamps and button state to the WebView.
  - Real pen pressure is never inferred from mouse events.
  - The lower stylus button acts as a temporary eraser.
  - Pinch zoom can be locked.
  - Hold-to-straighten: when the pen rests at the end of a pen or marker stroke,
    the stroke becomes a straight line whose end follows the pen until pen-up.
    Readers already saw the freehand ink, so it is ended and removed with an
    edit; the line is then sent as an ordinary two-point stroke.
  - Shapes (rectangle, circle, quadrant axes, axis cross) are built in
    `packages/core/src/shapes.ts` as ordinary polylines with uniform pressure
    and committed on pen-up as one undoable insert edit; axis ticks and arrow
    heads are detours within the axis stroke. Snapping rounds defining points
    to the page's grid spacing (5 mm without a grid); it also applies to the
    ends of hold-to-straighten lines.
  - Without the adapter (the experimental Windows build, #95) `PenInput` in
    `packages/core` reads Pointer Events; Windows Ink must be on. It mirrors the
    adapter: the barrel button and the eraser end erase temporarily, the context
    menu is suppressed, and a stroke whose release got lost never blocks later
    input. Chromium on Windows reports pen positions in whole pixels, so pen
    positions are averaged over the last four samples (about 15 ms at 240
    samples/s) before they are stored; strokes still start and end at the
    reported positions.
- **Rendering.** Strokes are smoothed when drawn; the stored points stay unchanged.
  - Calligraphy ink stores its nib angle per stroke (`nibAngle`). `nib.ts` derives
    the filled shape from the points for canvas, thumbnails and PDF export.
  - Page grid: a CSS background layer below the PDF and ink canvases, sized in
    container query units of the paper, so it zooms without redrawing
    (`GridLayer` in `packages/ui`, shared by editor and reader view). The grid is
    part of the notebook: an optional `grid` on notebook, topic and page, the
    innermost one wins. It is stored in `grid` columns (schema version 3),
    synchronized with structure changes and backed up. On the first start, 0.7
    moves the private grid preferences of earlier releases into these columns.
    Readers can hide the grid; this is a browser preference. The reader's PDF
    export draws it while shown, the desktop export never does.
- **Storage.** SQLite holds notebooks, topics and pages, including pages that
  grow downward as the lecturer writes.
  - Folders: one level, listed before the topics without a folder. They live in a
    `folders` table, topics point to them (`topics.folder_id`, schema version 3,
    migrated additively; release 0.6 cannot open a migrated database). The topic
    order stays one list per notebook. Which folders are closed is a local
    preference. Deleting a folder deletes its topics in the same transaction.
    A notebook is never empty: deleting every topic adds a blank one in that
    transaction, so the protocol and the viewer need no empty state.
    Notebooks without folders keep their JSON form and their backup version (1 or 2).
  - Supported operations: whole-stroke erasing, undo/redo, lasso move,
    copy/cut/paste.
  - Local copies of imported PDFs.
  - Page images: content-addressed PNG/JPEG files next to the PDF copies
    (header-checked, at most 10 MB and 4096 px); placements live in an `images`
    table (schema version 2, migrated additively from version 1; release 0.2
    cannot open a migrated database). Images lie above the PDF and below the
    ink, newest on top; moves and resizes are remove + insert edits like lasso
    moves. The editor re-encodes inserted images (≤ 2400 px, JPEG or PNG with
    transparency), dropping EXIF metadata.
  - Text boxes: position, width, plain text, size, colour and a code flag in a
    `texts` table (same schema version 2). The height is never stored: it
    follows from `layoutText` in `packages/core`, which breaks lines only at
    spaces using the advance widths of the bundled fonts
    (`text-metrics.ts`). The editor, the reader view (`TextLayer`) and PDF
    exports draw exactly those lines without kerning or ligatures, so text
    wraps identically everywhere. Text is inserted as text nodes and safe
    links only; links in the app open externally (`open_link`, https and
    mailto only) and only from a selected box.
  - PDF export and portable `.livemitschrift` backups (format version 2 with
    `image/` entries or text boxes when a notebook has them; version 1
    otherwise). Exports embed the text box fonts with fontkit and add link
    annotations.
  - PDF export writes into a folder the user chose; the folder (per notebook)
    and the last exported page (per topic) are local preferences. The Rust
    command accepts only a plain file name and asks before replacing a file.
- **Failure safety.** A failed save keeps the pending edits. A failed load never
  overwrites stored data. Quitting the app finalizes and flushes the current ink.
- **Outbox.** Each local edit and its outgoing operation are written in the same
  SQLite transaction. An operation stays in the outbox until the server
  acknowledges it. Retries are idempotent.
- **Credentials.** Publisher keys are optionally stored in the macOS Keychain.
  - Automatic startup reads only silently and never shows Keychain UI.
  - After an explicit load that needed approval, the app replaces the entry, so
    the running build becomes its creator and later starts read it silently.
  - If approval is needed, publishing waits until the user explicitly loads the
    key or enters it.

### Synchronization protocol

1. The publisher authenticates in the first WebSocket frame and then sends
   `hello`. The hello message carries the notebook's private capability, its
   sequence number and its head.
2. The server compares sequence and head and requests any operations it is
   missing.
3. If the server has no base for the notebook, a staged recovery takes place.
   The publisher sends metadata and then each page, and the server commits the
   result atomically.
4. PDF and image assets are immutable and identified by their SHA-256 hash.
   The publisher uploads them before the operations that reference them; image
   edits are sent only as durable commits, never as transient live events, so
   readers never see a reference to a missing file. Pages and edits without
   images keep their previous JSON form, so stroke-only traffic is unchanged.
5. Readers receive the notebook structure and the content of the page they have
   selected, not every page.
   - Cached pages are checked against their revision before reuse.
   - Live ink, viewport and laser-pointer messages are transient. Only
     acknowledged, completed operations count as confirmed server data.
6. In Follow mode, the reader tracks the lecturer's page and the top of the
   visible document area, never the pen position. Each reader keeps its own zoom.
7. Readers can export the selected topic as a vector PDF.
   - The export loads complete confirmed pages one after another.
   - It does not change the reader's live subscription.
8. Readers can pin private text notes to a page position (document
   coordinates). Notes live only in the browser's `localStorage`, keyed by the
   notebook link, and in files the reader saves; the notes code never uses the
   network. Notes on pages the lecturer deleted are kept and listed separately.
   The reader's PDF export can add them as standard PDF Text annotations
   (UTF-16 contents) on the A4 slice of their position and, independently,
   as footnote-style numbers plus a printable text page per notebook page.

### Server

- **Process model.** One FastAPI process with one SQLite database. An exclusive
  lock on the data directory rejects a second process. In-memory socket state is
  intentionally not shared, so the server does not scale horizontally.
- **Accounts.** Lecturer accounts have personal, revocable keys. The configured
  operator key acts as the built-in `admin` account.
- **Ownership.** Each notebook has one owner. See [SECURITY.md](../SECURITY.md).
- **TLS.** TLS terminates at Caddy. Forwarded headers are trusted only from
  Caddy's fixed private address. The backend publishes no host port.
- **Text boxes** are part of the page metadata like image placements; the
  server validates their fields and length (at most 5000 characters, 50 boxes
  per page) and keeps them across structure changes.
- **Images.** Placements are part of the page metadata; files share the assets
  table (column `kind`, added without a schema version change so a 0.2 server
  can still open the database). Readers get only images a page currently shows,
  with a fixed media type and `nosniff`.
- **Limits.** Frame, transfer, page, PDF and image sizes are bounded, as are queues,
  connection counts, request rates and database size. The defaults are in
  [deployment](deployment.md#limits-and-monitoring).

## Operational assumptions

- The design target is one lecturer per notebook and up to about 50 simultaneous
  readers per lecture. Local tests with 50 readers through HTTPS passed; see
  [testing](testing.md#load-and-container-tests).
- Pausing sharing stops uploads but keeps confirmed notes readable. Withdrawing a
  notebook deletes its server content and permanently blocks its identity. Copies
  that readers have already downloaded cannot be revoked.
- Synchronization is not a backup. Keep independent backups and the original PDFs.
