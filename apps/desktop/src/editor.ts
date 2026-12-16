import { folderOf, moveFolder, moveTopic, moveTopics, topicGroups, applyNotebookEvent, createStrokeId, imageAt, MIN_TEXT_WIDTH, normalizeText, textAt, textBoxLayout, TEXT_SIZES, MAX_PAGE_IMAGES, moveImage, placeImage, resizeImage, LINE_MIN_LENGTH_PX, SHAPE_KINDS, SHAPE_PRESSURE, shapeStrokes, snapToGrid, DrawingSession, EditHistory, findPage, hitStroke, HoldDetector, pressureWidth, straightLine, clampOffset, lassoSelection, pasteStrokes, strokeBounds, translateStrokes, InkDocument, LaserPointer, MAX_DOCUMENT_HEIGHT, MAX_PDF_BYTES, notebookPages, pageContentHeight, PAGE_SIZE, PenInput, pointerObservation, ViewportInkRenderer, NIB_ANGLE, rectangleOutline } from '@livemitschrift/core';
import type { ImageCorner, PageImage, PageText, ShapeKind, TextSize } from '@livemitschrift/core';
import type { Folder, TopicArrangement, InputHandlers, InputObservation, NotebookSnapshot, Notebook, NotePage, PageEdit, Topic, Point, Stroke, Vector, ViewPosition } from '@livemitschrift/core';
import { SelectionOverlay } from './selection-overlay.js';
import { LinePreview } from './line-preview.js';
import { ShapePreview } from './shape-preview.js';
import { imageFile, prepareImage } from './image-import.js';
import { TextEditor } from './text-editor.js';
import { SelectionBar } from './selection-bar.js';
import type { SelectionBarAction } from './selection-bar.js';
import sansFontUrl from '@livemitschrift/ui/fonts/LiveMitschriftSans.ttf?url';
import monoFontUrl from '@livemitschrift/ui/fonts/LiveMitschriftMono.ttf?url';
import { loadPdfDocument, NotebookPdfRenderer, PageThumbnails } from '@livemitschrift/pdf';
import { actionAnchor, button, escapeHtml, icon, ImageLayer, openActionMenu, openZoomMenu, TextLayer, Toolbar, toolbarPreferences, ViewportZoom } from '@livemitschrift/ui';
import type { ToolbarAction } from '@livemitschrift/ui';
import { NativePenInput, nativeInputAvailable } from './native-input.js';
import { closeApp, copyLink, desktopStorageAvailable, openLink, openLiveViewer, readImageAsset, readPdfAsset, storeImageAsset, storePdfAsset, toggleFullscreen } from './local-store.js';
import { encode as encodeQr } from 'uqr';
import { acknowledgeChanges, arrangeTopics, createFolder, deleteFolder, backupNotebook, createNotebook, createTopic, deleteNotebook, deleteTopics, editPage, forgetPublisherKey, insertBlankPage, loadLibrary, loadNotebook, loadPublisherKey, outgoingChanges, renameItem, reorderItems, restoreNotebook, chooseExportFolder, exportPdfToFolder, savePublisherKey, setPreference, syncCheckpoint, syncStatus, syncTarget } from './notebook-store.js';
import type { Library, NotebookLoad } from './notebook-store.js';
import { EditQueue } from './edit-queue.js';
import { defaultExportRange, exportFileName, parsePageRange, validExportFileName } from './export-options.js';
import { publisherKey, publisherServer, withdrawFromServer } from './publisher-access.js';
import { DeltaPublisher } from './delta-publisher.js';
import type { SharingState } from './sharing-state.js';
import { InputMetrics } from './input-metrics.js';
import { PointerProbe } from './pointer-probe.js';
import { InputDiagnostics } from './input-diagnostics.js';
import { penPreferences, updatedWritingPins, withWidthMenu, writingActionGroup, writingActionIds } from './pen-presets.js';
import type { PenPreferences } from './pen-presets.js';
import { penPresetsForm } from './pen-presets-dialog.js';
import { effectiveGrid, GRID_CSS_PROPERTIES, gridBackground, gridPreferenceKey, gridSpacingUnits, LAST_GRID_KEY, parseGrid, parseNotebookGrid, serializeNotebookGrid } from './page-grid.js';
import type { NotebookGrid } from './page-grid.js';
import { gridFields } from './grid-dialog.js';
import { LAST_PAGES_KEY, parseLastPages, rememberPage, resumePage } from './last-pages.js';
import '@livemitschrift/ui/style.css';
import { chooseLocale, currentLocale, isLocale } from '@livemitschrift/core';
import type { Locale } from '@livemitschrift/core';
import { errorText, formatNumber, shapeHint, shapeLabel, text as t } from './messages.js';
import { LANGUAGE_KEY, LANGUAGE_NAMES, startup } from './language.js';
function element<T extends HTMLElement>(id: string): T { const node = document.getElementById(id); if (!node)
    throw new Error(`Missing element: ${id}`); return node as T; }
