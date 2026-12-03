import test from "node:test";
import assert from "node:assert/strict";
import { PenInput, PositionSmoother } from "../dist/index.js";

class TestCanvas extends EventTarget {
  captured = new Set();
  getBoundingClientRect() { return { left: 10, top: 20, width: 600, height: 800 }; }
  setPointerCapture(id) { this.captured.add(id); }
  hasPointerCapture(id) { return this.captured.has(id); }
  releasePointerCapture(id) { this.captured.delete(id); }
}

function setup(observe, temporaryTool) {
  globalThis.window = new EventTarget();
  globalThis.document = new EventTarget();
  const canvas = new TestCanvas();
  const operations = [];
  const input = new PenInput(canvas, { width: 1200, height: 1600 }, {
    enabled: () => true,
    start: point => operations.push(["start", point]),
    points: points => operations.push(["points", points]),
    end: () => operations.push(["end"]),
    observe,
    ...(temporaryTool ? { temporaryTool: tool => { operations.push(["tool", tool]); } } : {}),
  });
  function dispatch(type, properties = {}) {
    const event = Object.assign(new Event(type), {
      pointerId: 1, isPrimary: true, pointerType: "pen", button: 0, buttons: 1,
      clientX: 60, clientY: 120, pressure: 0.7, ...properties,
    });
    canvas.dispatchEvent(event);
  }
  return { canvas, input, operations, dispatch };
}

test("pen samples preserve pressure and document coordinates until pen up", () => {
  const { operations, dispatch, canvas } = setup();
  dispatch("pointerdown");
  dispatch("pointermove", { clientX: 110, clientY: 220, pressure: 0.8 });
  dispatch("pointerup", { clientX: 160, clientY: 320, pressure: 0, buttons: 0 });
  // Positions are averaged over the recent samples; the stroke still starts
  // and ends exactly at the reported pen positions.
  assert.deepEqual(operations, [
    ["start", { x: 100, y: 200, pressure: 0.7 }],
    ["points", [{ x: 150, y: 300, pressure: 0.8 }]],
    ["points", [{ x: 200, y: 400, pressure: 0.8 }, { x: 250, y: 500, pressure: 0.8 }, { x: 300, y: 600, pressure: 0.8 }]],
    ["end"],
  ]);
  assert.equal(canvas.captured.size, 0);
});

test("coalesced pen samples stay ordered", () => {
  const { operations, dispatch } = setup();
  dispatch("pointerdown");
  dispatch("pointermove", {
    getCoalescedEvents: () => [
      { pointerType: "pen", clientX: 70, clientY: 140, pressure: 0.6 },
      { pointerType: "pen", clientX: 80, clientY: 160, pressure: 0.9 },
    ],
  });
  assert.deepEqual(operations[1], ["points", [
    { x: 110, y: 220, pressure: 0.6 },
    { x: 120, y: 240, pressure: 0.9 },
  ]]);
});

test("captured motion with a zero buttons bitmask still belongs to the stroke", () => {
  const { operations, dispatch } = setup();
  dispatch("pointerdown", { buttons: 0 });
  dispatch("pointermove", { clientX: 110, buttons: 0 });
  assert.equal(operations.at(-1)[0], "points");
  dispatch("pointerup", { clientX: 110, buttons: 0 });
  assert.equal(operations.at(-1)[0], "end");
});

for (const type of ["pointercancel", "lostpointercapture"]) {
  test(`${type} ends once and permits a new stroke`, () => {
    const { operations, dispatch } = setup();
    dispatch("pointerdown");
    dispatch(type);
    dispatch("pointerup");
    dispatch("pointerdown");
    assert.deepEqual(operations.map(operation => operation[0]), ["start", "end", "start"]);
  });
}

test("window blur finalizes the active stroke", () => {
  const { operations, dispatch } = setup();
  dispatch("pointerdown");
  window.dispatchEvent(new Event("blur"));
  assert.equal(operations.at(-1)[0], "end");
});

test("touch, concurrent pointers, and right clicks do not draw", () => {
  const { operations, dispatch } = setup();
  dispatch("pointerdown", { pointerType: "touch" });
  dispatch("pointerdown", { button: 2 });
  assert.equal(operations.length, 0);
  dispatch("pointerdown");
  dispatch("pointerdown", { pointerId: 2, isPrimary: false });
  assert.deepEqual(operations.map(operation => operation[0]), ["start"]);
});

test("a pen reported as non-primary after a lost release still draws", () => {
  const { operations, dispatch } = setup();
  dispatch("pointerdown", { pointerId: 7, isPrimary: false });
  assert.deepEqual(operations.map(operation => operation[0]), ["start"]);
});

test("diagnostics expose raw mouse pressure while geometry uses the fallback pressure", () => {
  const observations = [];
  const { operations, dispatch } = setup(observation => observations.push(observation));
  dispatch("pointerdown", { pointerType: "mouse", pressure: 0 });
  assert.equal(observations[0].pressure, 0);
  assert.equal(observations[0].pointerType, "mouse");
  assert.equal(operations[0][1].pressure, 0.5);
  assert.equal(observations[0].coalesced, false);
});

test("hardware eraser and barrel-button events are observed without drawing", () => {
  const observations = [];
  const { operations, dispatch } = setup(observation => observations.push(observation));
  dispatch("pointerdown", { button: 5, buttons: 32 });
  dispatch("pointerdown", { button: 2, buttons: 2 });
  assert.equal(operations.length, 0);
  assert.equal(observations[0].eraser, true);
  assert.equal(observations[1].eraser, false);
  assert.equal(observations[1].buttons, 2);
});

