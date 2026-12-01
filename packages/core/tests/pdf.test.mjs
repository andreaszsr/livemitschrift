import test from "node:test";
import assert from "node:assert/strict";
import { fitPdfToPage, pageContentHeight, PAGE_SIZE, validPdfBackground } from "../dist/index.js";

test("landscape slide fits the top of the document with unchanged annotation coordinates", () => {
  const fit = fitPdfToPage(PAGE_SIZE, { width: 960, height: 540 });
  assert.deepEqual(fit, { x: 0, y: 0, width: 1200, height: 675, scale: 1.25 });
  assert.equal(fit.x + 480 * fit.scale, 600);
  assert.equal(fit.y + 270 * fit.scale, 337.5);
});

test("tall PDF fits within the page, is centered horizontally, and rejects invalid sizes", () => {
  const fit = fitPdfToPage(PAGE_SIZE, { width: 960, height: 2000 });
  assert.equal(fit.height, 1600);
  assert.equal(fit.width, 768);
  assert.equal(fit.x, 216);
  for (const width of [0, -1, Infinity, NaN]) assert.throws(() => fitPdfToPage(PAGE_SIZE, { width, height: 540 }));
});

test("PDF references are validated independently of vector ink and remain optional for blank pages", () => {
  const background = { assetId: "a".repeat(64), name: "slide.pdf", pageNumber: 1, width: 960, height: 540 };
  assert.equal(validPdfBackground(background), true);
  assert.equal(validPdfBackground({ ...background, name: "😀".repeat(200) }), true);
  for (const change of [{ assetId: "../private" }, { pageNumber: 2 }, { width: NaN }, { height: 0 }, { name: "" }]) {
    assert.equal(validPdfBackground({ ...background, ...change }), false);
  }
});

test('height-limited portrait backgrounds retain their original geometry on growing notebook pages', async () => {
  const { notebookPdfPlacement } = await import('../dist/index.js');
  const pdf = {assetId: 'a'.repeat(64), name: 'portrait.pdf', pageNumber: 1, width: 400, height: 800, fitHeight: 1600};
  assert.equal(validPdfBackground(pdf), true);
  assert.deepEqual(notebookPdfPlacement(pdf), {x: 200, y: 0, width: 800, height: 1600, scale: 2});
  const {fitHeight, ...fresh} = pdf;
  assert.equal(notebookPdfPlacement(fresh).width, 1200);
});

test("the used page height covers slide, ink, images and text boxes, with a margin below annotations", () => {
  const background = { assetId: "a".repeat(64), name: "s.pdf", pageNumber: 1, width: 960, height: 540 };
  const stroke = (y, width = 4) => ({ id: "s", order: 0, color: "#000000", width, complete: true, points: [{ x: 10, y: 10, pressure: 1 }, { x: 20, y, pressure: 1 }] });
  const page = { height: 6400, background: null, strokes: [] };
  assert.equal(pageContentHeight(page), null, "an empty page has no used height");
  assert.equal(pageContentHeight({ ...page, background }), 675, "a slide alone fits exactly");
  assert.equal(pageContentHeight({ ...page, background, strokes: [stroke(300)] }), 675, "ink on the slide does not add a margin");
  assert.equal(pageContentHeight({ ...page, background, strokes: [stroke(1000)] }), 1000 + 2 + 24);
  assert.equal(pageContentHeight({ ...page, images: [{ id: "i", assetId: "b".repeat(64), x: 0, y: 2000, width: 100, height: 50, order: 1 }] }), 2074);
  const box = { id: "t", x: 0, y: 3000, width: 400, text: "Hallo", size: "medium", color: "#000000", code: false, order: 2 };
  assert.ok(Math.abs(pageContentHeight({ ...page, texts: [box] }) - (3000 + 28 * 1.35 + 24)) < 1);
  assert.equal(pageContentHeight({ ...page, height: 1100, strokes: [stroke(1090)] }), 1100, "never taller than the page");
});