function report(error: unknown): void { element('error-message').textContent = errorText(error); element('error').hidden = false; }
function parse(value: string | undefined): unknown { try {
    return value ? JSON.parse(value) : null;
}
catch {
    return null;
} }
type Tool = 'pen' | 'eraser' | 'highlighter' | 'laser' | 'lasso' | 'shape' | 'text';
/** Snap spacing when the page has no visible grid. */
const DEFAULT_SNAP_MM = 5;
const COLLAPSED_FOLDERS_KEY = 'collapsed-folders';
const TOOL_KEYS: Record<string, Tool> = {p: 'pen', e: 'eraser', h: 'highlighter', l: 'laser', s: 'lasso', t: 'text'};
/** Width of a new text box in document units (about 8.4 cm on A4). */
const NEW_TEXT_WIDTH = 480;
const initialPage: NotePage = { id: 'local-page', title: t().defaultPage, ...PAGE_SIZE, background: null, strokes: [], nextOrder: 0 };
class Editor {
    private readonly persistent = desktopStorageAvailable();
    private library: Library = { notebooks: [{ id: 'local-document', title: t().defaultNotebook }], preferences: {} };
    private loaded: NotebookLoad = { notebook: { id: 'local-document', title: t().defaultNotebook, topics: [{ id: 'local-topic', title: t().defaultTopic, pages: [structuredClone(initialPage)] }] }, secret: '' };
    private current = structuredClone(initialPage);
    private readonly pageSize = { ...PAGE_SIZE };
    private readonly ink = new InkDocument();
    private readonly viewport = element('viewport');
    private readonly paper = element('paper');
    /** Lecturer-only grid, the bottom layer of the paper below PDF and ink. */
    private readonly gridLayer = document.createElement('div');
    private readonly canvas = element<HTMLCanvasElement>('page');
    private readonly renderer: ViewportInkRenderer;
    private readonly pdf: NotebookPdfRenderer;
    private readonly queue: EditQueue;
    private readonly session: DrawingSession;
    private readonly input: PenInput | NativePenInput;
    private readonly metrics = new InputMetrics();
    private readonly diagnostics: InputDiagnostics;
    private readonly toolbar: Toolbar;
    private publisher: DeltaPublisher | null = null;
    private sharing = false;
    private readonly publishers = new Map<string, DeltaPublisher>();
    private readonly enabledBooks = new Set<string>();
    private readonly modifiedTargets = new Set<string>();
    private readonly sharingServers = new Map<string,string>();
    private readonly serverKeys = new Map<string,string>();
    /**
     * What this session knows about the Keychain per server origin: the stored
     * key, or null when known to be absent. Every Keychain access of an ad-hoc
     * signed build may show a macOS prompt, so writes/deletes happen only when
     * they change something.
     */
    private readonly storedKeys = new Map<string,string|null>();
    private readonly sharingStates = new Map<string, SharingState>();
    private sharingState: SharingState = { phase: 'off', viewerUrl: null };
    private ready = false;
    private busy = false;
    private closing = false;
    private loadError: string | null = null;
    private tool: Tool = 'pen';
    private readonly laser: LaserPointer;
    private laserActive = false;
    private pendingPointer: {x: number; y: number} | null = null;
    private pointerTimer: number | undefined;
    private readonly selectionOverlay: SelectionOverlay;
    private readonly selectionBar: SelectionBar;
    /** Hold-to-straighten: pause detection for the active stroke, and the line replacing it. */
    private readonly hold = new HoldDetector();
    private holdTimer: number | undefined;
    private straight: {start: Point; end: Point} | null = null;
    private shapeKind: ShapeKind = 'rectangle';
    private shapeDrag: {start: Point; end: Point} | null = null;
    private snap = false;
    private readonly shapePreview: ShapePreview;
    private readonly linePreview: LinePreview;
    /** Lasso state: the selected strokes (as on the page), the path being drawn, an active move. */
    private selection: Stroke[] = [];
    private lassoPath: Vector[] | null = null;
    /** How the lasso tool selects; a rectangle is kept in `lassoPath` as a four-corner outline. */
    private selectionMode: 'lasso' | 'rectangle' = 'lasso';
    private move: {start: Point; offset: Vector; frame: number | null} | null = null;
    /** App-internal clipboard; pasting works across pages and notebooks. */
    private clipboard: {strokes: Stroke[]; pageId: string; pastes: number} | null = null;
    private readonly images: ImageLayer;
    private selectedImage: string | null = null;
    private imageDrag: {mode: 'move' | ImageCorner; start: Point; original: PageImage; current: PageImage} | null = null;
    private imageClipboard: {image: PageImage; pageId: string; pastes: number} | null = null;
    private readonly texts: TextLayer;
    private readonly textEditor: TextEditor;
    /** The box being edited before the edit (null for a new box). */
    private textOriginal: PageText | null = null;
    private selectedText: string | null = null;
    private textDrag: {mode: 'move' | 'w' | 'e'; start: Point; original: PageText; current: PageText} | null = null;
    private lastTextTap: {id: string; time: number} | null = null;
    private textClipboard: {text: PageText; pageId: string; pastes: number} | null = null;
    /** The current pen gesture only ended text editing or placed a text box. */
    private textGesture = false;
    /** Written to the system clipboard on internal copies, so a later paste can tell them from new screenshots. */
    private clipboardMarker = '';
    private pasteFallback: number | undefined;
    /** Last mouse or pen position over the page (also hovering), in document coordinates. */
    private lastPointer: {pageId: string; x: number; y: number} | null = null;
    private pen = penPreferences(null);
    private readonly writingIds = writingActionIds(this.pen);
    private histories = new Map<string, EditHistory>();
    private erased = new Map<string, Stroke>();
    private lastErase: Point | null = null;
    private structureTask: Promise<void> | null = null;
    private pendingPreferences = new Map<string, string>();
    private preferenceTimer: number | undefined;
    private preferenceTask: Promise<boolean> | null = null;
    private preferenceError: string | null = null;
    private positions: Record<string, number> = {};
    private readonly zoom: ViewportZoom;
    private temporaryEraser = false;
    /** Topics selected in the drawer to be moved or deleted together. */
    private readonly markedTopics = new Set<string>();
    private markAnchor: string | null = null;
    private viewportTimer: number | undefined;
    private latestInput: InputObservation | null = null;
    private diagnosticsFrame: number | null = null;
    private minimum = Infinity;
    private maximum = -Infinity;
    constructor() {
        this.queue = new EditQueue(async edit => {if (this.persistent) await editPage(edit); this.publisher?.changed();}, () => this.status());
        this.gridLayer.className = 'page-grid';
        this.gridLayer.hidden = true;
        this.paper.prepend(this.gridLayer);
        this.renderer = new ViewportInkRenderer(this.canvas, this.paper, this.viewport, this.ink, this.pageSize, y => this.viewChanged(y));
        this.zoom = new ViewportZoom(this.paper, this.viewport, this.pageSize, {
            native: nativeInputAvailable(), enabled: () => this.ready && !this.busy && !this.closing,
            beforeChange: () => this.input?.finish(),
            changed: () => {this.preference('zoom-editor', JSON.stringify(this.zoom.preferences)); this.renderer.redraw(); this.viewChanged(this.renderer.visibleY); this.updateToolbar();},
            contentHeight: () => pageContentHeight(this.current),
        });
        this.laser = new LaserPointer(this.paper, this.pageSize);
        this.selectionOverlay = new SelectionOverlay(this.paper, this.pageSize);
        this.selectionBar = new SelectionBar(this.paper);
        this.linePreview = new LinePreview(this.paper, this.pageSize);
        this.shapePreview = new ShapePreview(this.paper, this.pageSize);
        // Local image files become blob URLs; they are immutable, so each is read once per session.
        this.texts = new TextLayer(this.paper, href => void openLink(href).catch(report));
        this.textEditor = new TextEditor(this.paper, () => this.finishText());
        this.images = new ImageLayer(this.paper, this.canvas, async assetId => URL.createObjectURL(new Blob([(await readImageAsset(assetId)).slice().buffer])));
        this.pdf = new NotebookPdfRenderer(element<HTMLCanvasElement>('pdf-background'), readPdfAsset, error => { element('pdf-status').textContent = errorText(error); report(t().pdfRenderFailed(errorText(error))); });
        this.toolbar = new Toolbar(element('toolbar'), this.writingIds, true,
            preferences => { this.preference('toolbar-writing', JSON.stringify(preferences)); this.updateToolbar(); },
            [{id: 'pen-presets', label: t().penPresetsEdit, icon: 'pen', run: () => this.penOptions()}]);
        const panels = new ResizeObserver(() => this.positionPanels());
        panels.observe(element('toolbar'));
        panels.observe(element('tools-panel'));
        this.session = new DrawingSession(this.ink, (change, operation) => {
            if (change)
                this.renderer.draw(change.stroke, change.from);
            this.current.strokes = [...this.ink.strokes.values()];
            if (operation.type === 'stroke_end') {
                const stroke = this.ink.strokes.get(operation.stroke_id)!;
                this.queue.enqueue(this.history().record(this.current.id, this.current.height, [stroke], []));
                // Repaint once to remove translucent seams between live marker segments.
                if (stroke.highlighter) this.renderer.redraw();
            }
            this.publisher?.publish({ type: 'ink', pageId: this.current.id, operation });
            if (operation.type !== 'stroke_points')
                this.status();
        }, createStrokeId, () => this.drawingTool === 'highlighter'
            ? { color: this.pen.markerColor, width: this.pen.markerWidth, order: this.current.nextOrder++, highlighter: true }
            : this.pen.calligraphy ? { color: this.color, width: this.pen.nibWidth, order: this.current.nextOrder++, nibAngle: NIB_ANGLE }
                : { color: this.color, width: this.width, order: this.current.nextOrder++ });
        const handlers: InputHandlers = { enabled: () => this.ready && !this.busy && !this.closing, start: point => {
                this.metrics.accept([point], this.renderer.pixelsPerUnit, true);
                // A tap outside the box being edited only ends the editing.
                if (this.textEditor.active) { this.finishText(); this.textGesture = true; return; }
                if (this.drawingTool === 'text') { this.textTap(point); this.textGesture = true; return; }
                if (this.drawingTool === 'laser') { this.laserActive = true; this.pointer(point); }
                else if (this.drawingTool === 'lasso') this.lassoStart(point);
                else if (this.drawingTool === 'shape') { this.shapeDrag = {start: point, end: point}; this.previewShape(); }
                else if (this.drawingTool === 'eraser') {
                    this.erased.clear();
                    this.lastErase = point;
                    this.erase(point);
                }
                else {
                    this.session.start(point);
                    this.hold.begin(point, performance.now());
                    this.scheduleHold();
                }
            }, points: points => { this.metrics.accept(points, this.renderer.pixelsPerUnit); if (this.textGesture) return; if (this.laserActive)
                this.pointer(points.at(-1) ?? null);
            else if (this.move || this.lassoPath || this.imageDrag || this.textDrag)
                this.lassoPoints(points);
            else if (this.drawingTool === 'eraser')
                for (const point of points)
                    this.erase(point);
            else if (this.shapeDrag) {
                this.shapeDrag.end = points.at(-1)!;
                this.previewShape();
            }
            else if (this.straight) {
                this.straight.end = {...this.straight.end, ...this.snapped(points.at(-1)!)};
                this.linePreview.move(this.straight.end);
            }
            else {
                this.session.append(points);
                this.trackHold(points);
            } }, end: () => this.finishGesture(), observe: observation => this.observe(observation), processed: ms => this.metrics.processed(ms), temporaryTool: tool => {this.temporaryEraser = tool === 'eraser'; this.status();} };
        const mapping = (x: number, y: number, pressure: number) => this.renderer.toPoint(x, y, pressure);
        this.input = nativeInputAvailable() ? new NativePenInput(this.canvas, this.viewport, this.pageSize, handlers, mapping) : new PenInput(this.canvas, this.pageSize, handlers, mapping);
        this.diagnostics = new InputDiagnostics(this.metrics, () => this.input.finish(), this.persistent && nativeInputAvailable(), enabled => this.preference('input-high-rate', String(enabled)), report);
        if (!nativeInputAvailable()) this.observeDialogPointer(element<HTMLDialogElement>('diagnostics-dialog'));
        this.bind();
        this.updateToolbar();
        this.status();
        void this.restore();
    }
    private get drawingTool(): Tool {return this.temporaryEraser ? 'eraser' : this.tool;}
    private selectTool(tool: Tool): void {this.input.finish(); if (this.textEditor.active) this.finishText(); if (tool !== 'lasso') this.clearSelection(); this.tool = tool; this.status();}
    // ---- Lasso: select, move, copy/cut/paste/delete -------------------------
    private selectionBounds(): ReturnType<typeof strokeBounds> { return strokeBounds(this.selection); }
    private lassoStart(point: Point): void {
        const bounds = this.selectionBounds(), pad = 10;
        if (bounds && point.x >= bounds.left - pad && point.x <= bounds.right + pad && point.y >= bounds.top - pad && point.y <= bounds.bottom + pad) {
            this.move = {start: point, offset: {x: 0, y: 0}, frame: null};
            return;
        }
        if (this.textStart(point) || this.imageStart(point)) return;
        this.clearSelection();
        this.lassoPath = [point];
        this.selectionOverlay.lasso(this.lassoPath);
    }
    private lassoPoints(points: Point[]): void {
        const last = points.at(-1);
        if (!last) return;
        if (this.lassoPath) {
            if (this.selectionMode === 'rectangle') this.lassoPath = rectangleOutline(this.lassoPath[0]!, last);
            else this.lassoPath.push(...points);
            this.selectionOverlay.lasso(this.lassoPath);
            return;
        }
        this.selectionBar.hide();
        if (this.textDrag) { this.textMove(last); return; }
        if (this.imageDrag) { this.imageMove(last); return; }
        const move = this.move!;
        move.offset = clampOffset(this.selection, {x: last.x - move.start.x, y: last.y - move.start.y}, this.pageSize);
        // Preview by swapping moved copies into the ink map; the page's stroke
        // list keeps the originals until the move is committed. One repaint per frame.
        if (move.frame === null) move.frame = requestAnimationFrame(() => {
            move.frame = null;
            for (const stroke of translateStrokes(this.selection, move.offset)) this.ink.strokes.set(stroke.id, stroke);
            this.renderer.invalidate();
            this.selectionOverlay.select(strokeBounds(translateStrokes(this.selection, move.offset)));
        });
    }
    private lassoEnd(): void {
        if (this.textDrag) { this.textEnd(); return; }
        if (this.imageDrag) { this.imageEnd(); return; }
        if (this.lassoPath) {
            const path = this.lassoPath; this.lassoPath = null;
            this.selection = lassoSelection(this.current.strokes, path);
            this.selectionOverlay.select(this.selectionBounds());
            this.updateSelectionBar();
        } else if (this.move) {
            const move = this.move; this.move = null;
            if (move.frame !== null) cancelAnimationFrame(move.frame);
            if (Math.hypot(move.offset.x, move.offset.y) < .5) { this.redrawPage(); this.selectionOverlay.select(this.selectionBounds()); this.updateSelectionBar(); return; }
            // A move is "remove the originals, insert moved copies with the same
            // identities", which storage, server and viewers already support.
            const moved = translateStrokes(this.selection, move.offset);
            this.commitEdit(this.history().record(this.current.id, this.current.height, moved, this.selection));
            this.selection = this.current.strokes.filter(stroke => moved.some(item => item.id === stroke.id));
            this.selectionOverlay.select(this.selectionBounds());
            this.updateSelectionBar();
        }
    }
    private clearSelection(): void {
        if (this.move) { if (this.move.frame !== null) cancelAnimationFrame(this.move.frame); this.move = null; this.redrawPage(); }
        this.selection = []; this.lassoPath = null; this.selectionOverlay.clear();
        this.selectImage(null);
        this.selectText(null);
        this.updateSelectionBar();
    }
    /** The floating bar for the current selection: strokes, an image or a text box (#61). */
    private updateSelectionBar(): void {
        const text = this.pageText(this.selectedText), image = this.pageImage(this.selectedImage), strokes = this.selection.length ? this.selectionBounds() : null;
        if (this.textEditor.active || (!text && !image && !strokes)) { this.selectionBar.hide(); return; }
        const copy = (run: () => void): SelectionBarAction => ({label: t().copy, icon: 'copy', description: t().copyHint, run});
        const cut = (run: () => void): SelectionBarAction => ({label: t().cut, icon: 'cut', description: t().cutHint, run});
        const remove = (run: () => void): SelectionBarAction => ({label: t().delete, icon: 'trash', description: t().deleteSelectionHint, run});
        if (text) {
            this.selectionBar.show({left: text.x, top: text.y, right: text.x + text.width, bottom: text.y + textBoxLayout(text).height}, [
                {label: t().edit, icon: 'pen', description: t().editTextHint, run: () => this.editText(text)},
                copy(() => this.copyText(false)), cut(() => this.copyText(true)), remove(() => this.deleteText())]);
        } else if (image) {
            this.selectionBar.show({left: image.x, top: image.y, right: image.x + image.width, bottom: image.y + image.height},
                [copy(() => this.copyImage(false)), cut(() => this.copyImage(true)), remove(() => this.deleteImage())]);
        } else if (strokes) {
            this.selectionBar.show(strokes, [copy(() => this.copySelection(false)), cut(() => this.copySelection(true)), remove(() => this.deleteSelection())]);
        }
    }
    private redrawPage(): void {
        this.ink.replace({ type: 'snapshot', page: this.pageSize, strokes: this.current.strokes });
        this.current.strokes = [...this.ink.strokes.values()];
        this.renderer.invalidate();
        this.images.render(this.current.images ?? []);
        this.selectImage(this.selectedImage);
        this.texts.render(this.current.texts ?? [], this.textEditor.editing?.id ?? null);
        this.selectText(this.selectedText);
    }
    // ---- Text boxes: Text tool, editing, lasso selection, width, copy, delete ----
    private pageText(id: string | null): PageText | undefined { return id ? (this.current.texts ?? []).find(box => box.id === id) : undefined; }
    private selectText(id: string | null): void {
        const box = this.pageText(id);
        this.selectedText = box?.id ?? null;
        this.texts.select(box ?? null);
        this.updateSelectionBar();
    }
    /** Text tool: a tap on a box edits it, elsewhere it starts a new box at the tap. */
    private textTap(point: Point): void {
        const existing = textAt(this.current.texts ?? [], point);
        if (existing) { this.editText(existing); return; }
        if ((this.current.texts?.length ?? 0) >= 50) { report(t().textLimit(50)); return; }
        const size = TEXT_SIZES.includes(this.library.preferences['text-size'] as TextSize) ? this.library.preferences['text-size'] as TextSize : 'medium';
        const width = NEW_TEXT_WIDTH, line = textBoxLayout({text: 'x', size, code: false, width}).lineHeight;
        this.editText({id: createStrokeId(), x: Math.min(Math.max(0, point.x), this.pageSize.width - width), y: Math.max(0, point.y - line / 2),
            width, text: '', size, color: this.color, code: false, order: 0}, true);
    }
    private editText(box: PageText, isNew = false): void {
        this.clearSelection();
        this.textOriginal = isNew ? null : box;
        this.textEditor.open(box);
        this.texts.render(this.current.texts ?? [], box.id);
        this.status();
    }
    /** Store the edited box: insert, replace (same identity) or remove when emptied. */
    private finishText(): void {
        const draft = this.textEditor.close(), original = this.textOriginal;
        this.textOriginal = null;
        if (!draft) return;
        const text = normalizeText(draft.text);
        this.preference('text-size', draft.size);
        if (!text) {
            if (original) this.commitEdit(this.history().record(this.current.id, this.current.height, [], [], {texts: {insert: [], removed: [original]}}));
            else this.texts.render(this.current.texts ?? []);
            this.status();
            return;
        }
        const box: PageText = {...draft, text, order: original ? original.order : this.current.nextOrder++};
        if (original && JSON.stringify(original) === JSON.stringify(box)) { this.texts.render(this.current.texts ?? []); this.status(); return; }
        this.growPage(box.y + textBoxLayout(box).height);
        this.commitEdit(this.history().record(this.current.id, this.current.height, [], [], {texts: {insert: [box], removed: original ? [original] : []}}));
        this.status();
    }
    /** Lasso: tap selects a box (double tap edits); drag inside moves it, drag a side handle changes its width. */
    private textStart(point: Point): boolean {
        const boxes = this.current.texts ?? [], selected = this.pageText(this.selectedText), reach = 14 / this.renderer.pixelsPerUnit;
        let mode: 'move' | 'w' | 'e' = 'move', target = textAt(boxes, point);
        if (selected) {
            const height = textBoxLayout(selected).height, inside = point.y >= selected.y - reach && point.y <= selected.y + height + reach;
            if (inside && Math.abs(point.x - selected.x) <= reach) { mode = 'w'; target = selected; }
            else if (inside && Math.abs(point.x - selected.x - selected.width) <= reach) { mode = 'e'; target = selected; }
        }
        if (!target) return false;
        this.selection = []; this.selectionOverlay.clear(); this.selectImage(null);
        this.selectText(target.id);
        this.textDrag = {mode, start: point, original: target, current: target};
        return true;
    }
    private textMove(point: Point): void {
        const drag = this.textDrag!, box = drag.original, right = box.x + box.width;
        if (drag.mode === 'move') drag.current = {...box, ...moveImage(box, point.x - drag.start.x, point.y - drag.start.y)};
        else if (drag.mode === 'e') drag.current = {...box, width: Math.min(this.pageSize.width - box.x, Math.max(MIN_TEXT_WIDTH, point.x - box.x))};
        else { const x = Math.min(right - MIN_TEXT_WIDTH, Math.max(0, point.x)); drag.current = {...box, x, width: right - x}; }
        this.texts.preview(drag.current);
    }
    private textEnd(): void {
        const {original, current} = this.textDrag!;
        this.textDrag = null;
        if (Math.abs(current.x - original.x) < .5 && Math.abs(current.y - original.y) < .5 && Math.abs(current.width - original.width) < .5) {
            this.texts.preview(original);
            // A second tap on the same box within a short time edits it.
            const now = performance.now();
            if (this.lastTextTap?.id === original.id && now - this.lastTextTap.time < 450) { this.lastTextTap = null; this.editText(original); return; }
            this.lastTextTap = {id: original.id, time: now};
            return;
        }
        this.lastTextTap = null;
        this.growPage(current.y + textBoxLayout(current).height);
        this.commitEdit(this.history().record(this.current.id, this.current.height, [], [], {texts: {insert: [current], removed: [original]}}));
    }
    private deleteText(): void {
        const box = this.pageText(this.selectedText);
        if (!box || !this.ready || this.busy) return;
        this.selectText(null);
        this.commitEdit(this.history().record(this.current.id, this.current.height, [], [], {texts: {insert: [], removed: [box]}}));
    }
    private copyText(cut: boolean): void {
        const box = this.pageText(this.selectedText);
        if (!box || !this.ready || this.busy) return;
        this.textClipboard = {text: structuredClone(box), pageId: this.current.id, pastes: 0};
        this.clipboard = null; this.imageClipboard = null;
        this.markClipboard();
        if (cut) this.deleteText();
    }
    private pasteText(): void {
        const clipboard = this.textClipboard;
        if (!clipboard || !this.ready || this.busy || this.closing) return;
        if ((this.current.texts?.length ?? 0) >= 50) { report(t().textLimit(50)); return; }
        const pointer = this.pointerInView(), box = clipboard.text;
        const step = pointer ? 0 : clipboard.pageId === this.current.id ? 24 * ++clipboard.pastes : 0;
        const placed = pointer ? moveImage(box, pointer.x - box.width / 2 - box.x, pointer.y - box.y) : moveImage(box, step, step);
        const pasted: PageText = {...placed, id: createStrokeId(), order: this.current.nextOrder++};
        this.growPage(pasted.y + textBoxLayout(pasted).height);
        this.commitEdit(this.history().record(this.current.id, this.current.height, [], [], {texts: {insert: [pasted], removed: []}}));
        this.clearSelection();
        this.tool = 'lasso';
        this.selectText(pasted.id);
        this.status();
    }
    // ---- Images: insert, select with the lasso, move, resize, copy, delete ----
    private pageImage(id: string | null): PageImage | undefined { return id ? (this.current.images ?? []).find(image => image.id === id) : undefined; }
    private selectImage(id: string | null): void {
        const image = this.pageImage(id);
        this.selectedImage = image?.id ?? null;
        this.images.select(image ?? null);
        this.updateSelectionBar();
    }
    /** A lasso tap on an image selects it; dragging inside moves it, dragging a corner handle resizes it. */
    private imageStart(point: Point): boolean {
        const images = this.current.images ?? [], selected = this.pageImage(this.selectedImage);
        const reach = 14 / this.renderer.pixelsPerUnit;
        let mode: 'move' | ImageCorner = 'move', target = imageAt(images, point);
        if (selected) {
            const corners: [ImageCorner, number, number][] = [['nw', selected.x, selected.y], ['ne', selected.x + selected.width, selected.y],
                ['sw', selected.x, selected.y + selected.height], ['se', selected.x + selected.width, selected.y + selected.height]];
            const corner = corners.find(([, x, y]) => Math.hypot(point.x - x, point.y - y) <= reach);
            if (corner) { mode = corner[0]; target = selected; }
            else if (point.x >= selected.x && point.x <= selected.x + selected.width && point.y >= selected.y && point.y <= selected.y + selected.height) target = selected;
        }
        if (!target) return false;
        this.selection = []; this.selectionOverlay.clear();
        this.selectImage(target.id);
        this.imageDrag = {mode, start: point, original: target, current: target};
        return true;
    }
    private imageMove(point: Point): void {
        const drag = this.imageDrag!;
        drag.current = drag.mode === 'move' ? moveImage(drag.original, point.x - drag.start.x, point.y - drag.start.y) : resizeImage(drag.original, drag.mode, point);
        this.images.preview(drag.current);
    }
    private imageEnd(): void {
        const {original, current} = this.imageDrag!;
        this.imageDrag = null;
        if (Math.abs(current.x - original.x) < .5 && Math.abs(current.y - original.y) < .5 && Math.abs(current.width - original.width) < .5) {
            this.images.preview(original);
            return;
        }
        this.growPage(current.y + current.height);
        this.commitEdit(this.history().record(this.current.id, this.current.height, [], [], {images: {insert: [current], removed: [original]}}));
    }
    private growPage(bottom: number): void {
        if (bottom <= this.current.height) return;
        this.current.height = Math.min(MAX_DOCUMENT_HEIGHT, Math.ceil(bottom) + 200);
        this.pageSize.height = this.current.height;
        this.sizePaper();
    }
    /** Prepare, store and place an image file: centred in view, or centred on a drop point. */
    private insertImage(file: Blob, at?: {x: number; y: number}): void {
        if (!this.persistent) return;
        this.run(async () => {
            if ((this.current.images?.length ?? 0) >= MAX_PAGE_IMAGES) throw new Error(t().imageLimit(MAX_PAGE_IMAGES));
            const prepared = await prepareImage(file);
            const assetId = await storeImageAsset(prepared.bytes);
            let place = placeImage(prepared.width, prepared.height, this.renderer.visibleY, this.viewport.clientHeight / this.renderer.pixelsPerUnit);
            // Centre on the drop point, else on the last pointer position if it is on this page and still in view.
            const centre = at ?? this.pointerInView();
            if (centre) place = {...place, ...moveImage({...place, x: centre.x - place.width / 2, y: centre.y - place.height / 2}, 0, 0)};
            this.addImage({id: createStrokeId(), assetId, ...place, order: this.current.nextOrder++});
        });
    }
    /** The last pointer position if it lies on the current page and inside the visible area. */
    private pointerInView(): {x: number; y: number} | null {
        const pointer = this.lastPointer, top = this.renderer.visibleY, visible = this.viewport.clientHeight / this.renderer.pixelsPerUnit;
        return pointer && pointer.pageId === this.current.id && pointer.y >= top && pointer.y <= top + visible ? pointer : null;
    }
    private addImage(image: PageImage): void {
        this.growPage(image.y + image.height);
        this.commitEdit(this.history().record(this.current.id, this.current.height, [], [], {images: {insert: [image], removed: []}}));
        this.clearSelection();
        this.tool = 'lasso';
        this.selectImage(image.id);
        this.status();
    }
    private copyImage(cut: boolean): void {
        const image = this.pageImage(this.selectedImage);
        if (!image || !this.ready || this.busy) return;
        this.imageClipboard = {image: structuredClone(image), pageId: this.current.id, pastes: 0};
        this.clipboard = null; this.textClipboard = null;
        this.markClipboard();
        if (cut) this.deleteImage();
    }
    private deleteImage(): void {
        const image = this.pageImage(this.selectedImage);
        if (!image || !this.ready || this.busy) return;
        this.selectImage(null);
        this.commitEdit(this.history().record(this.current.id, this.current.height, [], [], {images: {insert: [], removed: [image]}}));
    }
    private pasteImage(): void {
        const clipboard = this.imageClipboard;
        if (!clipboard || !this.ready || this.busy || this.closing) return;
        if ((this.current.images?.length ?? 0) >= MAX_PAGE_IMAGES) { report(t().imageLimit(MAX_PAGE_IMAGES)); return; }
        // Under the pointer when it is over the visible page; otherwise offset like strokes.
        const pointer = this.pointerInView(), image = clipboard.image;
        const step = pointer ? 0 : clipboard.pageId === this.current.id ? 24 * ++clipboard.pastes : 0;
        const placed = pointer ? moveImage(image, pointer.x - image.width / 2 - image.x, pointer.y - image.height / 2 - image.y) : moveImage(image, step, step);
        this.addImage({...placed, id: createStrokeId(), order: this.current.nextOrder++});
    }
    /** Best effort; without it a later paste of a new screenshot may paste internal content instead. */
    private markClipboard(): void {
        this.clipboardMarker = `livemitschrift-clipboard-${createStrokeId()}`;
        void navigator.clipboard?.writeText(this.clipboardMarker).catch(() => { this.clipboardMarker = ''; });
    }
    private pasteInternal(): void {
        if (this.textClipboard) this.pasteText();
        else if (this.imageClipboard) this.pasteImage();
        else if (this.clipboard) this.paste();
    }
    /** Apply a local edit like undo/redo does: page model, ink, durable queue and live viewers. */
    private commitEdit(edit: PageEdit): void {
        applyNotebookEvent(this.notebook, { type: 'edit', edit });
        this.redrawPage();
        this.queue.enqueue(edit);
        this.publisher?.publish({ type: 'edit', edit });
        this.status();
    }
    private copySelection(cut: boolean): void {
        if (!this.selection.length || !this.ready || this.busy) return;
        this.clipboard = {strokes: structuredClone(this.selection), pageId: this.current.id, pastes: 0};
        this.imageClipboard = null; this.textClipboard = null;
        this.markClipboard();
        if (cut) this.deleteSelection();
    }
    private deleteSelection(): void {
        if (!this.selection.length || !this.ready || this.busy) return;
        this.commitEdit(this.history().record(this.current.id, this.current.height, [], this.selection));
        this.clearSelection();
    }
    private paste(): void {
        const clipboard = this.clipboard;
        if (!clipboard || !this.ready || this.busy || this.closing) return;
        this.input.finish();
        // Centre the copy under the pointer when it is over the visible page; otherwise offset
        // each paste on the same page so copies do not hide the original.
        const bounds = strokeBounds(clipboard.strokes), pointer = this.pointerInView();
        let offset: Vector;
        if (pointer && bounds) offset = {x: pointer.x - (bounds.left + bounds.right) / 2, y: pointer.y - (bounds.top + bounds.bottom) / 2};
        else { const step = clipboard.pageId === this.current.id ? 24 * ++clipboard.pastes : 0; offset = {x: step, y: step}; }
        offset = {x: offset.x, y: Math.max(offset.y, -(bounds?.top ?? 0))};
        // Grow the writing space when the copied ink reaches below this page.
        let lowest = 0;
        for (const stroke of clipboard.strokes) for (const point of stroke.points) lowest = Math.max(lowest, point.y + offset.y);
        if (lowest > this.current.height) {
            this.current.height = Math.min(MAX_DOCUMENT_HEIGHT, Math.ceil(lowest) + 200);
            this.pageSize.height = this.current.height;
            this.sizePaper();
        }
        const pasted = pasteStrokes(clipboard.strokes, offset, this.pageSize, this.current.nextOrder, createStrokeId);
        this.current.nextOrder += pasted.length;
        this.commitEdit(this.history().record(this.current.id, this.current.height, pasted, []));
        this.clearSelection();
        this.tool = 'lasso';
        this.selection = this.current.strokes.filter(stroke => pasted.some(item => item.id === stroke.id));
        this.selectionOverlay.select(this.selectionBounds());
        this.status();
    }
    /**
     * The laser pointer is local UI plus a transient network message. Positions
     * are coalesced to ~30 Hz; hiding is sent immediately. Pressure is dropped
     * because the wire format carries document x/y only.
     */
    private pointer(point: {x: number; y: number} | null): void {
        this.laser.move(point);
        this.pendingPointer = point ? {x: point.x, y: point.y} : null;
        if (point && this.pointerTimer !== undefined) return;
        window.clearTimeout(this.pointerTimer);
        const send = (): void => { this.pointerTimer = undefined; this.publisher?.publish({type: 'pointer', pageId: this.current.id, point: this.pendingPointer}); };
        if (point) this.pointerTimer = window.setTimeout(send, 33); else send();
    }
    private turnPage(step: number): void {
        const pages = this.notebook.topics.find(topic => topic.pages.some(page => page.id === this.current.id))?.pages ?? [];
        const target = pages[pages.findIndex(page => page.id === this.current.id) + step];
        if (target) this.run(() => this.selectPage(target.id));
    }
    private get color(): string {return this.pen.color;}
    private get width(): number {return this.pen.width;}
    private get notebook(): Notebook { return this.loaded.notebook; }
    private history(): EditHistory { let history = this.histories.get(this.current.id); if (!history) {
        history = new EditHistory();
        this.histories.set(this.current.id, history);
    } return history; }
    private bind(): void {
        element<HTMLInputElement>('backup-file').addEventListener('change', event => {
            const field = event.currentTarget as HTMLInputElement, file = field.files?.[0]; field.value='';
            if (file) this.run(async () => {
                if (file.size > 120_000_000) throw new Error(t().backupTooLarge);
                await this.requireSaved();
                const id = await restoreNotebook(new Uint8Array(await file.arrayBuffer()));
                this.library = await loadLibrary(); await this.selectNotebook(id);
            });
        });
        // The drawer is opened and closed from several places; keep the floating bar beside it.
        new MutationObserver(() => this.positionPanels()).observe(element('drawer'), {attributes: true, attributeFilter: ['hidden']});
        element<HTMLInputElement>('pdf-file').addEventListener('change', event => { const field = event.currentTarget as HTMLInputElement, file = field.files?.[0]; field.value = ''; if (file)
            this.run(() => this.importPdf(file)); });
        element<HTMLInputElement>('image-file').addEventListener('change', event => { const field = event.currentTarget as HTMLInputElement, file = field.files?.[0]; field.value = ''; if (file)
            this.insertImage(file); });
        document.addEventListener('paste', event => {
            if (event.target instanceof Element && event.target.closest('input,select,textarea,dialog')) return;
            window.clearTimeout(this.pasteFallback); this.pasteFallback = undefined;
            const file = imageFile(event.clipboardData), text = event.clipboardData?.getData('text/plain') ?? '';
            const internal = (this.clipboard || this.imageClipboard || this.textClipboard) && this.clipboardMarker !== '' && text === this.clipboardMarker;
            event.preventDefault();
            if (file && !internal) this.insertImage(file);
            else this.pasteInternal();
        });
        // Remember where the mouse or pen was over the page, so pasted images land there.
        const track = (clientX: number, clientY: number): void => {
            const view = this.viewport.getBoundingClientRect();
            if (clientX < view.left || clientX > view.right || clientY < view.top || clientY > view.bottom) return;
            const point = this.renderer.toPoint(clientX, clientY, 0);
            if (point.x >= 0 && point.x <= this.pageSize.width && point.y >= 0 && point.y <= this.current.height)
                this.lastPointer = {pageId: this.current.id, x: point.x, y: point.y};
        };
        window.addEventListener('livemitschrift-native-input', event => { const {x, y} = (event as CustomEvent<{x: number; y: number}>).detail; track(x, y); });
        this.viewport.addEventListener('pointermove', event => track(event.clientX, event.clientY));
        // Finder drops reach the page because Tauri's own file drop handling is disabled for this window.
        this.viewport.addEventListener('dragover', event => { if (event.dataTransfer?.types.includes('Files')) { event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; } });
        this.viewport.addEventListener('drop', event => {
            const file = imageFile(event.dataTransfer);
            if (!file) return;
            event.preventDefault();
            const point = this.renderer.toPoint(event.clientX, event.clientY, 0);
            this.insertImage(file, {x: point.x, y: point.y});
        });
        element('storage-retry').addEventListener('click', () => { if (!this.ready)
            void this.restore();
        else
            void (async () => { await this.queue.flush(); await this.flushPreferences(); this.status(); })(); });
        element('discard-close').addEventListener('click', () => { void closeApp().catch(report); });
        element('error-close').addEventListener('click', () => { element('error').hidden = true; });
        window.addEventListener('livemitschrift-close-request', () => { void this.prepareClose(); });
        window.addEventListener('pagehide', () => { this.input.finish(); for (const publisher of this.publishers.values()) publisher.stop(); });
        for (const node of document.querySelectorAll('[data-close-dialog]'))
            node.addEventListener('click', () => node.closest('dialog')?.close());
        element('share-server').addEventListener('change',()=>{void this.fillPublisherKey();});
        element('share-load-key').addEventListener('click', () => {void this.fillPublisherKey(true);});
        element('share-copy').addEventListener('click', () => {void this.copyViewerLink();});
        element('share-qr').addEventListener('click', () => this.showQr());
        element('share-toggle').addEventListener('click', () => this.run(async () => {
            const id = this.notebook.id, wasSharing=this.sharing, server = element<HTMLInputElement>('share-server').value;
            this.modifiedTargets.add(id);
            await this.requireSaved();
            if (wasSharing) {
                await syncTarget(id,server,false); this.enabledBooks.delete(id); this.publisher?.stop(); this.sharing=false;
            } else {
                const key=publisherKey(element<HTMLInputElement>('share-key').value.trim()), origin=publisherServer(server).origin;
                const stored=this.storedKeys.get(origin);
                if (element<HTMLInputElement>('share-remember').checked) {
                    if (stored!==key) {await savePublisherKey(server,key); this.storedKeys.set(origin,key);}
                } else if (stored!==null) {await forgetPublisherKey(server); this.storedKeys.set(origin,null);}
                this.serverKeys.set(origin,key);
                this.publisher?.start(server,key);
                try {await syncTarget(id,server,true);} catch(error) {this.publisher?.stop(); throw error;}
                this.enabledBooks.add(id); this.sharingServers.set(id,server); this.sharing=true;
            }
            this.preference('server',server); this.updateSharing(); this.status();
        }));
        element<HTMLAnchorElement>('viewer-link').addEventListener('click', event => { if (this.persistent) {
            event.preventDefault();
            void openLiveViewer((event.currentTarget as HTMLAnchorElement).href).catch(report);
        } });
        window.addEventListener('keydown', event => {
            if (event.target instanceof Element && event.target.closest('input,select,textarea,dialog'))
                return;
            if (event.key === 'Escape' && this.markedTopics.size && !element('drawer').hidden) { this.unmarkTopics(); event.preventDefault(); return; }
            if (event.key === 'Escape' && (!element('tools-panel').hidden || !element('drawer').hidden)) {
                const tools = !element('tools-panel').hidden;
                element('tools-panel').hidden = true; element('drawer').hidden = true;
                this.updateToolbar();
                document.querySelector<HTMLButtonElement>(tools ? '#toolbar [data-action=tools]' : '#toolbar [aria-controls=drawer]')?.focus();
                return;
            }
            if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z') {
                event.preventDefault();
                this.undoRedo(event.shiftKey);
            }
            const clip = (event.metaKey || event.ctrlKey) && !event.altKey ? event.key.toLowerCase() : '';
            // Zoom shortcuts as in browsers and PDF viewers; a locked zoom ignores them.
            if (['+', '=', '-', '0', '9'].includes(clip)) {
                event.preventDefault();
                this.input.finish();
                if (clip === '0') this.zoom.set('fit');
                else if (clip === '9') this.zoom.fitPage();
                else this.zoom.step(clip === '-' ? -1 : 1);
                return;
            }
            if ((clip === 'c' || clip === 'x') && this.selection.length) { event.preventDefault(); this.copySelection(clip === 'x'); return; }
            if ((clip === 'c' || clip === 'x') && this.selectedImage) { event.preventDefault(); this.copyImage(clip === 'x'); return; }
            if ((clip === 'c' || clip === 'x') && this.selectedText) { event.preventDefault(); this.copyText(clip === 'x'); return; }
            if (event.key === 'Enter' && this.selectedText) { event.preventDefault(); const box = this.pageText(this.selectedText); if (box) this.editText(box); return; }
            // The paste event decides between a system clipboard image and internal content; if WebKit
            // sends no paste event (nothing editable is focused), fall back to the internal clipboard.
            if (clip === 'v') { window.clearTimeout(this.pasteFallback); this.pasteFallback = window.setTimeout(() => this.pasteInternal(), 80); return; }
            if ((event.key === 'Backspace' || event.key === 'Delete') && this.selection.length) { event.preventDefault(); this.deleteSelection(); return; }
            if ((event.key === 'Backspace' || event.key === 'Delete') && this.selectedImage) { event.preventDefault(); this.deleteImage(); return; }
            if ((event.key === 'Backspace' || event.key === 'Delete') && this.selectedText) { event.preventDefault(); this.deleteText(); return; }
            if (event.key === 'Escape' && (this.selection.length || this.selectedImage || this.selectedText)) { this.clearSelection(); return; }
            if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey)
                return;
            // Presenter remotes and tablet ExpressKeys usually send these keys.
            const step = ({ArrowRight: 1, PageDown: 1, ArrowLeft: -1, PageUp: -1} as Record<string, number>)[event.key];
            if (step) {
                event.preventDefault();
                this.turnPage(step);
                return;
            }
            const tool = TOOL_KEYS[event.key.toLowerCase()];
            if (tool) this.selectTool(tool);
            else if (event.key.toLowerCase() === 'f' && this.persistent) void toggleFullscreen().catch(report);
        });
        this.viewport.addEventListener('wheel', event => {if (!event.ctrlKey) this.input.finish();}, { passive: true });
        new ResizeObserver(() => this.sizePaper()).observe(this.viewport);
    }
    private async restore(): Promise<void> {
        if (this.ready || this.busy)
            return;
        this.busy = true;
        this.loadError = null;
        this.status();
        try {
            if (this.persistent) {
                this.library = await loadLibrary();
                const stored = this.library.preferences.notebookId, id = this.library.notebooks.find(book => book.id === stored)?.id ?? this.library.notebooks[0]?.id;
                if (!id)
                    throw new Error(t().noNotebooks);
                this.loaded = await loadNotebook(id);
            }
            const savedPositions = parse(this.library.preferences.positions);
            if (savedPositions && typeof savedPositions === 'object')
                for (const [id, y] of Object.entries(savedPositions))
                    if (typeof y === 'number' && Number.isFinite(y) && y >= 0)
                        this.positions[id] = y;
            element<HTMLInputElement>('share-server').value = this.library.preferences.server ?? 'http://127.0.0.1:8000';
            this.pen = penPreferences(parse(this.library.preferences['pen-presets']));
            this.writingIds.splice(0, this.writingIds.length, ...writingActionIds(this.pen));
            const previousLayout = toolbarPreferences(parse(this.library.preferences['toolbar-editor']), this.writingIds, true);
            const toolbarPreference = parse(this.library.preferences['toolbar-writing']) ?? {...previousLayout, pinned: [...this.writingIds]};
            // Actions that joined the writing bar later appear once on existing layouts.
            if (toolbarPreference && typeof toolbarPreference === 'object' && Array.isArray((toolbarPreference as {pinned?: unknown}).pinned)) {
                const pinned = (toolbarPreference as {pinned: unknown[]}).pinned;
                // 0.4: one width button replaces the separate width favorites, in the place of the first.
                if (this.library.preferences['toolbar-width-menu'] !== 'true') pinned.splice(0, pinned.length, ...withWidthMenu(pinned.filter((id): id is string => typeof id === 'string')));
                for (const [flag, ids] of [['toolbar-grid-added', ['grid']], ['toolbar-shapes-added', ['shape', 'snap']], ['toolbar-text-added', ['text']], ['toolbar-image-added', ['image']]] as const) {
                    if (this.library.preferences[flag] === 'true') continue;
                    for (const id of ids) if (!pinned.includes(id)) {
                        const previous = writingActionIds(this.pen)[writingActionIds(this.pen).indexOf(id) - 1]!;
                        pinned.splice(pinned.includes(previous) ? pinned.indexOf(previous) + 1 : pinned.length, 0, id);
                    }
                }
            }
            this.toolbar.configure(toolbarPreference);
            this.preference('toolbar-grid-added', 'true');
            this.preference('toolbar-shapes-added', 'true');
            this.preference('toolbar-text-added', 'true');
            this.preference('toolbar-image-added', 'true');
            this.preference('toolbar-width-menu', 'true');
            const storedShape = this.library.preferences['shape-kind'];
            if (SHAPE_KINDS.includes(storedShape as ShapeKind)) this.shapeKind = storedShape as ShapeKind;
            if (this.library.preferences['selection-mode'] === 'rectangle') this.selectionMode = 'rectangle';
            this.snap = this.library.preferences.snap === 'true';
            this.preference('toolbar-writing', JSON.stringify(this.toolbar.preferences));
            this.zoom.configure(parse(this.library.preferences['zoom-editor']));
            this.preference('zoom-editor', JSON.stringify(this.zoom.preferences));
            const selected = notebookPages(this.notebook).find(page => page.id === this.library.preferences.pageId) ?? notebookPages(this.notebook)[0]!;
            await this.diagnostics.configure(this.library.preferences['input-high-rate'] !== 'false').catch(report);
            this.ready = true;
            this.attachPublisher();
            this.display(selected);
            void this.resumeSharing(this.library.syncTargets ?? []);
        }
        catch (error) {
            this.loadError = errorText(error);
            report(t().loadFailed(errorText(error)));
        }
        finally {
            this.busy = false;
            this.status();
        }
    }
    /** Credential prompts must never hold the offline editor's startup busy. */
    private async resumeSharing(targets: {notebookId:string;server:string}[]): Promise<void> {
            for (const target of targets) {
                if (this.closing) return;
                if (this.modifiedTargets.has(target.notebookId)) continue;
                try {
                    this.sharingServers.set(target.notebookId,target.server);
                    const key=this.serverKeys.get(publisherServer(target.server).origin) ?? (await loadPublisherKey(target.server)).key;
                    if (key) this.storedKeys.set(publisherServer(target.server).origin,key);
                    if (this.closing) return;
                    if (this.modifiedTargets.has(target.notebookId)) continue;
                    if (!key) {this.sharingStates.set(target.notebookId,{phase:'error',viewerUrl:null,detail:t().keyNeeded});continue;}
                    const loaded = target.notebookId === this.notebook.id ? this.loaded : await loadNotebook(target.notebookId);
                    if (this.closing || this.modifiedTargets.has(target.notebookId)) continue;
                    this.serverKeys.set(publisherServer(target.server).origin,key);
                    this.enabledBooks.add(target.notebookId);this.sharingServers.set(target.notebookId,target.server);
                    this.publisherFor(loaded).start(target.server,key);
                } catch(error) {
                    this.sharingStates.set(target.notebookId,{phase:'error',viewerUrl:null,detail:t().syncNotStarted(errorText(error))});
                }
            }
            if (!this.closing) this.attachPublisher();
    }
    private publisherFor(loaded: NotebookLoad): DeltaPublisher {
        const id = loaded.notebook.id;
        let publisher = this.publishers.get(id);
        if (!publisher) {
            const snapshot = (): NotebookSnapshot => ({type:'notebook',notebook:this.notebook.id===id ? this.notebook : loaded.notebook,
                position:this.notebook.id===id ? this.position() : {pageId:notebookPages(loaded.notebook)[0]!.id,y:0}});
            const state = (state: SharingState): void => {
                this.sharingStates.set(id,state);
                if (this.notebook.id===id) {this.sharingState=state;this.updateSharing();this.updateToolbar();}
            };
            publisher = new DeltaPublisher(snapshot, loaded.secret, readPdfAsset, readImageAsset, state, {status:()=>syncStatus(id),checkpoint:()=>syncCheckpoint(id),outgoing:after=>outgoingChanges(id,after),acknowledge:sequence=>acknowledgeChanges(id,sequence),preview:()=>this.notebook.id===id ? snapshot() : null});
            this.publishers.set(id,publisher);
        }
        return publisher;
    }
    private attachPublisher(): void {
        this.publisher = this.publisherFor(this.loaded);
        this.sharing = this.enabledBooks.has(this.notebook.id);
        if (this.sharingServers.has(this.notebook.id)) element<HTMLInputElement>('share-server').value=this.sharingServers.get(this.notebook.id)!;
        this.sharingState = this.sharingStates.get(this.notebook.id) ?? {phase:'off',viewerUrl:null};
        this.updateSharing();
    }
    private async requireSaved(): Promise<void> {
        if (!await this.queue.flush()) throw new Error(t().saveFirstLocally);
    }
    /**
     * Export dialog for the current topic: a remembered folder per notebook, an
     * editable file name and a page range that defaults to the pages written
     * since the previous export of this topic, up to the visible page.
     */
    private exportDialog(): void {
        if (!this.ready || this.busy || this.closing) return;
        const topic = this.notebook.topics.find(topic => topic.pages.some(page => page.id === this.current.id))!;
        const pages = topic.pages, current = pages.findIndex(page => page.id === this.current.id) + 1;
        const folderKey = `export-folder:${this.notebook.id}`, lastKey = `export-last:${topic.id}`;
        const last = pages.findIndex(page => page.id === this.library.preferences[lastKey]) + 1 || null;
        let folder = this.library.preferences[folderKey] || null;
        const dialog = this.dialog(t().exportPdf), form = document.createElement('form');
        form.className = 'export-form';
        const field = (text: string, input: HTMLElement): HTMLLabelElement => { const label = document.createElement('label'); label.textContent = text; label.append(input); return label; };

        const folderRow = document.createElement('div'), folderText = document.createElement('span'), chooseFolder = document.createElement('button');
        folderRow.className = 'export-folder';
        chooseFolder.type = 'button'; chooseFolder.textContent = t().chooseFolder; chooseFolder.dataset.action = 'export-folder';
        chooseFolder.title = t().chooseFolderHint;
        const showFolder = (): void => { folderText.textContent = folder ?? t().noFolder; folderText.title = folder ?? ''; };
        const pickFolder = async (): Promise<boolean> => {
            const chosen = await chooseExportFolder(folder, t().chooseFolderTitle);
            if (!chosen) return false;
            folder = chosen; this.preference(folderKey, chosen); showFolder(); return true;
        };
        chooseFolder.addEventListener('click', () => { void pickFolder().catch(error => { message.textContent = errorText(error); }); });
        showFolder();
        folderRow.append(folderText, chooseFolder);

        const name = document.createElement('input');
        name.name = 'export-name'; name.required = true; name.maxLength = 204;
        name.value = exportFileName(this.notebook.title, topic.title, new Date());
        name.title = t().fileNameHint;

        const scope = document.createElement('fieldset'), legend = document.createElement('legend'), range = document.createElement('input');
        legend.textContent = t().pages;
        const choice = (value: string, text: string, help: string): HTMLInputElement => {
            const radio = document.createElement('input'), label = document.createElement('label');
            radio.type = 'radio'; radio.name = 'export-scope'; radio.value = value; radio.title = help;
            label.className = 'export-choice'; label.append(radio, document.createTextNode(text));
            scope.append(label); return radio;
        };
        scope.append(legend);
        const all = choice('all', t().allPages(pages.length), t().allPagesHint),
            partial = choice('range', t().range, t().rangeHint);
        partial.checked = true;
        range.name = 'export-range'; range.value = defaultExportRange(last, current);
        range.title = t().rangeFieldHint;
        range.addEventListener('focus', () => { partial.checked = true; });
        partial.parentElement!.append(range);
        const hint = document.createElement('p');
        hint.textContent = t().currentPageOf(current, pages.length) + (last ? t().lastExported(last) : '');
        scope.append(hint);

        const message = document.createElement('p'); message.className = 'export-message'; message.setAttribute('role', 'status');
        const actions = document.createElement('div'), cancel = document.createElement('button'), submit = document.createElement('button');
        actions.className = 'dialog-actions';
        cancel.type = 'button'; cancel.textContent = t().close; cancel.title = t().exportCloseHint; cancel.addEventListener('click', () => dialog.close());
        submit.type = 'submit'; submit.className = 'primary'; submit.textContent = t().exportStart;
        submit.title = t().exportStartHint;
        actions.append(cancel, submit);
        form.append(field(t().folder, folderRow), field(t().fileName, name), scope, message, actions);

        form.addEventListener('submit', event => {
            event.preventDefault();
            const fileName = validExportFileName(name.value);
            const selected = all.checked ? pages.map((_, index) => index + 1) : parsePageRange(range.value, pages.length);
            if (!fileName) { message.textContent = t().invalidFileNameHint; return; }
            if (!selected) { message.textContent = t().invalidRange(pages.length); return; }
            if (this.busy) { message.textContent = t().waitAndRetry; return; }
            submit.disabled = true;
            message.textContent = t().exportCreating;
            this.run(async () => {
                try {
                    if (!folder && !await pickFolder()) { message.textContent = t().chooseFolderFirst; return; }
                    const saved = await this.exportPdf({...topic, pages: selected.map(number => pages[number - 1]!)}, folder!, fileName);
                    if (!saved) { message.textContent = t().notSaved; return; }
                    this.preference(lastKey, pages[selected.at(-1)! - 1]!.id);
                    message.textContent = t().exportSaved(fileName);
                } catch (error) {
                    message.textContent = t().exportFailed(errorText(error));
                } finally {
                    submit.disabled = false;
                }
            });
        });
        dialog.append(form);
        dialog.showModal();
        submit.focus();
    }
    /** Returns false if the user declined to replace an existing file. */
    private async exportPdf(topic: Topic, folder: string, name: string): Promise<boolean> {
        await this.requireSaved();
        const {exportTopicPdf} = await import('@livemitschrift/pdf/export');
        // The text box fonts are bundled with the app (same files as the stylesheet uses).
        const readFont = async (url: string): Promise<Uint8Array> => new Uint8Array(await (await fetch(url)).arrayBuffer());
        const pdf = await exportTopicPdf(topic, readPdfAsset, {readImage: readImageAsset, readFonts: async () => ({sans: await readFont(sansFontUrl), mono: await readFont(monoFontUrl)})});
        if (await exportPdfToFolder(folder, name, false, pdf) === 'saved') return true;
        if (!await this.confirmDelete(t().replaceFile, t().fileExists(name), undefined, t().replace)) return false;
        return await exportPdfToFolder(folder, name, true, pdf) === 'saved';
    }
    private manage(): void {
        const dialog=this.dialog(t().manageTitle);
        const section=(heading:string,items:{id:string;title:string}[]) => {
            const title=document.createElement('h3'); title.textContent=heading; dialog.append(title);
            for (const [index,item] of items.entries()) {
                const row=document.createElement('div'); row.className='management-row';
                const label=document.createElement('span');label.textContent=item.title; row.append(label);
                row.append(button(t().renameItem(item.title),'pen',()=>this.askTitle(t().rename,item.title,name=>this.run(async()=>{
                    await this.requireSaved(); await renameItem(item.id,item.id,name); await this.reloadMetadata(); this.manage();
                }),t().save)));
                for (const delta of [-1,1]) {
                    const move=button(delta<0?t().moveUp(item.title):t().moveDown(item.title),delta<0?'up':'down',()=>this.run(async()=>{
                        await this.requireSaved(); const ids=items.map(item=>item.id); [ids[index],ids[index+delta]]=[ids[index+delta]!,ids[index]!];
                        await reorderItems(null,ids);await this.reloadMetadata();this.manage();
                    }));
                    move.disabled=index+delta<0||index+delta>=items.length; row.append(move);
                }
                const remove=button(t().deleteItem(item.title),'trash',()=>this.deleteNotebookFlow(item.id,()=>this.manage()),t().deleteNotebookHint);
                remove.classList.add('danger'); remove.disabled=items.length<=1; row.append(remove);
                dialog.append(row);
            }
        };
        section(t().notebooks,this.library.notebooks);
        const heading = document.createElement('h3'); heading.textContent = t().topicsOf(this.notebook.title); dialog.append(heading);
        const again = (): void => this.manage();
        const row = (item: {id: string; title: string}, inFolder: boolean, rename: () => void, move: (step: -1 | 1) => TopicArrangement | null, remove: () => void, hint: string, removable: boolean): void => {
            const node = document.createElement('div'); node.className = inFolder ? 'management-row in-folder' : 'management-row';
            const label = document.createElement('span'); label.textContent = item.title;
            node.append(label, button(t().renameItem(item.title), 'pen', rename));
            for (const step of [-1, 1] as const) {
                const next = move(step), control = button(step < 0 ? t().moveUp(item.title) : t().moveDown(item.title), step < 0 ? 'up' : 'down', () => this.arrange(next!, again));
                control.disabled = !next; node.append(control);
            }
            const deletion = button(t().deleteItem(item.title), 'trash', remove, hint);
            deletion.classList.add('danger'); deletion.disabled = !removable; node.append(deletion);
            dialog.append(node);
        };
        const folders = this.notebook.folders ?? [];
        for (const {folder, topics} of topicGroups(this.notebook)) {
            if (folder) {
                const index = folders.indexOf(folder);
                row(folder, false, () => this.renameFolderDialog(folder, again), step => folders[index + step] ? moveFolder(this.notebook, folder.id, step) : null,
                    () => this.deleteFolderFlow(folder.id, again), t().deleteFolderHint, true);
                dialog.lastElementChild!.firstElementChild!.insertAdjacentHTML('beforebegin', icon('folder'));
            }
            // Arrows sort within the folder or the top level; moving between them happens in the drawer.
            for (const [index, topic] of topics.entries())
                row(topic, folder !== null, () => this.askTitle(t().rename, topic.title, name => this.run(async () => { await this.requireSaved(); await renameItem(this.notebook.id, topic.id, name); await this.reloadMetadata(); this.manage(); }), t().save),
                    step => topics[index + step] ? moveTopic(this.notebook, topic.id, folder?.id ?? null, step < 0 ? topics[index - 1]!.id : topics[index + 2]?.id ?? null) : null,
                    () => this.deleteTopicFlow([topic.id], again), t().deleteTopicHint, true);
        }
        dialog.showModal();
    }
    private async reloadMetadata(): Promise<void> {
        const pageId=this.current.id; this.library=await loadLibrary();this.loaded=await loadNotebook(this.notebook.id);
        this.display(findPage(this.notebook,pageId));this.publisher?.changed();
    }
    private display(page: NotePage): void {
        if (this.textEditor.active && this.current !== page) this.finishText();
        if (this.laserActive || this.pendingPointer) this.pointer(null);
        this.laserActive = false; this.laser.clear();
        this.clearSelection();
        this.current = page;
        Object.assign(this.pageSize, { width: page.width, height: page.height });
        this.ink.replace({ type: 'snapshot', page: this.pageSize, strokes: page.strokes });
        page.strokes = [...this.ink.strokes.values()];
        this.sizePaper();
        this.applyGrid();
        this.images.render(page.images ?? []);
        this.texts.render(page.texts ?? []);
        this.viewport.scrollTop = (this.positions[page.id] ?? 0) * this.paper.getBoundingClientRect().width / page.width;
        this.renderer.invalidate();
        this.updateToolbar();
        const folder = folderOf(this.notebook, page.id);
        if (folder) this.setCollapsed(folder, false);
        this.drawer();
        element('pdf-status').textContent = page.background ? t().slide(page.background.name, page.background.pageNumber) : t().noBackground;
        void this.pdf.set(page.background).catch(error => report(t().pdfLoadFailed(errorText(error))));
        this.preference('pageId', page.id);
        this.preference('notebookId', this.notebook.id);
        const topic = this.currentTopic();
        if (topic) this.preference(LAST_PAGES_KEY, JSON.stringify(rememberPage(parseLastPages(this.library.preferences[LAST_PAGES_KEY]), this.notebook.id, topic.id, page.id)));
    }
    private async selectPage(id: string): Promise<void> { if (!await this.queue.flush())
        throw new Error(t().saveFirst); this.display(findPage(this.notebook, id)); this.publisher?.publish({ type: 'viewport', position: { pageId: id, y: this.positions[id] ?? 0 } }); }
    private async selectNotebook(id: string): Promise<void> { if (!await this.queue.flush())
        throw new Error(t().saveFirst); const loaded = await loadNotebook(id); this.loaded = loaded; this.attachPublisher();
        this.display(resumePage(notebookPages(this.notebook), parseLastPages(this.library.preferences[LAST_PAGES_KEY]).notebooks[id])!); }
    private run(action: () => Promise<void>): void {
        if (this.busy || !this.ready || this.closing)
            return;
        this.input.finish();
        this.busy = true;
        this.status();
        this.structureTask = action().catch(report).finally(() => { this.structureTask = null; this.busy = false; this.status(); if (!element('drawer').hidden)
            this.drawer(); });
    }
    private async importPdf(file: File): Promise<void> {
        if (file.size > MAX_PDF_BYTES)
            throw new Error(t().pdfTooLarge(MAX_PDF_BYTES / 1_000_000));
        if (!await this.queue.flush())
            throw new Error(t().saveFirst);
        element('pdf-status').textContent = t().pdfChecking;
        const bytes = new Uint8Array(await file.arrayBuffer()), document = await loadPdfDocument(bytes);
        const metadata: Omit<NonNullable<NotePage['background']>, 'assetId'>[] = [];
        try {
            for (let number = 1; number <= document.numPages; number++) {
                const page = await document.getPage(number), size = page.getViewport({ scale: 1 });
                metadata.push({ name: [...file.name].slice(0, 200).join(''), pageNumber: number, width: size.width, height: size.height });
                page.cleanup();
            }
        }
        finally {
            await document.loadingTask.destroy();
        }
        const assetId = await storePdfAsset(bytes), name = [...file.name.replace(/\.pdf$/i, '')].slice(0, 200).join('') || 'PDF';
        const id = await createTopic(this.notebook.id, name, metadata.map(page => ({ ...page, assetId })));
        this.loaded = await loadNotebook(this.notebook.id);
        this.display(this.notebook.topics.find(topic => topic.id === id)!.pages[0]!);
        this.publisher?.refresh();
    }
    private finishGesture(): void { if (this.laserActive) { this.laserActive = false; this.pointer(null); } if (this.textGesture) { this.textGesture = false; this.status(); return; } if (this.lassoPath || this.move || this.imageDrag || this.textDrag) this.lassoEnd(); this.endShape(); this.endHold(); this.session.finish(); if (this.erased.size) {
        this.queue.enqueue(this.history().record(this.current.id, this.current.height, [], [...this.erased.values()]));
        this.erased.clear();
    } this.lastErase = null; this.status(); }
    // ---- Shapes and snapping ---------------------------------------------------
    /** Grid spacing for snapping and axis ticks: the page's grid, else 5 mm. */
    private gridSpacing(): number {
        const grid = effectiveGrid(this.notebookGrid(), this.currentTopic()?.id ?? '', this.current.id);
        return gridSpacingUnits(grid.style === 'none' ? DEFAULT_SNAP_MM : grid.spacing);
    }
    private snapped(point: {x: number; y: number}): {x: number; y: number} {
        return this.snap ? snapToGrid(point, this.gridSpacing()) : {x: point.x, y: point.y};
    }
    private shapeGeometry(): Point[][] {
        const drag = this.shapeDrag, spacing = this.gridSpacing();
        if (!drag) return [];
        // Clamp to the page width and the maximal page height; document coordinates are never negative.
        const clamp = (point: Point): Point => ({...point, x: Math.min(this.pageSize.width, Math.max(0, point.x)), y: Math.min(MAX_DOCUMENT_HEIGHT, Math.max(0, point.y))});
        return shapeStrokes(this.shapeKind, drag.start, drag.end, {tickSpacing: spacing, snap: this.snap ? spacing : null}).map(points => points.map(clamp));
    }
    private previewShape(): void {
        this.shapePreview.show(this.shapeGeometry(), this.color, pressureWidth(this.width, SHAPE_PRESSURE));
    }
    /** Commit the dragged shape as ordinary strokes in one undoable edit; tiny drags (taps) draw nothing. */
    private endShape(): void {
        const drag = this.shapeDrag;
        if (!drag) return;
        const strokes = this.shapeGeometry();
        this.shapeDrag = null;
        this.shapePreview.hide();
        if (Math.hypot(drag.end.x - drag.start.x, drag.end.y - drag.start.y) < LINE_MIN_LENGTH_PX / this.renderer.pixelsPerUnit || !strokes.length) return;
        const lowest = Math.max(...strokes.flat().map(point => point.y));
        if (lowest > this.current.height) {
            this.current.height = Math.min(MAX_DOCUMENT_HEIGHT, Math.ceil(lowest) + 200);
            this.pageSize.height = this.current.height;
            this.sizePaper();
        }
        const inserted: Stroke[] = strokes.map(points => ({id: createStrokeId(), color: this.color, width: this.width, order: this.current.nextOrder++, complete: true, points}));
        this.commitEdit(this.history().record(this.current.id, this.current.height, inserted, []));
    }
    private shapeMenu(): void {
        this.input.finish();
        openActionMenu(actionAnchor('shape'), t().chooseShape, SHAPE_KINDS.map(kind => ({
            label: shapeLabel(kind), description: t().shapeChoice(shapeLabel(kind), shapeHint(kind)), icon: `shape-${kind}`, checked: kind === this.shapeKind, value: kind,
            run: () => { this.shapeKind = kind; this.preference('shape-kind', kind); this.selectTool('shape'); },
        })));
    }
    /** Widths of the tool being used; shapes are always drawn with the round pen. */
    private widthChoice(): {kind: string; widths: number[]; width: number; choose(width: number): void} {
        if (this.drawingTool === 'highlighter')
            return {kind: t().markerWidth, widths: this.pen.markerWidths, width: this.pen.markerWidth, choose: width => this.chooseMarker(this.pen.markerColor, width)};
        if (this.pen.calligraphy && this.drawingTool !== 'shape')
            return {kind: t().nibWidth, widths: this.pen.nibWidths, width: this.pen.nibWidth, choose: width => { this.pen.nibWidth = width; this.choosePen(this.color, this.width); }};
        return {kind: t().strokeWidth, widths: this.pen.widths, width: this.width, choose: width => this.choosePen(this.color, width)};
    }
    /** The pen button's menu: round pen or calligraphy nib. */
    private penMenu(): void {
        this.input.finish();
        const choice = (calligraphy: boolean, label: string, description: string, icon: string) => ({label, description, icon, checked: calligraphy === this.pen.calligraphy, value: calligraphy ? 'calligraphy' : 'round',
            run: () => { this.pen.calligraphy = calligraphy; this.choosePen(this.color, this.width); }});
        openActionMenu(actionAnchor('pen'), t().choosePenKind, [
            choice(false, t().roundPen, t().roundPenChoice, 'pen'),
            choice(true, t().calligraphyPen, t().calligraphyPenChoice, 'nib'),
        ]);
    }
    private selectionMenu(): void {
        this.input.finish();
        const choice = (mode: 'lasso' | 'rectangle', label: string, description: string, icon: string) => ({label, description, icon, checked: mode === this.selectionMode, value: mode,
            run: () => { this.selectionMode = mode; this.preference('selection-mode', mode); this.selectTool('lasso'); }});
        openActionMenu(actionAnchor('lasso'), t().chooseSelection, [
            choice('lasso', t().lasso, t().lassoChoice, 'lasso'),
            choice('rectangle', t().rectangleSelection, t().rectangleSelectionChoice, 'select-rectangle'),
        ]);
    }
    /** The width button's menu: the widths of the pen, the nib or the marker. */
    private widthMenu(): void {
        this.input.finish();
        const {kind, widths, width: current, choose} = this.widthChoice(), marking = this.drawingTool === 'highlighter';
        openActionMenu(actionAnchor('width'), kind, widths.map((width, index) => ({
            label: t().widthValue(kind, formatNumber(width)), strokeWidth: width, checked: width === current, value: String(index),
            description: marking ? t().markerWidthChoice(formatNumber(width)) : t().penWidthChoice(formatNumber(width)),
            run: () => choose(width),
        })));
    }
    private toggleSnap(): void {
        this.snap = !this.snap;
        this.preference('snap', String(this.snap));
        this.status();
    }
    // ---- Hold-to-straighten ---------------------------------------------------
    // The pen input sends no samples while the pen rests, so a timer checks for
    // the hold; it is restarted whenever the pen leaves the hold radius.
    private scheduleHold(): void {
        window.clearTimeout(this.holdTimer);
        this.holdTimer = window.setTimeout(() => this.checkHold(), this.hold.remaining(performance.now()));
    }
    private trackHold(points: Point[]): void {
        const now = performance.now();
        let moved = false;
        for (const point of points) moved = this.hold.move(point, now, this.renderer.pixelsPerUnit) || moved;
        if (moved) this.scheduleHold();
    }
    private checkHold(): void {
        this.holdTimer = undefined;
        const end = this.hold.held(performance.now(), this.renderer.pixelsPerUnit);
        if (end) this.startLine(end);
    }
    /**
     * Replace the freehand stroke by a line preview. The stroke was never
     * recorded or stored; readers already saw it, so it is ended and removed for
     * them (the server rejects removing unfinished ink). The line itself is
     * drawn as a normal stroke on pen-up, so undo, sync and export apply.
     */
    private startLine(end: Point): void {
        const stroke = this.session.discard();
        this.hold.reset();
        if (!stroke) return;
        const [freeStart, freeStop] = straightLine(stroke.points, end);
        const start = {...freeStart, ...this.snapped(freeStart)}, stop = {...freeStop, ...this.snapped(freeStop)};
        this.straight = {start, end: stop};
        this.current.strokes = [...this.ink.strokes.values()];
        this.renderer.invalidate();
        this.publisher?.publish({ type: 'ink', pageId: this.current.id, operation: { type: 'stroke_end', stroke_id: stroke.id } });
        this.publisher?.publish({ type: 'edit', edit: { id: createStrokeId(), pageId: this.current.id, insert: [], remove: [stroke.id], height: this.current.height } });
        if (stroke.nibAngle !== undefined) this.linePreview.showNib(start, stop, stroke.color, stroke.width, stroke.nibAngle);
        else this.linePreview.show(start, stop, stroke.color, stroke.highlighter ? stroke.width : pressureWidth(stroke.width, start.pressure), stroke.highlighter === true);
    }
    private endHold(): void {
        window.clearTimeout(this.holdTimer);
        this.holdTimer = undefined;
        this.hold.reset();
        const line = this.straight;
        if (!line) return;
        this.straight = null;
        this.linePreview.hide();
        this.session.start(line.start);
        this.session.append([line.end]);
        this.session.finish();
    }
    private erase(point: Point): void {
        const from = this.lastErase ?? point, removed: Stroke[] = [];
        for (const stroke of this.ink.strokes.values())
            if (stroke.complete && hitStroke(stroke, from, point, 12 / this.renderer.pixelsPerUnit)) {
                removed.push(structuredClone(stroke));
                this.ink.strokes.delete(stroke.id);
            }
        this.lastErase = point;
        if (!removed.length)
            return;
        for (const stroke of removed)
            this.erased.set(stroke.id, stroke);
        this.current.strokes = [...this.ink.strokes.values()];
        this.renderer.invalidate();
        this.publisher?.publish({ type: 'edit', edit: { id: createStrokeId(), pageId: this.current.id, insert: [], remove: removed.map(stroke => stroke.id), height: this.current.height } });
        this.status();
    }
    private undoRedo(redo: boolean): void {
        if (!this.ready || this.busy || this.closing)
            return;
        this.input.finish();
        if (this.textEditor.active) this.finishText();
        this.clearSelection();
        const edit = redo ? this.history().redo() : this.history().undo();
        if (!edit)
            return;
        applyNotebookEvent(this.notebook, { type: 'edit', edit });
        this.ink.replace({ type: 'snapshot', page: this.pageSize, strokes: this.current.strokes });
        this.current.strokes = [...this.ink.strokes.values()];
        this.queue.enqueue(edit);
        this.publisher?.publish({ type: 'edit', edit });
        this.renderer.invalidate();
        this.images.render(this.current.images ?? []);
        this.texts.render(this.current.texts ?? []);
        this.status();
    }
    private sizePaper(): void {this.zoom.resize();}
    private viewChanged(y: number): void {
        if (!this.ready || this.busy)
            return;
        this.positions[this.current.id] = Math.min(y, this.current.height);
        this.preference('positions', JSON.stringify(this.positions));
        this.schedulePosition();
        if (this.viewport.scrollTop + this.viewport.clientHeight > this.viewport.scrollHeight - 350 && this.current.height < MAX_DOCUMENT_HEIGHT) {
            this.current.height = Math.min(MAX_DOCUMENT_HEIGHT, this.current.height + 1600);
            this.pageSize.height = this.current.height;
            this.sizePaper();
            this.queue.enqueue({ id: createStrokeId(), pageId: this.current.id, insert: [], remove: [], height: this.current.height });
            this.publisher?.publish({ type: 'extent', pageId: this.current.id, height: this.current.height });
        }
    }
    private position(): ViewPosition {
        return { pageId: this.current.id, y: Math.min(this.current.height, this.renderer.visibleY) };
    }
    private schedulePosition(): void { if (this.viewportTimer === undefined)
        this.viewportTimer = window.setTimeout(() => { this.viewportTimer = undefined; this.publisher?.publish({ type: 'viewport', position: this.position() }); }, 80); }
    private preference(key: string, value: string): void { this.library.preferences[key] = value; if (!this.persistent)
        return; this.pendingPreferences.set(key, value); window.clearTimeout(this.preferenceTimer); this.preferenceTimer = window.setTimeout(() => { void this.flushPreferences(); }, 800); }
    private flushPreferences(): Promise<boolean> {
        window.clearTimeout(this.preferenceTimer);
        if (this.preferenceTask)
            return this.preferenceTask;
        this.preferenceError = null;
        this.preferenceTask = (async () => { try {
            while (this.pendingPreferences.size) {
                const [key, value] = this.pendingPreferences.entries().next().value!;
                await setPreference(key, value);
                if (this.pendingPreferences.get(key) === value)
                    this.pendingPreferences.delete(key);
            }
            return true;
        }
        catch (error) {
            this.preferenceError = errorText(error);
            report(t().viewSaveFailed(errorText(error)));
            return false;
        } })().finally(() => { this.preferenceTask = null; this.status(); });
        return this.preferenceTask;
    }
    private status(): void {
        const state = this.queue.state, error = this.loadError ?? state.error ?? this.preferenceError, writing = [...this.ink.strokes.values()].some(stroke => !stroke.complete) || this.erased.size > 0, status = element('save-status');
        status.textContent = !this.persistent ? t().previewNotSaved : this.loadError ? t().pageLoadFailed : !this.ready ? t().loadingPage : error ? t().notSavedPending(state.pending) : state.pending ? t().saving : writing ? t().strokePending : t().savedLocally;
        status.dataset.state = error ? 'error' : state.pending || writing ? 'pending' : 'ready';
        element('stroke-count').textContent = t().strokes(this.ink.strokes.size);
        const retry = element<HTMLButtonElement>('storage-retry');
        retry.hidden = !error;
        retry.disabled = state.saving || this.busy;
        if (error)
            report(this.loadError ? t().loadFailed(errorText(error)) : t().saveFailed(errorText(error)));
        this.paper.dataset.tool = this.drawingTool;
        this.updateToolbar();
        this.updateSharing();
    }
    private updateToolbar(): void {
        if (!this.toolbar)
            return;
        const disabled = !this.ready || this.busy || this.closing;
        const drawer = button(t().drawer, 'drawer', () => this.togglePanel('drawer'));
        drawer.title = t().drawerHint;
        drawer.setAttribute('aria-controls', 'drawer');
        drawer.setAttribute('aria-expanded', String(!element('drawer').hidden));
        drawer.disabled = disabled;
        const tools = button(t().tools, 'tools', () => this.togglePanel('tools-panel'));
        tools.title = t().toolsHint;
        tools.dataset.action = 'tools';
        tools.disabled = disabled;
        tools.setAttribute('aria-controls', 'tools-panel');
        tools.setAttribute('aria-expanded', String(!element('tools-panel').hidden));
        // The topic is shown in the drawer and the page counter's tooltip, not as bar text.
        const topic = this.notebook.topics.find(topic => topic.pages.some(page => page.id === this.current.id));
        const navigation = document.createElement('div');
        navigation.className = 'page-navigation';
        const pages = topic?.pages ?? [this.current], index = pages.findIndex(page => page.id === this.current.id);
        const previous = button(t().previousPage, 'left', () => this.run(() => this.selectPage(pages[index - 1]!.id)));
        previous.disabled = disabled || index <= 0;
        const count = document.createElement('button');
        count.type = 'button';
        count.className = 'page-count';
        count.textContent = `${index + 1} / ${pages.length}`;
        count.title = t().pageCountHint(this.notebook.title, topic?.title ?? t().defaultTopic);
        count.setAttribute('aria-label', t().pageCountLabel(index + 1, pages.length, topic?.title ?? t().defaultTopic));
        count.disabled = disabled;
        count.addEventListener('click', () => { this.input.finish(); this.pagePicker(pages, index); });
        const next = button(t().nextPage, 'right', () => this.run(() => this.selectPage(pages[index + 1]!.id)));
        next.disabled = disabled || index >= pages.length - 1;
        navigation.append(previous, count, next);
        const indicator = document.createElement('span');
        indicator.className = 'save-indicator';
        indicator.dataset.state = element('save-status').dataset.state ?? 'ready';
        indicator.title = element('save-status').textContent ?? t().localStatus;
        indicator.setAttribute('role', 'img');
        indicator.setAttribute('aria-label', indicator.title);
        const connectionLabels = {off:t().connectionOff,connecting:t().connectionConnecting,live:t().connectionLive,reconnecting:t().connectionReconnecting,error:t().connectionError};
        const connectionLabel = this.sharingState.detail ?? connectionLabels[this.sharingState.phase];
        const connection = button(t().connection, 'cloud', () => this.openSharing(), t().connectionHint(connectionLabel));
        connection.dataset.connection = this.sharingState.phase;
        connection.className = 'connection-indicator';
        connection.setAttribute('aria-label', t().connectionLabel(connectionLabel));
        // A short word next to the dot, so the state does not rely on colour alone.
        const connectionWords = {off:t().connectionWordOff,connecting:t().connectionWordConnecting,live:t().connectionWordLive,reconnecting:t().connectionWordReconnecting,error:t().connectionWordError};
        const word = document.createElement('span');
        word.className = 'button-label connection-word';
        word.textContent = connectionWords[this.sharingState.phase];
        connection.append(word);
        connection.disabled = disabled || !this.persistent;
        const descriptions: Record<string, string> = {
            undo: t().undoHint,
            redo: t().redoHint,
            pen: this.pen.calligraphy ? t().calligraphyPenHint : t().penHint,
            highlighter: t().highlighterHint,
            lasso: this.selectionMode === 'rectangle' ? t().rectangleSelectionHint : t().lassoHint,
            laser: t().laserHint,
            fullscreen: t().fullscreenHint,
            qr: t().qrHint,
            settings: t().settingsHint,
            eraser: t().eraserHint,
            image: t().imageHint,
            'blank-page': t().blankPageHint,
            zoom: t().zoomHint,
            text: t().textHint,
            shape: t().shapeHint(shapeLabel(this.shapeKind), shapeHint(this.shapeKind)),
            snap: t().snapHint,
            grid: t().gridActionHint,
            share: t().shareHint,
            export: t().exportTopicHint,
            backup: t().backupHint,
            'restore-backup': t().restoreHint,
            diagnostics: t().diagnosticsHint,
            manage: t().manageActionHint,
            'pen-presets': t().penPresetsHint,
            customize: t().customizeHint,
            language: t().languageHint,
        };
        const action = (id: string, label: string, name: string, run: () => void, extra: Partial<ToolbarAction> = {}): ToolbarAction => ({ id, label, description: descriptions[id], icon: name, run, disabled, group: writingActionGroup(id), ...extra });
        const marking = this.drawingTool === 'highlighter', sizes = this.widthChoice(), penIcon = this.pen.calligraphy ? 'nib' : 'pen';
        this.toolbar.update([drawer, tools, navigation, indicator, connection], [
            action('undo', t().undo, 'undo', () => this.undoRedo(false), {disabled: disabled || !this.history().canUndo}),
            action('redo', t().redo, 'redo', () => this.undoRedo(true), {disabled: disabled || !this.history().canRedo}),
            action('pen', this.pen.calligraphy ? t().calligraphyPen : t().pen, penIcon, () => { if (this.tool === 'pen') this.penMenu(); else this.selectTool('pen'); }, {pressed: this.drawingTool === 'pen', menu: () => this.penMenu()}),
            action('eraser', t().eraser, 'eraser', () => this.selectTool('eraser'), {pressed: this.drawingTool === 'eraser'}),
            action('highlighter', t().highlighter, 'marker', () => this.selectTool('highlighter'), {pressed: this.drawingTool === 'highlighter'}),
            action('lasso', this.selectionMode === 'rectangle' ? t().rectangleSelection : t().lasso, this.selectionMode === 'rectangle' ? 'select-rectangle' : 'lasso', () => { if (this.tool === 'lasso') this.selectionMenu(); else this.selectTool('lasso'); }, {pressed: this.drawingTool === 'lasso', menu: () => this.selectionMenu()}),
            action('laser', t().laser, 'laser', () => this.selectTool('laser'), {pressed: this.drawingTool === 'laser'}),
            this.blankPageAction(action),
            action('grid', t().gridAction, 'grid', () => this.gridDialog()),
            action('text', t().text, 'text', () => this.selectTool('text'), {pressed: this.drawingTool === 'text'}),
            action('image', t().image, 'image', () => element<HTMLInputElement>('image-file').click(), { disabled: disabled || !this.persistent }),
            action('shape', t().shape(shapeLabel(this.shapeKind)), `shape-${this.shapeKind}`, () => { if (this.tool === 'shape') this.shapeMenu(); else this.selectTool('shape'); }, {pressed: this.drawingTool === 'shape', menu: () => this.shapeMenu()}),
            action('snap', t().snap, 'snap', () => this.toggleSnap(), {pressed: this.snap}),
            // While marking, the width button and the shared color slots show the marker presets.
            action('width', t().widthValue(sizes.kind, formatNumber(sizes.width)), marking ? 'marker' : penIcon, () => this.widthMenu(),
                {description: t().widthHint(sizes.kind), strokeWidth: sizes.width, menu: () => this.widthMenu()}),
            ...(marking ? this.pen.markerColors.map((color, index) => action(`color-${index}`, t().markerColor(color), 'marker',
                () => this.chooseMarker(color, this.pen.markerWidth), {description: t().markerColorHint(color), color, pressed: this.pen.markerColor === color}))
                : this.pen.colors.map((color, index) => action(`color-${index}`, t().penColor(color), 'pen',
                () => this.choosePen(color, this.width), {description: t().penColorHint(color), color, pressed: this.color === color}))),
        ]);
        const settings = [
            action('backup', t().backup, 'backup', () => this.run(async()=>{await this.requireSaved();await backupNotebook(this.notebook.id);}), {disabled:disabled||!this.persistent}),
            action('restore-backup', t().restore, 'restore', () => element<HTMLInputElement>('backup-file').click(), {disabled:disabled||!this.persistent}),
            action('manage', t().manageAction, 'list-edit', () => this.manage()),
            action('pen-presets', t().penPresets, 'pen', () => this.penOptions()),
            action('customize', t().customize, 'toolbar', () => this.toolbar.openCustomizer()),
            action('diagnostics', t().diagnostics, 'diagnostic', () => { this.input.finish(); this.diagnostics.refresh(); element<HTMLDialogElement>('diagnostics-dialog').showModal(); this.paintObservation(); }),
            action('language', t().language(LANGUAGE_NAMES[currentLocale()]), 'language', () => this.languageDialog()),
        ];
        // The panel keeps lecture actions; rarely used administration opens a dialog.
        this.renderTools([
            action('zoom', t().zoom(this.zoom.modeLabel, this.zoom.locked), this.zoom.locked ? 'lock' : 'zoom', () => { this.input.finish(); this.zoomMenu(); }),
            action('share', t().share, 'link', () => this.openSharing(), { pressed: this.sharing, disabled: disabled || !this.persistent }),
            action('qr', t().qr, 'qr', () => this.showQr(), { disabled: !this.sharingState.viewerUrl }),
            action('fullscreen', t().fullscreen, 'fullscreen', () => {void toggleFullscreen().catch(report);}, { disabled: !this.persistent }),
            action('export', t().exportTopic, 'download', () => this.exportDialog(), {disabled:disabled||!this.persistent}),
            action('settings', t().settings, 'settings', () => this.settingsDialog(settings)),
        ]);
    }
    private createBlankTopic(): void {
        this.askTitle(t().newTopic, t().newTopic, name => this.run(async () => { if (!await this.queue.flush())
            throw new Error('Bitte zuerst speichern.'); const id = await createTopic(this.notebook.id, name, []); this.loaded = await loadNotebook(this.notebook.id); this.display(this.notebook.topics.find(topic => topic.id === id)!.pages[0]!); this.publisher?.refresh(); }));
    }
    private blankPageAction(action: (id: string, label: string, name: string, run: () => void, extra?: Partial<ToolbarAction>) => ToolbarAction): ToolbarAction {
        return action('blank-page', t().blankPage, 'page-plus', () => this.run(async () => { if (!await this.queue.flush())
            throw new Error('Bitte zuerst speichern.'); const id = await insertBlankPage(this.current.id); this.loaded = await loadNotebook(this.notebook.id); this.display(findPage(this.notebook, id)); this.publisher?.refresh(); }), { disabled: !this.ready || this.busy || this.closing || !this.persistent });
    }
    /** Choose a language or follow macOS; a different language saves everything and reloads the interface. */
    private languageDialog(): void {
        const dialog = this.dialog(t().languageTitle), list = document.createElement('div');
        list.className = 'settings-actions';
        const saved = this.library.preferences[LANGUAGE_KEY], current: Locale | null = isLocale(saved) ? saved : null;
        const choices: [Locale | null, string, string][] = [[null, t().languageAuto, t().languageAutoHint],
            ...(Object.entries(LANGUAGE_NAMES) as [Locale, string][]).map(([locale, name]): [Locale, string, string] => [locale, name, t().languageChoiceHint])];
        for (const [locale, label, description] of choices) {
            const node = button(label, locale === current ? 'check' : 'empty', () => {
                dialog.close();
                this.preference(LANGUAGE_KEY, locale ?? '');
                if (chooseLocale(locale, startup.languages) !== currentLocale()) void this.reloadForLanguage();
                else this.updateToolbar();
            }, description);
            node.dataset.value = locale ?? 'auto';
            node.setAttribute('aria-pressed', String(locale === current));
            node.append(document.createTextNode(label));
            list.append(node);
        }
        dialog.append(list);
        dialog.showModal();
    }
    /** Like closing the app: finish input, save all edits and preferences, then reload in the new language. */
    private async reloadForLanguage(): Promise<void> {
        if (this.closing) return;
        this.closing = true;
        this.diagnostics.cancel();
        this.input.finish();
        this.status();
        try {
            if (this.structureTask) await this.structureTask;
            if (!await this.queue.flush() || !await this.flushPreferences()) {
                this.closing = false;
                this.status();
                report(t().languageNotSaved);
                return;
            }
            location.reload();
        }
        catch (error) {
            this.closing = false;
            report(error);
            this.status();
        }
    }
    private settingsDialog(actions: ToolbarAction[]): void {
        const dialog = this.dialog(t().settings), list = document.createElement('div');
        list.className = 'settings-actions';
        for (const action of actions) {
            const node = button(action.label, action.icon, () => { dialog.close(); action.run(); }, action.description);
            node.dataset.action = action.id;
            node.disabled = action.disabled ?? false;
            node.append(document.createTextNode(action.label));
            list.append(node);
        }
        dialog.append(list);
        dialog.showModal();
    }
    private async copyViewerLink(): Promise<void> {
        const field = element<HTMLInputElement>('share-link');
        try { await copyLink(field.value); element('share-copy-status').textContent = t().linkCopied; }
        catch { field.select(); element('share-copy-status').textContent = t().linkSelected; }
    }
    /** Large QR code for the projector; rendered on a canvas, no network access. */
    private showQr(): void {
        const url = this.sharingState.viewerUrl;
        if (!url) return;
        this.input.finish();
        element<HTMLDialogElement>('sharing-dialog').close();
        const dialog = element<HTMLDialogElement>('qr-dialog'), canvas = element<HTMLCanvasElement>('qr-code');
        const qr = encodeQr(url, {ecc: 'M', border: 2}), size = Math.floor(Math.min(window.innerWidth, window.innerHeight) * .72);
        const module = Math.max(2, Math.floor(size * (window.devicePixelRatio || 1) / qr.size));
        canvas.width = canvas.height = module * qr.size;
        canvas.style.width = canvas.style.height = `${size}px`;
        const context = canvas.getContext('2d')!;
        context.fillStyle = '#fff'; context.fillRect(0, 0, canvas.width, canvas.height);
        context.fillStyle = '#000';
        qr.data.forEach((row, y) => row.forEach((dark, x) => { if (dark) context.fillRect(x * module, y * module, module, module); }));
        element('qr-url').textContent = url;
        dialog.showModal();
    }
    private togglePanel(id: 'drawer' | 'tools-panel'): void {
        this.input.finish();
        const open = element(id).hidden;
        if (open && id === 'drawer') this.unmarkTopics();
        element(id).hidden = !open;
        this.updateToolbar();
    }
    private renderTools(actions: ToolbarAction[]): void {
        const panel = element('tools-panel');
        panel.replaceChildren();
        const labels: Record<string, string> = {share: t().shareShort, qr: t().qrShort, fullscreen: t().fullscreen, export: t().exportShort,
            zoom: t().zoomShort(this.zoom.modeLabel, this.zoom.locked), settings: t().settingsShort};
        for (const action of actions) {
            const node = button(action.label, action.icon, () => {
                this.input.finish(); panel.hidden = true; action.run(); this.updateToolbar();
            }, action.description);
            node.dataset.action = action.id;
            node.disabled = action.disabled ?? false;
            if (action.pressed !== undefined) node.setAttribute('aria-pressed', String(action.pressed));
            // Every panel button carries visible text: a short label, otherwise its name.
            node.append(document.createTextNode(labels[action.id] ?? action.label));
            panel.append(node);
        }
        panel.append(button(t().closeTools, 'close', () => this.togglePanel('tools-panel')));
        this.positionPanels();
    }
    private positionPanels(): void {
        document.body.style.setProperty('--writing-bar-height', `${element('toolbar').offsetHeight}px`);
        const panel = element('tools-panel');
        document.body.style.setProperty('--tools-panel-height', `${panel.hidden ? 0 : panel.offsetHeight}px`);
        // Only move a floating bar that would cover the compact panel. Closing
        // the panel restores its saved position; the paper never moves.
        this.toolbar.setFloatingTopInset(panel.hidden ? 0 : panel.offsetHeight);
        // The open drawer must not lie under a floating bar: a vertical bar moves
        // beside it, the drawer starts below a horizontal bar that covers its top
        // (a bar placed lower down stays where the lecturer put it).
        const drawer = element('drawer'), {floating, vertical} = this.toolbar.preferences, open = floating && !drawer.hidden;
        this.toolbar.setFloatingLeftInset(open && vertical ? drawer.offsetWidth : 0);
        const bar = element('toolbar').getBoundingClientRect();
        document.body.style.setProperty('--drawer-bar-inset', `${open && !vertical && bar.left < drawer.offsetWidth && bar.top < window.innerHeight / 3 ? bar.bottom + 6 : 0}px`);
    }
    private chooseMarker(color: string, width: number): void {
        this.input.finish(); this.clearSelection(); this.pen.markerColor = color; this.pen.markerWidth = width; this.tool = 'highlighter';
        this.preference('pen-presets', JSON.stringify(this.pen)); this.status();
    }
    private choosePen(color: string, width: number): void {
        this.input.finish(); this.clearSelection(); this.pen.color = color; this.pen.width = width; this.tool = 'pen';
        this.preference('pen-presets', JSON.stringify(this.pen)); this.status();
    }
    private savePenPresets(value: PenPreferences): void {
        this.input.finish();
        const next = penPreferences(value), nextIds = writingActionIds(next);
        const pinned = updatedWritingPins(this.toolbar.preferences.pinned, this.writingIds, nextIds);
        this.pen = next;
        this.writingIds.splice(0, this.writingIds.length, ...nextIds);
        this.toolbar.configure({...this.toolbar.preferences, pinned});
        this.preference('pen-presets', JSON.stringify(this.pen));
        this.preference('toolbar-writing', JSON.stringify(this.toolbar.preferences));
        this.tool = 'pen'; this.status();
    }
    private drawer(): void {
        const drawer = element('drawer');
        for (const id of this.markedTopics) if (!this.notebook.topics.some(topic => topic.id === id)) this.markedTopics.delete(id);
        const marking = this.markedTopics.size > 0;
        drawer.replaceChildren();
        const header = document.createElement('header');
        header.textContent = t().notebooks;
        header.append(button(t().closeDrawer, 'close', () => this.togglePanel('drawer'), t().closeDrawerHint));
        drawer.append(header);
        const select = document.createElement('select');
        select.setAttribute('aria-label', t().chooseNotebook);
        select.title = t().chooseNotebookHint;
        for (const book of this.library.notebooks) {
            const option = document.createElement('option');
            option.value = book.id;
            option.textContent = book.title;
            option.selected = book.id === this.notebook.id;
            select.append(option);
        }
        select.disabled = this.busy;
        select.addEventListener('change', () => this.run(() => this.selectNotebook(select.value)));
        select.addEventListener('contextmenu', event => this.notebookMenu(event, this.notebook.id));
        header.addEventListener('contextmenu', event => this.notebookMenu(event, this.notebook.id));
        drawer.append(select);
        // Labelled like the topic creation at the bottom of the drawer.
        const create = button(t().newNotebook, 'notebook-plus', () => this.createNotebookDialog(), t().newNotebookHint);
        create.append(document.createTextNode(t().newNotebook));
        create.disabled = !this.persistent || this.busy;
        const manage = button(t().manageAction, 'list-edit', () => this.manage(), t().manageHint);
        manage.append(document.createTextNode(t().manage));
        manage.disabled = !this.persistent || this.busy;
        const operations=document.createElement('div');operations.className='drawer-operations';operations.append(create,manage);
        drawer.append(operations);
        const label = document.createElement('div');
        label.className = 'drawer-title';
        label.textContent = t().topics;
        drawer.append(label);
        // Topics can be dragged into a new order, into folders and out of them; a drag never also opens the topic.
        // A selected topic takes the whole selection along.
        interface Target {folder: string | null; before: string | null; node: HTMLElement; mark: 'drop-before' | 'drop-after' | 'drop-into'}
        let drag: {id: string; ids: string[]; pointer: number; y: number; moving: boolean; target: Target | null} | null = null, suppressClick = false;
        const nodes: {node: HTMLButtonElement; topic: Topic | null; folder: string | null}[] = [];
        // Shown while dragging: without it, the top level is invisible when all topics are in folders.
        const topLevel = document.createElement('div');
        topLevel.className = 'drop-top-level';
        const markers = (): void => { for (const node of [topLevel, ...nodes.map(item => item.node)]) node.classList.remove('drop-before', 'drop-after', 'drop-into', 'dragging'); };
        /** Upper half of a topic: before it. Lower half: after it, in the same folder. On a folder: into it. Below everything: end of the top level. */
        const dropTarget = (y: number): Target => {
            if (topLevel.isConnected && (y >= topLevel.getBoundingClientRect().top || y >= nodes.at(-1)!.node.getBoundingClientRect().bottom)) return {folder: null, before: null, node: topLevel, mark: 'drop-into'};
            const index = nodes.findIndex(({node}) => y < node.getBoundingClientRect().bottom), hit = nodes[index];
            if (!hit) return {folder: null, before: null, node: nodes.at(-1)!.node, mark: 'drop-after'};
            if (!hit.topic) return {folder: hit.folder, before: null, node: hit.node, mark: 'drop-into'};
            const rect = hit.node.getBoundingClientRect(), next = nodes[index + 1];
            if (y < rect.top + rect.height / 2) return {folder: hit.folder, before: hit.topic.id, node: hit.node, mark: 'drop-before'};
            return {folder: hit.folder, before: next?.topic && next.folder === hit.folder ? next.topic.id : null, node: hit.node, mark: 'drop-after'};
        };
        const topicNode = (topic: Topic): void => {
            const node = document.createElement('button');
            nodes.push({node, topic, folder: topic.folder ?? null});
            node.type = 'button';
            const marked = this.markedTopics.has(topic.id);
            node.className = topic.folder ? 'topic-button in-folder' : 'topic-button';
            node.title = marking ? t().toggleTopic(topic.title) : t().openTopic(topic.title, topic.pages.length);
            if (marking) node.setAttribute('aria-pressed', String(marked));
            node.classList.toggle('marked', marked);
            node.addEventListener('contextmenu', event => this.topicMenu(event, topic.id));
            node.addEventListener('pointerdown', event => { if (event.button === 0 && !this.busy) drag = {id: topic.id, ids: marked ? [...this.markedTopics] : [topic.id], pointer: event.pointerId, y: event.clientY, moving: false, target: null}; });
            node.addEventListener('pointermove', event => {
                if (!drag || drag.id !== topic.id || event.pointerId !== drag.pointer) return;
                if (!drag.moving && Math.abs(event.clientY - drag.y) < 6) return;
                if (!drag.moving) {
                    drag.moving = true; node.setPointerCapture(event.pointerId);
                    if (this.notebook.folders?.length) {
                        topLevel.textContent = t().dropTopLevel(drag.ids.length);
                        creation.before(topLevel);
                        // Stays in view above the buttons, also in a long list.
                        topLevel.style.bottom = `${creation.offsetHeight - 8}px`;
                    }
                }
                drag.target = dropTarget(event.clientY);
                markers();
                for (const item of nodes) if (item.topic && drag.ids.includes(item.topic.id)) item.node.classList.add('dragging');
                drag.target.node.classList.add(drag.target.mark);
            });
            const finish = (): void => {
                const state = drag; drag = null; markers(); topLevel.remove();
                if (!state?.moving) return;
                suppressClick = true;
                if (state.target) this.placeTopics(state.ids, state.target.folder, state.target.before);
            };
            node.addEventListener('pointerup', finish);
            node.addEventListener('pointercancel', () => { drag = null; markers(); topLevel.remove(); });
            node.innerHTML = icon(marking ? marked ? 'checked' : 'unchecked' : topic.pages.some(page => page.background) ? 'pdf' : 'blank') + `<span>${escapeHtml(topic.title)}</span><small>${topic.pages.length}</small>`;
            if (topic.pages.some(page => page.id === this.current.id))
                node.setAttribute('aria-current', 'page');
            node.disabled = this.busy;
            node.addEventListener('click', event => {
                if (suppressClick) { suppressClick = false; return; }
                if (this.persistent && (marking || event.metaKey || event.ctrlKey || event.shiftKey)) { this.markTopic(topic.id, event.shiftKey ? nodes.flatMap(item => item.topic ? [item.topic.id] : []) : null); return; }
                drawer.hidden = true; this.run(() => this.selectPage(resumePage(topic.pages, parseLastPages(this.library.preferences[LAST_PAGES_KEY]).topics[topic.id])!.id)); });
            drawer.append(node);
        };
        const creation = document.createElement('div');
        creation.className = 'drawer-operations drawer-create';
        const collapsed = this.collapsedFolders();
        for (const {folder, topics} of topicGroups(this.notebook)) {
            if (folder) {
                const node = document.createElement('button'), open = !collapsed.has(folder.id);
                nodes.push({node, topic: null, folder: folder.id});
                node.type = 'button';
                node.className = 'folder-button';
                node.title = t().folderButton(folder.title, topics.length);
                node.setAttribute('aria-expanded', String(open));
                node.innerHTML = icon('folder') + `<span>${escapeHtml(folder.title)}</span><small>${topics.length}</small>`;
                node.disabled = this.busy;
                node.addEventListener('click', () => {
                    // Topics out of sight are never moved or deleted along.
                    if (open) for (const topic of topics) this.markedTopics.delete(topic.id);
                    this.setCollapsed(folder.id, open); this.drawer();
                });
                node.addEventListener('contextmenu', event => this.folderMenu(event, folder.id));
                drawer.append(node);
                if (!open) continue;
            }
            topics.forEach(topicNode);
        }
        if (marking) { this.markedTopicsBar(creation); drawer.append(creation); return; }
        // New topics are created where topics are listed.
        const blank = button(t().newTopic, 'blank', () => { drawer.hidden = true; this.createBlankTopic(); }, t().newTopicHint);
        const pdf = button(t().topicFromPdf, 'pdf', () => { drawer.hidden = true; element<HTMLInputElement>('pdf-file').click(); }, t().topicFromPdfHint);
        const folder = button(t().newFolder, 'folder-plus', () => this.createFolderDialog(), t().newFolderHint);
        for (const [node, label, id] of [[blank, t().newTopic, 'blank'], [pdf, t().topicFromPdf, 'import'], [folder, t().newFolder, 'new-folder']] as const) {
            node.append(document.createTextNode(label));
            node.dataset.action = id;
            node.disabled = !this.persistent || this.busy;
        }
        creation.append(blank, pdf, folder);
        drawer.append(creation);
    }
    /** Add a topic to the selection or remove it; with `range` (the visible topics) select everything from the last one to it. */
    private markTopic(id: string, range: string[] | null = null): void {
        const from = range?.indexOf(this.markAnchor ?? '') ?? -1, to = range?.indexOf(id) ?? -1;
        if (range && from >= 0 && to >= 0) for (const item of range.slice(Math.min(from, to), Math.max(from, to) + 1)) this.markedTopics.add(item);
        else if (!this.markedTopics.delete(id)) this.markedTopics.add(id);
        this.markAnchor = id;
        this.drawer();
    }
    private unmarkTopics(): void { this.markedTopics.clear(); this.markAnchor = null; this.drawer(); }
    /** Actions for the selected topics, in place of the creation buttons. */
    private markedTopicsBar(bar: HTMLElement): void {
        const count = document.createElement('div');
        count.className = 'marked-count'; count.setAttribute('role', 'status');
        count.textContent = t().markedTopics(this.markedTopics.size);
        const move = button(t().moveTopicMenu, 'folder-move', () => this.moveTopicMenu(this.topicsMarked(), move), t().moveMarkedHint);
        const remove = button(t().deleteMenu, 'trash', () => this.deleteTopicFlow([...this.markedTopics]), t().deleteMarkedHint);
        const clear = button(t().unmarkTopics, 'close', () => this.unmarkTopics(), t().unmarkTopicsHint);
        move.append(document.createTextNode(t().moveTopicMenu)); remove.append(document.createTextNode(t().deleteMenu)); clear.append(document.createTextNode(t().unmarkTopics));
        remove.classList.add('danger');
        move.disabled = this.busy || !this.notebook.folders?.length;
        remove.disabled = this.busy;
        bar.append(count, move, remove, clear);
    }
    private topicsMarked(): Topic[] { return this.notebook.topics.filter(topic => this.markedTopics.has(topic.id)); }
    // ---- Context menus and deletion ----------------------------------------
    /** A small menu at the pointer; closes on outside click, Escape, scroll or blur. */
    private contextMenu(event: MouseEvent, items: {label: string; icon: string; run: () => void; disabled?: boolean; danger?: boolean}[]): void {
        event.preventDefault();
        if (!this.persistent || this.busy) return;
        this.input.finish();
        document.querySelector('.context-menu')?.remove();
        const menu = document.createElement('div');
        menu.className = 'toolbar-menu context-menu';
        menu.setAttribute('role', 'menu');
        const close = (): void => { menu.remove(); document.removeEventListener('pointerdown', outside, true); window.removeEventListener('keydown', escape, true); window.removeEventListener('blur', close); };
        const outside = (pointer: PointerEvent): void => { if (!menu.contains(pointer.target as Node)) close(); };
        const escape = (key: KeyboardEvent): void => { if (key.key === 'Escape') { key.stopPropagation(); close(); } };
        for (const item of items) {
            const node = button(item.label, item.icon, () => { close(); item.run(); });
            node.append(document.createTextNode(item.label));
            node.setAttribute('role', 'menuitem');
            node.disabled = item.disabled ?? false;
            if (item.danger) node.classList.add('danger');
            menu.append(node);
        }
        document.body.append(menu);
        menu.style.left = `${Math.max(8, Math.min(event.clientX, window.innerWidth - menu.offsetWidth - 8))}px`;
        menu.style.top = `${Math.max(8, Math.min(event.clientY, window.innerHeight - menu.offsetHeight - 8))}px`;
        document.addEventListener('pointerdown', outside, true);
        window.addEventListener('keydown', escape, true);
        window.addEventListener('blur', close);
        menu.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
    }
    private topicMenu(event: MouseEvent, id: string): void {
        const topic = this.notebook.topics.find(item => item.id === id), anchor = event.currentTarget as HTMLElement;
        if (!topic) return;
        if (this.markedTopics.has(id)) {
            this.contextMenu(event, [
                {label: t().moveTopicMenu, icon: 'folder-move', disabled: !this.notebook.folders?.length, run: () => this.moveTopicMenu(this.topicsMarked(), anchor)},
                {label: t().unmarkTopics, icon: 'close', run: () => this.unmarkTopics()},
                {label: t().deleteMenu, icon: 'trash', danger: true, run: () => this.deleteTopicFlow([...this.markedTopics])},
            ]);
            return;
        }
        this.contextMenu(event, [
            {label: t().open, icon: 'pdf', run: () => { element('drawer').hidden = true; this.run(() => this.selectPage(topic.pages[0]!.id)); }},
            {label: t().renameMenu, icon: 'pen', run: () => this.askTitle(t().renameTopic, topic.title, name => this.run(async () => { await this.requireSaved(); await renameItem(this.notebook.id, topic.id, name); await this.reloadMetadata(); }), t().save)},
            {label: t().markTopic, icon: 'checked', run: () => this.markTopic(topic.id)},
            {label: t().moveTopicMenu, icon: 'folder-move', disabled: !this.notebook.folders?.length, run: () => this.moveTopicMenu([topic], anchor)},
            {label: t().deleteMenu, icon: 'trash', danger: true, run: () => this.deleteTopicFlow([topic.id])},
        ]);
    }
    private moveTopicMenu(topics: Topic[], anchor: HTMLElement): void {
        const ids = topics.map(topic => topic.id), single = topics.length === 1 ? topics[0]! : null;
        openActionMenu(anchor, single ? t().moveTopicTitle(single.title) : t().moveTopicsTitle(topics.length), [
            ...(this.notebook.folders ?? []).map(folder => ({label: folder.title, description: single ? t().moveTopicTo(folder.title) : t().moveTopicsTo(folder.title), icon: 'folder',
                checked: topics.every(topic => topic.folder === folder.id), value: folder.id, run: () => this.placeTopics(ids, folder.id)})),
            {label: t().topLevel, description: single ? t().moveToTopLevel : t().moveTopicsToTopLevel, icon: 'list-edit', checked: topics.every(topic => !topic.folder), value: 'top', run: () => this.placeTopics(ids, null)},
        ]);
    }
    // ---- Folders --------------------------------------------------------------
    private placeTopics(ids: string[], folder: string | null, before: string | null = null): void {
        // Topics dropped onto a closed folder must not seem lost.
        if (folder) this.setCollapsed(folder, false);
        const next = moveTopics(this.notebook, ids, folder, before);
        this.unmarkTopics();
        this.arrange(next);
    }
    private arrange(next: TopicArrangement, after?: () => void): void {
        if (JSON.stringify(next) === JSON.stringify({folders: (this.notebook.folders ?? []).map(folder => folder.id), topics: this.notebook.topics.map(topic => ({id: topic.id, folder: topic.folder ?? null}))})) return;
        this.run(async () => { await this.requireSaved(); await arrangeTopics(this.notebook.id, next); await this.reloadMetadata(); after?.(); });
    }
    /** Closed folders are a local view preference, never synchronized. */
    private collapsedFolders(): Set<string> {
        const value = parse(this.library.preferences[COLLAPSED_FOLDERS_KEY]);
        return new Set(Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : []);
    }
    private setCollapsed(id: string, collapsed: boolean): void {
        const folders = this.collapsedFolders();
        if (folders.has(id) === collapsed) return;
        if (collapsed) folders.add(id); else folders.delete(id);
        this.preference(COLLAPSED_FOLDERS_KEY, JSON.stringify([...folders].slice(-500)));
    }
    private createFolderDialog(after?: () => void): void {
        this.askTitle(t().newFolder, t().newFolder, name => this.run(async () => { await this.requireSaved(); await createFolder(this.notebook.id, name); await this.reloadMetadata(); after?.(); }));
    }
    private renameFolderDialog(folder: Folder, after?: () => void): void {
        this.askTitle(t().renameFolder, folder.title, name => this.run(async () => { await this.requireSaved(); await renameItem(this.notebook.id, folder.id, name); await this.reloadMetadata(); after?.(); }), t().save);
    }
    private folderMenu(event: MouseEvent, id: string): void {
        const folders = this.notebook.folders ?? [], index = folders.findIndex(item => item.id === id), folder = folders[index];
        if (!folder) return;
        this.contextMenu(event, [
            {label: t().renameMenu, icon: 'pen', run: () => this.renameFolderDialog(folder)},
            {label: t().moveFolderUp, icon: 'up', disabled: index === 0, run: () => this.arrange(moveFolder(this.notebook, id, -1))},
            {label: t().moveFolderDown, icon: 'down', disabled: index === folders.length - 1, run: () => this.arrange(moveFolder(this.notebook, id, 1))},
            {label: t().deleteMenu, icon: 'trash', danger: true, run: () => this.deleteFolderFlow(id)},
        ]);
    }
    /** Deletes the folder with its topics, after asking. */
    private deleteFolderFlow(id: string, after?: () => void): void {
        const folder = this.notebook.folders?.find(item => item.id === id);
        if (!folder) return;
        const inside = this.notebook.topics.filter(topic => topic.folder === id), pages = inside.flatMap(topic => topic.pages);
        void this.confirmDelete(t().deleteFolderTitle(folder.title),
            t().deleteFolderText(inside.length, pages.length) + (inside.length && this.enabledBooks.has(this.notebook.id) ? t().deleteFolderShared : '') + this.freshTopicNote(inside)).then(answer => {
            if (!answer) return;
            this.run(async () => {
                await this.requireSaved();
                const wasCurrent = pages.some(page => page.id === this.current.id);
                await deleteFolder(this.notebook.id, id);
                this.setCollapsed(id, false);
                this.loaded = await loadNotebook(this.notebook.id);
                this.display(wasCurrent ? notebookPages(this.notebook)[0]! : findPage(this.notebook, this.current.id));
                this.publisher?.refresh();
                after?.();
            });
        });
    }
    private notebookMenu(event: MouseEvent, id: string): void {
        const book = this.library.notebooks.find(item => item.id === id);
        if (!book) return;
        this.contextMenu(event, [
            {label: t().renameMenu, icon: 'pen', run: () => this.askTitle(t().renameNotebook, book.title, name => this.run(async () => { await this.requireSaved(); await renameItem(book.id, book.id, name); await this.reloadMetadata(); }), t().save)},
            {label: t().newNotebookMenu, icon: 'plus', run: () => this.createNotebookDialog()},
            {label: t().manageMenu, icon: 'list-edit', run: () => this.manage()},
            {label: t().deleteMenu, icon: 'trash', danger: true, disabled: this.library.notebooks.length <= 1, run: () => this.deleteNotebookFlow(book.id)},
        ]);
    }
    /** Built-in confirmation (separate dialog, so an open management dialog stays). */
    private confirmDelete(title: string, text: string, option?: {label: string; checked: boolean}, confirmLabel = t().deleteForever): Promise<{option: boolean} | null> {
        this.input.finish();
        return new Promise(resolve => {
            const dialog = document.createElement('dialog'), header = document.createElement('header'), heading = document.createElement('h2'), message = document.createElement('p');
            heading.textContent = title; message.textContent = text;
            let result: {option: boolean} | null = null;
            header.append(heading, button(t().cancel, 'close', () => dialog.close()));
            dialog.append(header, message);
            const checkbox = document.createElement('input');
            if (option) {
                const label = document.createElement('label'); label.className = 'input-rate-option';
                checkbox.type = 'checkbox'; checkbox.checked = option.checked;
                label.append(checkbox, document.createTextNode(option.label)); dialog.append(label);
            }
            const actions = document.createElement('div'); actions.className = 'dialog-actions';
            const cancel = document.createElement('button'); cancel.type = 'button'; cancel.textContent = t().cancel; cancel.addEventListener('click', () => dialog.close());
            const confirm = document.createElement('button'); confirm.type = 'button'; confirm.className = 'primary danger'; confirm.textContent = confirmLabel;
            confirm.addEventListener('click', () => { result = {option: option ? checkbox.checked : false}; dialog.close(); });
            actions.append(cancel, confirm); dialog.append(actions);
            dialog.addEventListener('close', () => { dialog.remove(); resolve(result); }, {once: true});
            document.body.append(dialog); dialog.showModal(); cancel.focus();
        });
    }
    /** The storage layer adds a blank topic when none would be left; the confirmation says so. */
    private freshTopicNote(deleted: Topic[]): string {
        return deleted.length === this.notebook.topics.length ? t().freshTopicNote : '';
    }
    private deleteTopicFlow(ids: string[], after?: () => void): void {
        const topics = this.notebook.topics.filter(item => ids.includes(item.id)), pages = topics.flatMap(topic => topic.pages);
        if (!topics.length) return;
        const shared = this.enabledBooks.has(this.notebook.id), single = topics.length === 1 ? topics[0]! : null;
        const titles = topics.slice(0, 10).map(topic => topic.title).join(', ') + (topics.length > 10 ? ' …' : '');
        void this.confirmDelete(single ? t().deleteTopicTitle(single.title) : t().deleteTopicsTitle(topics.length),
            (single ? t().deleteTopicText(pages.length) : t().deleteTopicsText(titles, pages.length)) + (shared ? single ? t().deleteTopicShared : t().deleteFolderShared : '') + this.freshTopicNote(topics)).then(answer => {
            if (!answer) return;
            this.run(async () => {
                await this.requireSaved();
                const index = this.notebook.topics.indexOf(topics[0]!), wasCurrent = pages.some(page => page.id === this.current.id);
                await deleteTopics(this.notebook.id, topics.map(topic => topic.id));
                this.markedTopics.clear();
                this.library = await loadLibrary(); this.loaded = await loadNotebook(this.notebook.id);
                const target = wasCurrent ? this.notebook.topics[Math.min(index, this.notebook.topics.length - 1)]!.pages[0]! : findPage(this.notebook, this.current.id);
                this.display(target); this.publisher?.refresh();
                after?.();
            });
        });
    }
    private deleteNotebookFlow(id: string, after?: () => void): void {
        const book = this.library.notebooks.find(item => item.id === id);
        if (!book || this.library.notebooks.length <= 1) { report(t().lastNotebook); return; }
        const server = (this.library.syncTargets ?? []).find(target => target.notebookId === id)?.server ?? this.sharingServers.get(id);
        void this.confirmDelete(t().deleteNotebookTitle(book.title),
            t().deleteNotebookText,
            server ? {label: t().withdrawOption(new URL(server).host), checked: true} : undefined).then(answer => {
            if (!answer) return;
            this.run(async () => {
                const wasCurrent = id === this.notebook.id;
                if (wasCurrent) await this.requireSaved();
                if (server && answer.option) {
                    // Withdraw first: afterwards the private secret is gone locally.
                    const key = this.serverKeys.get(publisherServer(server).origin) ?? await this.loadStoredKey(server, true);
                    if (!key) throw new Error(t().withdrawNeedsKey);
                    await withdrawFromServer(server, key, wasCurrent ? this.loaded.secret : (await loadNotebook(id)).secret);
                }
                this.publishers.get(id)?.stop(); this.publishers.delete(id);
                this.enabledBooks.delete(id); this.sharingServers.delete(id); this.sharingStates.delete(id);
                await deleteNotebook(id);
                // Drop it from the list at once; the reload below refreshes everything else.
                this.library.notebooks = this.library.notebooks.filter(item => item.id !== id);
                this.library = await loadLibrary();
                if (wasCurrent) { this.loaded = await loadNotebook(this.library.notebooks[0]!.id); this.attachPublisher(); this.display(notebookPages(this.notebook)[0]!); }
                else this.drawer();
                after?.();
            });
        });
    }
    private dialog(title: string): HTMLDialogElement { this.input.finish(); const dialog = element<HTMLDialogElement>('editor-dialog'); dialog.replaceChildren(); const header = document.createElement('header'), heading = document.createElement('h2'); heading.textContent = title; header.append(heading, button(t().close, 'close', () => dialog.close())); dialog.append(header); return dialog; }
    /** New notebook: title and its default grid, preset with the grid chosen last. */
    private createNotebookDialog(): void {
        let grid = parseGrid(this.library.preferences[LAST_GRID_KEY]);
        const fields = gridFields(t().gridPrivate, grid, null, next => { if (next) grid = next; });
        this.askTitle(t().createNotebook, t().newCourse, name => this.run(async () => {
            await this.requireSaved();
            const id = await createNotebook(name);
            this.library = await loadLibrary();
            // Written after reloading the library, which would drop unsaved in-memory preferences.
            this.preference(LAST_GRID_KEY, JSON.stringify(grid));
            this.preference(gridPreferenceKey(id), serializeNotebookGrid({default: grid, topics: {}, pages: {}}, [], []));
            await this.selectNotebook(id);
        }), t().create, fields);
    }
    private currentTopic(): Topic | undefined { return this.notebook.topics.find(topic => topic.pages.some(page => page.id === this.current.id)); }
    private notebookGrid(): NotebookGrid { return parseNotebookGrid(this.library.preferences[gridPreferenceKey(this.notebook.id)]); }
    private applyGrid(): void {
        const css = gridBackground(effectiveGrid(this.notebookGrid(), this.currentTopic()?.id ?? '', this.current.id));
        this.gridLayer.hidden = !css;
        for (const property of GRID_CSS_PROPERTIES) this.gridLayer.style.setProperty(property, css?.[property] ?? '');
    }
    /** Grid of the notebook, the current topic and the current page; changes apply immediately. */
    private gridDialog(): void {
        const topic = this.currentTopic();
        if (!topic) return;
        const page = this.current, number = topic.pages.indexOf(page) + 1, dialog = this.dialog(t().grid), body = document.createElement('div');
        const hint = document.createElement('p');
        hint.textContent = t().gridHint;
        const save = (change: (grid: NotebookGrid) => void): void => {
            const grid = this.notebookGrid();
            change(grid);
            this.preference(gridPreferenceKey(this.notebook.id), serializeNotebookGrid(grid, this.notebook.topics.map(item => item.id), notebookPages(this.notebook).map(item => item.id)));
            this.applyGrid();
            render();
        };
        const render = (): void => {
            const grid = this.notebookGrid(), topicGrid = grid.topics[topic.id] ?? null;
            body.replaceChildren(
                gridFields(t().gridNotebook, grid.default, null, next => save(value => {
                    if (!next) return;
                    value.default = next;
                    this.preference(LAST_GRID_KEY, JSON.stringify(next));
                })),
                gridFields(t().gridTopic(topic.title), topicGrid, {label: t().gridLikeNotebook, grid: grid.default}, next => save(value => {
                    if (next) value.topics[topic.id] = next; else delete value.topics[topic.id];
                })),
                gridFields(t().gridPage(number), grid.pages[page.id] ?? null, {label: t().gridLikeTopic, grid: topicGrid ?? grid.default}, next => save(value => {
                    if (next) value.pages[page.id] = next; else delete value.pages[page.id];
                })));
        };
        render();
        dialog.append(hint, body);
        dialog.showModal();
    }
    private askTitle(title: string, initial: string, accept: (title: string) => void, confirmation = t().create, extra: HTMLElement | null = null): void {
        const dialog = this.dialog(title), form = document.createElement('form'), label = document.createElement('label');
        label.textContent = t().title;
        const input = document.createElement('input');
        input.value = initial;
        input.title = t().titleHint;
        input.required = true;
        input.maxLength = 200;
        label.append(input);
        form.append(label);
        if (extra) form.append(extra);
        const submit = document.createElement('button');
        submit.type = 'submit';
        submit.className = 'primary';
        submit.textContent = confirmation;
        submit.title = t().acceptTitle(confirmation);
        form.append(submit);
        form.addEventListener('submit', event => { event.preventDefault(); const name = input.value.trim(); if (!name)
            return; dialog.close(); accept(name); });
        dialog.append(form);
        dialog.showModal();
        input.select();
    }
    private penOptions(): void {
        const dialog = this.dialog(t().presetsTitle);
        penPresetsForm(dialog, this.pen, next => this.savePenPresets(next));
        dialog.showModal();
    }
    private zoomMenu(): void {
        const anchor = document.querySelector<HTMLElement>('#tools-panel [data-action=zoom]') ?? element('toolbar');
        openZoomMenu(this.zoom, anchor, {shortcuts: true});
    }
    private pagePicker(pages: NotePage[], index: number): void {
        const dialog = this.dialog(t().pages), label = document.createElement('label');
        label.textContent = t().pageRange(pages.length);
        const jump = document.createElement('input');
        jump.type = 'number';
        jump.min = '1';
        jump.max = String(pages.length);
        jump.value = String(index + 1);
        jump.title = t().pageJumpHint;
        label.append(jump);
        dialog.append(label);
        const go = () => { const number = Number(jump.value); if (Number.isInteger(number) && number >= 1 && number <= pages.length) {
            dialog.close();
            this.run(() => this.selectPage(pages[number - 1]!.id));
        } };
        jump.addEventListener('keydown', event => { if (event.key === 'Enter')
            go(); });
        const previews = new PageThumbnails(dialog, readPdfAsset, false, undefined, async assetId => new Blob([(await readImageAsset(assetId)).slice().buffer]));
        dialog.addEventListener('close', () => previews.dispose(), { once: true });
        const grid = document.createElement('div');
        grid.className = 'thumbnails';
        for (const [i, page] of pages.entries()) {
            const node = document.createElement('button');
            node.type = 'button';
            node.className = 'thumbnail';
            if (i === index)
                node.setAttribute('aria-current', 'page');
            node.setAttribute('aria-label', t().page(i + 1));
            node.title = t().openPage(i + 1);
            const preview = document.createElement('canvas');
            previews.add(preview, page);
            node.append(preview, document.createTextNode(String(i + 1)));
            node.addEventListener('click', () => { dialog.close(); this.run(() => this.selectPage(page.id)); });
            grid.append(node);
        }
        dialog.append(grid);
        dialog.showModal();
    }
    private openSharing(): void {
        this.input.finish();
        element('sharing-notebook').textContent = t().allTopics(this.notebook.title);
        element<HTMLDialogElement>('sharing-dialog').showModal();
        void this.fillPublisherKey();
    }
    /** Remember what the keychain holds, so that sharing saves a lost entry again. */
    private async loadStoredKey(server: string, interactive: boolean): Promise<string|null> {
        const {key, stored} = await loadPublisherKey(server, interactive);
        if (key) this.storedKeys.set(publisherServer(server).origin, stored ? key : null);
        if (!stored) report(t().keychainEntryLost);
        return key;
    }
    private async fillPublisherKey(interactive=false): Promise<void> {
        const server=element<HTMLInputElement>('share-server').value, field=element<HTMLInputElement>('share-key');
        field.value='';
        try {
            const origin=publisherServer(server).origin, known=this.serverKeys.get(origin);
            // A key already known in this session needs no further Keychain access.
            const key=known ?? await this.loadStoredKey(server,interactive);
            if (!known && key) this.serverKeys.set(origin,key);
            // Only an explicit (interactive) lookup proves that nothing is stored.
            if (!known && !key && interactive) this.storedKeys.set(origin,null);
            if (element<HTMLInputElement>('share-server').value===server && !field.value) field.value=key ?? '';
        } catch(error) {report(error);}
    }
    private updateSharing(): void {
        const labels = { off: t().localOnly, connecting: t().connectionConnecting, live: t().shareLive, reconnecting: t().connectionReconnecting, error: t().shareUnavailable };
        element('share-status').textContent = this.sharingState.detail ?? labels[this.sharingState.phase];
        element('share-status').dataset.state = this.sharingState.phase;
        const link = element<HTMLAnchorElement>('viewer-link'), url = this.sharingState.viewerUrl;
        link.hidden = !url;
        element('share-link-row').hidden = !url;
        if (url) {
            link.href = url;
            if (element<HTMLInputElement>('share-link').value !== url) { element<HTMLInputElement>('share-link').value = url; element('share-copy-status').textContent = ''; }
        }
        element<HTMLButtonElement>('share-toggle').textContent = this.sharing ? t().syncStop : t().syncStart;
        element('share-toggle').title = this.sharing ? t().syncStopHint : t().syncStartHint;
        element<HTMLInputElement>('share-server').disabled = this.sharing;
        element<HTMLInputElement>('share-key').disabled = this.sharing;
        element<HTMLInputElement>('share-remember').disabled = this.sharing;
        element<HTMLButtonElement>('share-load-key').disabled = this.sharing;
    }
    /** The modal pen check makes the page inert; without AppKit it must read Pointer Events itself. */
    private observeDialogPointer(dialog: HTMLDialogElement): void {
        for (const type of ['pointerdown', 'pointermove', 'pointerup'] as const)
            dialog.addEventListener(type, event => {
                if (event.pointerType === 'touch') return;
                const samples = type === 'pointermove' && typeof event.getCoalescedEvents === 'function' ? event.getCoalescedEvents().length : 1;
                this.observe(pointerObservation(event, samples || 1, type === 'pointerdown' || (type === 'pointermove' && event.buttons !== 0)));
            });
        dialog.addEventListener('contextmenu', event => event.preventDefault());
        this.probePenRate(dialog);
    }
    /**
     * Pen rate and precision without AppKit, measured while writing on the page,
     * where pointer capture keeps strokes whole. The pen check shows the result.
     */
    private probePenRate(dialog: HTMLDialogElement): void {
        const probe = new PointerProbe();
        for (const row of dialog.querySelectorAll<HTMLElement>('.pointer-probe')) row.hidden = false;
        // The rate comparison switches AppKit coalescing and exists only on macOS.
        element('input-rate-section').hidden = true;
        const paint = (): void => {
            const result = probe.result();
            if (!result) return;
            element('point-rate').textContent = result.pointsPerSecond === null ? t().pointRateShort
                : t().pointRateValue(formatNumber(Math.round(result.pointsPerSecond)), formatNumber(result.points), result.strokes, formatNumber(Math.round(result.seconds * 10) / 10));
            element('coordinates').textContent = result.fractional ? t().coordinatesFractional : t().coordinatesWhole;
        };
        new MutationObserver(paint).observe(dialog, {attributes: true, attributeFilter: ['open']});
        this.canvas.addEventListener('pointerdown', event => {
            if (event.pointerType !== 'pen') return;
            probe.start();
            probe.add([{x: event.clientX, y: event.clientY, time: event.timeStamp}], window.devicePixelRatio || 1);
        });
        this.canvas.addEventListener('pointermove', event => {
            if (event.pointerType !== 'pen' || event.buttons === 0) return;
            const samples = typeof event.getCoalescedEvents === 'function' ? event.getCoalescedEvents() : [];
            probe.add((samples.length ? samples : [event]).map(sample => ({x: sample.clientX, y: sample.clientY, time: sample.timeStamp})), window.devicePixelRatio || 1);
        });
        for (const type of ['pointerup', 'pointercancel'] as const)
            this.canvas.addEventListener(type, event => { if (event.pointerType === 'pen') probe.end(); });
    }
    private observe(observation: InputObservation): void {
        this.metrics.observe(observation);
        this.latestInput = observation;
        if (observation.pointerType === 'pen' && observation.inContact) {
            this.minimum = Math.min(this.minimum, observation.pressure);
            this.maximum = Math.max(this.maximum, observation.pressure);
        }
        if (!element<HTMLDialogElement>('diagnostics-dialog').open || this.diagnosticsFrame !== null)
            return;
        this.diagnosticsFrame = requestAnimationFrame(() => { this.diagnosticsFrame = null; this.paintObservation(); });
    }
    private paintObservation(): void {
        const sample = this.latestInput;
        if (!sample) return;
        element('device').textContent = `${sample.pointerType === 'pen' ? t().devicePen : sample.pointerType === 'mouse' ? t().deviceMouse : sample.pointerType} (${sample.source === 'appkit' ? 'AppKit' : 'Pointer Events'})`;
        element<HTMLMeterElement>('pressure-meter').value = sample.pressure;
        element('pressure').textContent = sample.pressure.toFixed(3);
        element('pressure-range').textContent = Number.isFinite(this.minimum) ? `${this.minimum.toFixed(3)} – ${this.maximum.toFixed(3)}` : '—';
        element('event').textContent = sample.pointerId === undefined ? sample.phase : `${sample.phase} · #${sample.pointerId}${sample.primary === false ? ` (${t().pointerNotPrimary})` : ''}`; element('buttons').textContent = `${sample.button} / ${sample.buttons}`;
        element('samples').textContent = String(sample.sampleCount);
        element('input-note').textContent = sample.pointerType === 'pen' ? t().penNote : sample.source === 'appkit' ? t().mouseNote : t().windowsInkNote;
    }
    private async prepareClose(): Promise<void> {
        if (this.closing)
            return;
        this.closing = true;
        this.diagnostics.cancel();
        this.input.finish();
        this.status();
        try {
            if (this.structureTask)
                await this.structureTask;
            if (!await this.queue.flush() || !await this.flushPreferences()) {
                this.closing = false;
                element('discard-close').hidden = false;
                this.status();
                return;
            }
            await closeApp();
        }
        catch (error) {
            this.closing = false;
            report(error);
            this.status();
        }
    }
}
// Unexpected errors: a short message for the user, details in the console.
function unexpected(detail: unknown): void {
    console.error(detail);
    report(t().unexpected);
}
window.addEventListener('error', event => unexpected(event.error ?? event.message));
window.addEventListener('unhandledrejection', event => unexpected(event.reason));
try {
    new Editor();
}
catch (error) {
    report(error);
}
