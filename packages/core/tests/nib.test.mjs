import test from 'node:test';
import assert from 'node:assert/strict';
import { drawStroke, hitStroke, nibQuad, nibQuads, nibThickness } from '../dist/index.js';

const point = (x, y, pressure = 1) => ({x, y, pressure});
/** Extent of the quad perpendicular to the stroke direction: the visible line width. */
const visibleWidth = (a, b, width = 10) => {
  const length = Math.hypot(b.x - a.x, b.y - a.y), nx = -(b.y - a.y) / length, ny = (b.x - a.x) / length;
  const distances = nibQuad(a, b, width, 45).map(corner => corner.x * nx + corner.y * ny);
  return Math.max(...distances) - Math.min(...distances);
};
const area = quad => quad.reduce((sum, corner, index) => { const next = quad[(index + 1) % 4]; return sum + corner.x * next.y - next.x * corner.y; }, 0) / 2;

test('a 45 degree nib is broad down to the right, hairline up to the right and between otherwise', () => {
  const start = point(100, 100);
  assert.ok(Math.abs(visibleWidth(start, point(150, 150)) - 10) < 1e-9);
  assert.ok(visibleWidth(start, point(150, 50)) < 1e-9);
  for (const end of [point(150, 100), point(100, 150)]) assert.ok(Math.abs(visibleWidth(start, end) - 10 * Math.SQRT1_2) < 1e-9);
  assert.ok(nibThickness(10) > 0 && nibThickness(.5) >= .6, 'hairlines stay visible');
});

test('pressure scales the nib', () => {
  const light = visibleWidth(point(0, 0, 0), point(50, 50, 0)), full = visibleWidth(point(0, 0), point(50, 50));
  assert.ok(Math.abs(light - 3.5) < 1e-9 && full > light);
});

test('quads of every direction share one orientation, so overlaps never cancel out', () => {
  for (let angle = 0; angle < 360; angle += 15) {
    const end = point(100 + 40 * Math.cos(angle * Math.PI / 180), 100 + 40 * Math.sin(angle * Math.PI / 180));
    assert.ok(area(nibQuad(point(100, 100), end, 10, 45)) >= -1e-9, `direction ${angle}`);
  }
});

test('a dot shows the edge of the nib and the eraser hits it', () => {
  const dot = {id: 'dot', color: '#000000', width: 10, complete: true, nibAngle: 45, points: [point(100, 100)]};
  const quads = nibQuads(dot);
  assert.equal(quads.length, 1);
  assert.ok(Math.abs(Math.max(...quads[0].map(corner => corner.x)) - 100 - 5 * Math.SQRT1_2) < 1e-9);
  assert.equal(hitStroke(dot, point(104, 100), point(104, 100), 1), true);
});

test('live segments draw the same quads as a full redraw', () => {
  const record = () => { const calls = []; return {calls, context: new Proxy({}, {get: (target, key) => key in target ? target[key] : (...args) => calls.push([key, ...args]), set: (target, key, value) => { target[key] = value; return true; }})}; };
  const stroke = {id: 'live', color: '#000000', width: 8, complete: false, nibAngle: 45, points: [point(10, 10), point(30, 20), point(40, 60), point(20, 80)]};
  const full = record(), live = record();
  drawStroke(full.context, stroke);
  drawStroke(live.context, {...stroke, points: stroke.points.slice(0, 1)});
  for (let count = 2; count <= 4; count++) drawStroke(live.context, {...stroke, points: stroke.points.slice(0, count)}, count - 1);
  assert.deepEqual(live.calls, full.calls);
});
