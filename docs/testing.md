# Testing

The project has three kinds of tests:

- **Automated unit and integration tests** run in CI. See [Automated tests](#automated-tests).
- **Isolated native checks** drive the real macOS app with synthetic input. See [Isolated native checks](#isolated-native-checks-macos).
- **Manual checks** cover what needs real hardware: a Wacom tablet, a projector or phones. See [Manual checklist](#manual-checklist).

## Automated tests

```sh
npm test                                                     # TypeScript: core, ui, pdf, desktop, viewer
.venv/bin/python -m pytest -c backend/pyproject.toml backend/tests -q
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --locked
```

On some setups `cargo` is not on `PATH`. In that case use
`sh scripts/with-tools.sh cargo …`, which finds a project-local toolchain under
`.tools/`.

Add tests for logic that can be checked without hardware. This includes:

- coordinate transforms;
- stroke data and serialization;
- tools, selection and undo/redo;
- synchronization messages;
- persistence.

## Isolated native checks (macOS)

These scripts open real GUI windows, so run them from a logged-in desktop
session. They use temporary SQLite databases, fixture credentials and their own
loopback server.

**Never point them at real notebook data.** **Never distribute a build that has
test features enabled.**

```sh
.venv/bin/python -m pip install reportlab==5.1.0
.venv/bin/python scripts/create_pdf_test_slide.py
npm run icons --workspace @livemitschrift/desktop
npm run tauri --workspace @livemitschrift/desktop -- build --features workflow-smoke-test --bundles app
.venv/bin/python scripts/test_desktop_storage.py    # persistence, failed write/retry, quit, blocked load
.venv/bin/python scripts/test_desktop_workflow.py   # PDF pages, ink, eraser/undo, zoom, offline, Follow viewer
.venv/bin/python scripts/test_desktop_sync.py       # server restart, replay, late join
.venv/bin/python scripts/test_desktop_library.py    # PDF export, backup/restore, rename, publishing
.venv/bin/python scripts/test_browser_export.py     # browser topic export (headless Chrome)
```

The library check writes `output/pdf/native-topic-export.pdf`, the browser
export check `output/pdf/student-notes-export.pdf` (with a note comment). Look
at the rendered pages yourself to confirm the result.

Afterwards, rebuild normally with `npm run desktop:build`. Normal builds reject
test-data overrides before they open a database. Do not run Vite or npm builds in
parallel with a native bundle build, because they share generated assets.

## Load and container tests

The container test builds and installs the real image behind Caddy, using actual
HTTPS/WSS and a test-only CA. It runs 50 readers and one writer, with live ink,
page changes, PDF requests and a simultaneous reconnect burst. It then compares
each reader's geometry with the stored data and checks the installation's
hardening:

- foreign Host and Origin values are rejected;
- the backend runs as a non-root user with a read-only root filesystem;
- the backend port is private;
- backup and restore work.

```sh
docker build -t livemitschrift:test .
.venv/bin/python scripts/create_pdf_test_slide.py
.venv/bin/python scripts/test_container.py --image livemitschrift:test --viewers 50 --duration 30
```

For longer synthetic workloads there is a loopback runner without TLS. It starts
its own isolated server:

```sh
.venv/bin/python scripts/load_test_sync.py --viewers 50 --duration 60
.venv/bin/python scripts/create_load_test_pdf.py    # optional large image PDF
.venv/bin/python scripts/load_test_sync.py --viewers 50 --duration 60 --scenario follow --pdf tmp/pdfs/livemitschrift-load-test.pdf
```

Both tests write JSON reports to the ignored `output/load-test/` directory. They
measure protocol delivery over real sockets. They do not measure browser
rendering, pen-to-screen latency or a real WAN.

## VM deployment behind a proxy (macOS, Lima)

`deploy/vm` (nginx, nftables, systemd, `lmctl`) cannot run in CI. CI only checks
that its nginx allow list matches the backend's routes
(`backend/tests/test_deploy_routes.py`) and runs `shellcheck` on its scripts.
Run the VM test when something under `deploy/vm/` changes, before putting a VM
into service, and after major Debian, nginx or Docker updates:

```sh
brew install lima                                   # once
.venv/bin/python scripts/create_pdf_test_slide.py   # once
.venv/bin/python scripts/test_vm_deployment.py      # pulls the release image of package.json's version
.venv/bin/python scripts/test_vm_deployment.py --build   # image from the working tree (slower)
```

It creates a disposable Debian 13 VM, installs with the unchanged `install.sh`
and checks from the Mac, which plays the organisation's proxy:

- the live load test through nginx: one writer and 70 readers from one address,
  with reconnects and PDF requests;
- every `lmctl` switch, including that a running publisher is disconnected;
- maintenance with and without nginx, with the info page;
- the allow list, path tricks, unknown host names and foreign origins;
- firewall: only the proxy reaches port 443, lockdown, no container egress,
  no direct backend port, client address from `X-Forwarded-For`;
- that the switched state survives a reboot.

It ends with `VM_DEPLOYMENT_PASS` and deletes the VM (`--keep` keeps it). It takes
about five minutes, longer with `--build`. Not covered: Proxmox, a real
organisation proxy and the Mac app against the switches.

## Unsigned desktop builds

The "Desktop builds (experimental)" workflow runs for pull requests that touch
the desktop app or shared packages, for such pushes to `main`, and on demand. It
uploads two artifacts for 14 days (downloads need a GitHub account):

- `livemitschrift-windows-unsigned`: NSIS installer. SmartScreen warns; choose
  "Weitere Informationen" → "Trotzdem ausführen". Windows Ink must be on.
- `livemitschrift-macos-unsigned`: ad-hoc signed DMG for Apple Silicon. On first
  start macOS refuses it; open it via System Settings → Privacy & Security →
  "Open Anyway". Each build has a new ad-hoc identity, so macOS asks once
  whether the app may read a key saved in the Keychain.

They are not releases. They open the normal app data of an installed
LiveMitschrift, so back up first ("Notizbuch sichern") or test on a separate
user account when a build comes from an unmerged pull request.

## Manual checklist

Run these checks with a release build and an isolated or disposable notebook.
Button names are quoted as they appear in the German UI.

### Pen input (Wacom or another tablet)

- **Input source.** The pen test in "Einstellungen …" reports **Stift (AppKit)**
  and a varying raw pressure value. If it shows "Maus", the tablet metadata is
  missing.
- **Strokes.** Line width follows pressure. Slow strokes, fast strokes and small
  dots are continuous. Ink is aligned with a stationary pen tip, also after
  resizing the window, zooming and scrolling.
- **Straight lines.** Drawing a stroke and resting the pen turns it into a
  straight line; its end follows the pen until it is lifted. Short pauses
  during normal writing do not trigger it. Readers see the line, not the
  freehand stroke.
- **Stylus buttons.** The lower stylus button erases temporarily. The eraser end
  erases.
- **Interruptions.** Lifting the pen outside the page or moving the pointer
  away mid-stroke ends the stroke cleanly.
- **Offline start.** The app starts and draws with no server and no internet.
- **Windows (experimental, #95).** Install the unsigned installer from the
  "Desktop builds (experimental)" workflow. With Windows Ink on, the pen test
  shows **Stift (Pointer Events)**, a varying pressure, and after some writing
  on the page about 240 "Punkte/s beim Schreiben". Both stylus buttons and the
  eraser end erase, no context menu appears, and the pen still writes after
  using a menu. Hints show Strg instead of ⌘.

### Export

- **PDF export.** The first export asks for a folder (try a Nextcloud folder).
  The next export of the notebook reuses it, and the range starts after the
  last exported page and ends at the visible page. Ranges like `2-5,7` export
  only those pages. An existing file is replaced only after confirmation.

### Lecture tools

- **PDF import.** Import a 15–50 MB PDF. Import, upload and server rendering
  work.
- **Page navigation.** ←/→ and Page Up/Down change pages, also from a presenter
  remote or a mapped ExpressKey. Arrow keys inside text inputs still edit text.
- **Calligraphy pen.** Tap the active pen button and choose the calligraphy pen.
  Strokes down to the right are broad, strokes up to the right fine, without gaps
  or lag. Straightening, erasing, undo, thumbnails, the reader view and both PDF
  exports show the same shape.
- **Highlighter (H).** The highlighter is translucent and has constant width. No
  darker dots appear after lifting the pen. It appears translucent in the PDF
  export and in thumbnails.
- **Images.** Insert a screenshot with ⌘V, a Finder drop and a file from the
  tools panel (also an iPhone HEIC photo); each lands under the pointer. A lasso
  tap selects an image; moving, corner resizing, ⌘C/⌘V, ⌫ and undo work, and
  writing on an image never moves it. With sharing on, readers see the image
  after a moment; reader and desktop PDF exports include it.
- **Text boxes (T).** Type a sentence, a long URL and indented code in three
  sizes; lines break only at spaces and look the same in the app, the reader
  view (phone and laptop) and both PDF exports, where the text can be copied
  and links clicked. Lasso: move, width handles, double tap or Enter to edit,
  ⌫, ⌘C/⌘V and undo. In the app, a link opens only from a selected box.
- **Lasso (S).** Select strokes by circling them and drag the selection. ⌘C, ⌘X
  and ⌘V work, also onto another page. Delete removes the selection. Undo
  reverts each step. Readers see the result. Tap the button again and choose
  the rectangle: it opens in every drag direction and selects the same way.
- **Laser pointer (L).** It shows a dot with a short trail and fades out. It
  creates no stroke and no undo entry, is gone after reload, and readers on the
  same page see it.
- **Whole page.** "Ganze Seite" fits 4:3 and 16:9 slides on a projector; with
  annotations below the slide, or on a blank page, it shows all of them.
- **Writing bar.** Dragged to the left or right edge, the floating writing bar
  turns vertical. Dragged to the top or bottom edge, it turns horizontal again.
  The drawer stays usable in both orientations.
- **Notebooks and topics.** Deleting and renaming work, both in the management
  dialog and by right-click. Dragging a topic reorders it.
- **Folders.** "Neuer Ordner" creates one. Topics can be dragged onto a folder,
  within it and out of it, or moved with "Verschieben …" (including "Oberste
  Ebene"). Deleting a folder names its topics and pages first. Deleting
  every topic (the last one, all selected, or a folder holding all) leaves one
  blank topic; the confirmation says so. While dragging, a field "Oberste Ebene" appears
  below the list. Several topics (⌘-click, Shift-click, "Auswählen") are moved and
  deleted together. Readers see the folders, but no empty ones.
- **Sharing.** "Link kopieren" works. The QR code can be scanned from the back of
  a lecture hall.
- **Shapes.** With the Wacom: rectangle, circle, quadrant and axis cross follow
  the pen while dragging; "Form" tapped again opens the choice. With
  "Am Raster einrasten", corners, centre, axes and straight-line ends land on
  grid points. Readers see each shape after pen-up; undo removes it at once.
- **Page grid.** A new notebook asks for its grid, preset with the last choice.
  "Raster" changes notebook, topic and page; the grid lies behind PDF slides and
  ink, zooms with the page and is absent from the app's PDF export. Readers see
  the change at once; their "Raster ausblenden" hides it on all pages, survives
  a reload and also removes it from their PDF. After an update from 0.6 the
  earlier grids are still set.

### Browser viewer

- **Status badge.** It shows Live, "Pausiert" (app closed) and "Keine
  Verbindung" (server stopped), and recovers automatically.
- **Live folgen (Follow).** It tracks page changes and scrolling. Fast slide flipping keeps
  all readers connected. Manual navigation pauses Follow.
- **Phones (about 400 px wide).** The navigation buttons are visible. A
  horizontal swipe changes pages. A tap does not stop Follow, but vertical
  scrolling does. After the phone was locked for several minutes, the view
  reconnects.
- **Topic export.** "Aktuelles Thema als PDF exportieren" contains all pages,
  the PDF backgrounds and the confirmed ink.
- **Private notes (phone and laptop).** "Notiz setzen", then a tap places a
  note at that spot; a swipe still changes pages. Markers stay in place when
  zooming. Notes survive a reload; "Meine Notizen" (next to "Notiz setzen")
  lists them, deletes after a second tap and saves/loads a file. The topic export offers them as PDF comments; open the PDF in
  Preview and on an iPad and check position and text (also umlauts and emoji).
  With "Ergänze meine Notizen als Text zum Drucken", footnote-style numbers and
  text pages appear, also with comments switched off.
