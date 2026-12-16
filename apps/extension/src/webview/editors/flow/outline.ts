import type { MermaidShape } from '../../format/mermaid';
import type { Rect } from './routing';

// Each shape's outline in the 0 0 100 100 box it is drawn in (shapes.tsx
// stretches that box over the node), so an edge can end on the line drawn
// rather than on the node's bounding box.

type Pt = { x: number; y: number };
export type Outline = 'box' | 'ellipse' | readonly (readonly [number, number])[];

/** Points of a polygon outline, in the 0..100 box. */
export const POLYGONS = {
  odd: [[0, 0], [90, 0], [100, 50], [90, 100], [0, 100]],
  diamond: [[50, 0], [100, 50], [50, 100], [0, 50]],
  hexagon: [[20, 0], [80, 0], [100, 50], [80, 100], [20, 100], [0, 50]],
  lean_right: [[18, 0], [100, 0], [82, 100], [0, 100]],
  lean_left: [[0, 0], [82, 0], [100, 100], [18, 100]],
  trapezoid: [[18, 0], [82, 0], [100, 100], [0, 100]],
  inv_trapezoid: [[0, 0], [100, 0], [82, 100], [18, 100]],
} as const satisfies Partial<Record<MermaidShape, readonly (readonly [number, number])[]>>;

/** `points` attribute for an SVG polygon. */
export const polygonPoints = (p: readonly (readonly [number, number])[]) => p.map(([x, y]) => `${x},${y}`).join(' ');

// The cylinder's caps are half-ellipses 12 high; eight steps each is close enough to end an edge on.
const cap = (y: number, dir: 1 | -1) =>
  Array.from({ length: 9 }, (_, i) => {
    const t = (Math.PI * i) / 8;
    return [50 - 50 * Math.cos(t) * dir, y - 12 * Math.sin(t) * dir] as const;
  });
const CYLINDER = [...cap(12, 1), ...cap(88, -1)];

export function outlineOf(shape: MermaidShape | undefined): Outline {
  switch (shape) {
    case 'circle':
    case 'doublecircle':
    case 'stadium': // a rect with rx 50 in the 100 box: an ellipse once stretched
      return 'ellipse';
    case 'cylinder':
      return CYLINDER;
    case undefined:
      return 'box';
    default:
      return shape in POLYGONS ? POLYGONS[shape as keyof typeof POLYGONS] : 'box';
  }
}

/** Where the ray from the rect's centre towards `p` crosses the outline drawn in it. */
export function clipToOutline(r: Rect, p: Pt, outline: Outline = 'box'): Pt {
  const cx = r.x + r.w / 2;
  const cy = r.y + r.h / 2;
  const dx = p.x - cx;
  const dy = p.y - cy;
  if (dx === 0 && dy === 0) {
    return { x: cx, y: cy };
  }
  // Scale the direction until it reaches the box's nearer pair of sides.
  let s = Math.min(dx === 0 ? Infinity : r.w / 2 / Math.abs(dx), dy === 0 ? Infinity : r.h / 2 / Math.abs(dy));
  if (outline === 'ellipse') {
    s = 1 / Math.hypot((2 * dx) / r.w, (2 * dy) / r.h);
  } else if (outline !== 'box') {
    // The nearest crossing of the ray c + s·d with a side; the outline lies
    // inside the box, so none is further than the box's.
    const at = ([x, y]: readonly [number, number]) => ({ x: r.x + (x / 100) * r.w, y: r.y + (y / 100) * r.h });
    for (let i = 0; i < outline.length; i++) {
      const a = at(outline[i]!);
      const b = at(outline[(i + 1) % outline.length]!);
      const ex = b.x - a.x;
      const ey = b.y - a.y;
      const den = dx * ey - dy * ex;
      if (den === 0) {
        continue;
      }
      const t = ((a.x - cx) * ey - (a.y - cy) * ex) / den; // along the ray
      const u = ((a.x - cx) * dy - (a.y - cy) * dx) / den; // along the side
      if (t > 0 && u >= 0 && u <= 1 && t < s) {
        s = t;
      }
    }
  }
  return { x: cx + dx * s, y: cy + dy * s };
}
