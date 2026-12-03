import test from 'node:test';
import assert from 'node:assert/strict';
import {PointerProbe} from '../.test-build/pointer-probe.js';

const samples = (count, step, at = index => ({x: 100 + index, y: 200}), start = 1000) =>
  Array.from({length: count}, (_, index) => ({...at(index), time: start + index * step}));

test('measures points per second over one contact', () => {
  const probe = new PointerProbe();
  probe.start();
  probe.add(samples(101, 5), 1);
  assert.deepEqual(probe.result(), {pointsPerSecond: 200, seconds: 0.5, points: 101, fractional: false});
});

test('reports no rate for very short contacts', () => {
  const probe = new PointerProbe();
  probe.start();
  probe.add(samples(10, 5), 1);
  assert.equal(probe.result().pointsPerSecond, null);
  assert.equal(new PointerProbe().result(), null);
});

test('detects sub-pixel positions in device pixels', () => {
  const probe = new PointerProbe();
  probe.start();
  probe.add(samples(3, 5, index => ({x: 100.25 + index, y: 200})), 1);
  assert.equal(probe.result().fractional, true);
  // Whole device pixels at a 1.5 scale are fractional CSS pixels, not sub-pixel input.
  probe.start();
  probe.add(samples(3, 5, index => ({x: (151 + index) / 1.5, y: 200 / 1.5})), 1.5);
  assert.equal(probe.result().fractional, false);
});

test('a new contact resets the measurement', () => {
  const probe = new PointerProbe();
  probe.start();
  probe.add(samples(3, 5, () => ({x: 0.5, y: 0})), 1);
  probe.start();
  probe.add(samples(3, 5), 1);
  assert.equal(probe.result().points, 3);
  assert.equal(probe.result().fractional, false);
});