test("an empty coalesced batch falls back to the original event", () => {
  const observations = [];
  const { operations, dispatch } = setup(observation => observations.push(observation));
  dispatch("pointerdown");
  dispatch("pointermove", { clientX: 110, getCoalescedEvents: () => [] });
  assert.equal(operations[1][0], "points");
  assert.equal(operations[1][1][0].x, 150);
  assert.equal(observations[1].coalesced, true);
  assert.equal(observations[1].sampleCount, 1);
});

test("a repeated down of the active pointer ends the stale stroke and starts anew", () => {
  const { operations, dispatch } = setup();
  dispatch("pointerdown");
  // The release went to a context menu and never reached the canvas.
  dispatch("pointerdown", { clientX: 160 });
  assert.deepEqual(operations.map(operation => operation[0]), ["start", "end", "start"]);
});

test("a stroke without pointer capture does not block another pointer", () => {
  const { operations, dispatch, canvas } = setup();
  dispatch("pointerdown");
  canvas.captured.clear();
  dispatch("pointerdown", { pointerId: 2, pointerType: "mouse", pressure: 0.5 });
  assert.deepEqual(operations.map(operation => operation[0]), ["start", "end", "start"]);
});

test("the context menu is suppressed on the writing surface", () => {
  const { canvas } = setup();
  const event = new Event("contextmenu", { cancelable: true });
  canvas.dispatchEvent(event);
  assert.equal(event.defaultPrevented, true);
});

for (const [name, properties] of [
  ["barrel button", { button: 2, buttons: 3 }],
  ["eraser end", { button: 5, buttons: 32 }],
]) {
  test(`pen contact with the ${name} erases temporarily`, () => {
    const { operations, dispatch } = setup(undefined, true);
    dispatch("pointerdown", properties);
    dispatch("pointermove", { ...properties, button: -1, clientX: 110 });
    dispatch("pointerup", { ...properties, buttons: 0 });
    assert.deepEqual(operations.map(operation => operation[0] === "tool" ? operation[1] : operation[0]),
      ["eraser", "start", "points", "points", "end"]);
    dispatch("pointermove", { button: -1, buttons: 0, pressure: 0 });
    assert.deepEqual(operations.at(-1), ["tool", null]);
  });
}

test("pressing the barrel button mid-stroke switches tools in a new stroke", () => {
  const { operations, dispatch } = setup(undefined, true);
  dispatch("pointerdown");
  dispatch("pointermove", { button: -1, buttons: 3, clientX: 110 });
  dispatch("pointermove", { button: -1, buttons: 3, clientX: 160 });
  assert.deepEqual(operations.map(operation => operation[0] === "tool" ? operation[1] : operation[0]),
    ["start", "end", "eraser", "start", "points"]);
});

test("without a temporary tool the barrel button neither draws nor erases", () => {
  const { operations, dispatch } = setup();
  dispatch("pointerdown", { button: 2, buttons: 2 });
  assert.deepEqual(operations, []);
});

test("a hovering pen with the barrel button never starts a stroke", () => {
  const { operations, dispatch } = setup(undefined, true);
  dispatch("pointerdown", { button: 2, buttons: 2, pressure: 0 });
  assert.deepEqual(operations, []);
});

test("a mouse right click is not an eraser", () => {
  const { operations, dispatch } = setup(undefined, true);
  dispatch("pointerdown", { pointerType: "mouse", button: 2, buttons: 2, pressure: 0.5 });
  dispatch("pointermove", { pointerType: "mouse", button: -1, buttons: 2 });
  assert.deepEqual(operations, []);
});

test("mouse positions are not smoothed", () => {
  const { operations, dispatch } = setup();
  dispatch("pointerdown", { pointerType: "mouse" });
  dispatch("pointermove", { pointerType: "mouse", clientX: 110, clientY: 220 });
  assert.deepEqual(operations[1], ["points", [{ x: 200, y: 400, pressure: 0.5 }]]);
});

test("smoothing cancels whole-pixel wobble on a straight diagonal", () => {
  // A 45° line at 0.6 px per sample, rounded to whole pixels like Chromium on Windows.
  const smoother = new PositionSmoother();
  const rounded = Array.from({ length: 40 }, (_, index) => Math.round(index * 0.6));
  const output = rounded.map(value => smoother.push(value, value));
  const steps = rounded.slice(1).map((value, index) => value - rounded[index]);
  const smoothSteps = output.slice(1).map((point, index) => point.x - output[index].x);
  // Raw steps alternate between 0 and 1 px; smoothed steps stay near 0.6 px.
  assert.deepEqual(new Set(steps), new Set([0, 1]));
  for (const step of smoothSteps.slice(4)) assert.ok(step >= 0.25 && step <= 0.75, `step ${step}`);
});

test("smoothing starts unchanged and flushes onto the last sample", () => {
  const smoother = new PositionSmoother(4);
  assert.deepEqual(smoother.push(0, 0), { x: 0, y: 0 });
  smoother.push(4, 0);
  smoother.push(8, 0);
  assert.deepEqual(smoother.push(12, 0), { x: 6, y: 0 });
  assert.deepEqual(smoother.flush(), [{ x: 8, y: 0 }, { x: 10, y: 0 }, { x: 12, y: 0 }]);
  // After a flush the next stroke starts fresh.
  assert.deepEqual(smoother.push(100, 100), { x: 100, y: 100 });
});
