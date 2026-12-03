import test from 'node:test';
import assert from 'node:assert/strict';
import {PointerProbe} from '../.test-build/pointer-probe.js';

const samples = (count, step, at = index => ({x: 100 + index, y: 200}), start = 1000) =>
  Array.from({length: count}, (_, index) => ({...at(index), time: start + index * step}));

function stroke(probe, list, ratio = 1) {
  probe.start();
  probe.add(list, ratio);
  probe.end();
}

test('measures points per second over one contact', () => {
  const probe = new PointerProbe();
  stroke(probe, samples(101, 5));
  assert.deepEqual(probe.result(), {pointsPerSecond: 200, seconds: 0.5, points: 101, strokes: 1, fractional: false});
});

test('short strokes add up to one rate', () => {
  const probe = new PointerProbe();
  for (let index = 0; index < 4; index++) stroke(probe, samples(21, 5, undefined, index * 10_000));
  // Pauses between strokes do not count: 80 intervals in 0.4 s of contact.
  assert.equal(probe.result().pointsPerSecond, 200);
  assert.equal(probe.result().strokes, 4);
});

test('reports no rate before a quarter second of contact', () => {
  const probe = new PointerProbe();
  assert.equal(probe.result(), null);
  stroke(probe, samples(1, 5));
  assert.equal(probe.result(), null);
  stroke(probe, samples(10, 5));
  assert.equal(probe.result().pointsPerSecond, null);
});

test('detects sub-pixel positions in device pixels', () => {
  const probe = new PointerProbe();
  // Whole device pixels at a 1.5 scale are fractional CSS pixels, not sub-pixel input.
  stroke(probe, samples(3, 5, index => ({x: (151 + index) / 1.5, y: 200 / 1.5})), 1.5);
  assert.equal(probe.result().fractional, false);
  stroke(probe, samples(3, 5, index => ({x: 100.25 + index, y: 200})));
  assert.equal(probe.result().fractional, true);
});

test('starting a stroke completes an unfinished one', () => {
  const probe = new PointerProbe();
  probe.start();
  probe.add(samples(51, 5), 1);
  probe.start();
  assert.equal(probe.result().strokes, 1);
});
