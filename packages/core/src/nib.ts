import { pressureWidth } from './coordinates.js';
import type { Point, Stroke } from './protocol.js';

/** Angle of the calligraphy pen's edge, counted from the horizontal and rising to the right. */
export const NIB_ANGLE = 45;

interface Corner { x: number; y: number }

/** Edge thickness of a broad nib; keeps strokes along the edge visible as hairlines. */
export function nibThickness(width: number): number {
  return Math.max(.6, width * .12);
}

/**
 * Area a broad nib sweeps between two points: the edge at `a` joined to the edge
 * at `b`, in document coordinates (y grows downwards). Both edges are parallel,
 * so the quad is convex. Corners always run in the same direction, so the quads
 * of one stroke can share a nonzero-winding path without cancelling each other.
 * Renderers fill it and outline it with `nibThickness` and round joins.
 */
export function nibQuad(a: Point, b: Point, width: number, angle: number): [Corner, Corner, Corner, Corner] {
  const radians = angle * Math.PI / 180, dx = Math.cos(radians) / 2, dy = -Math.sin(radians) / 2;
  const edge = (point: Point, side: 1 | -1): Corner => {
    const length = pressureWidth(width, point.pressure) * side;
    return { x: point.x + dx * length, y: point.y + dy * length };
  };
  const forward = (b.x - a.x) * dy - (b.y - a.y) * dx >= 0;
  const [from, to] = forward ? [a, b] : [b, a];
  return [edge(from, -1), edge(to, -1), edge(to, 1), edge(from, 1)];
}

/** All quads of a stroke; a single point yields the nib's edge itself. */
export function nibQuads(stroke: Stroke): [Corner, Corner, Corner, Corner][] {
  const angle = stroke.nibAngle ?? NIB_ANGLE, points = stroke.points;
  if (points.length === 1) return [nibQuad(points[0]!, points[0]!, stroke.width, angle)];
  return points.slice(1).map((point, index) => nibQuad(points[index]!, point, stroke.width, angle));
}
