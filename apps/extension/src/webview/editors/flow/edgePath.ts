import type { EdgeRoute, Point } from './layout';
import { clipToOutline, type Outline } from './outline';
import type { Rect } from './routing';

// Drawing an edge along the route Tidy kept for it (layout.ts), while that
// route still fits: both ends where Tidy put them, same direction. Otherwise
// the caller draws the plain node-to-node path (routing.ts). The two end
// points are clipped to the outlines drawn now (outline.ts), so a node that
// changes size or shape keeps a route that touches it.

/** How far (px) an end may sit from where it was laid out and keep its route. */
const STILL = 1;
/** Corner radius where the route turns. */
const RADIUS = 10;

export interface RoutedPath {
  /** SVG path data. */
  d: string;
  /** Where the label pill goes. */
  label: Point;
  /** Where the path leaves the source, on its border. */
  start: Point;
  /** The tip of the arrow, on the target's border. */
  tip: Point;
  /** Unit vector of the last segment, pointing into the target. */
  heading: Point;
  /** Unit vector of the first segment, pointing away from the source. */
  leaving: Point;
}

/** Whether `route` still fits an edge from `source` to `target`, at these top-left corners. */
export function routeHolds(route: EdgeRoute, source: string, target: string, src: Rect, tgt: Rect): boolean {
  return (
    route.source.id === source &&
    route.target.id === target &&
    Math.abs(route.source.x - src.x) <= STILL &&
    Math.abs(route.source.y - src.y) <= STILL &&
    Math.abs(route.target.x - tgt.x) <= STILL &&
    Math.abs(route.target.y - tgt.y) <= STILL
  );
}

/** A polyline with rounded corners, as SVG path data. */
export function roundedPath(points: Point[], radius = RADIUS): string {
  const [first, ...rest] = points;
  if (!first) {
    return '';
  }
  let d = `M${first.x} ${first.y}`;
  for (let i = 0; i < rest.length; i++) {
    const at = rest[i]!;
    const next = rest[i + 1];
    const prev = points[i]!;
    if (!next) {
      d += ` L${at.x} ${at.y}`;
      break;
    }
    // Cut the corner: stop short of it, curve round it, carry on.
    const inLen = Math.hypot(at.x - prev.x, at.y - prev.y);
    const outLen = Math.hypot(next.x - at.x, next.y - at.y);
    const r = Math.min(radius, inLen / 2, outLen / 2);
    if (r < 0.5) {
      d += ` L${at.x} ${at.y}`;
      continue;
    }
    const a = { x: at.x - ((at.x - prev.x) / inLen) * r, y: at.y - ((at.y - prev.y) / inLen) * r };
    const b = { x: at.x + ((next.x - at.x) / outLen) * r, y: at.y + ((next.y - at.y) / outLen) * r };
    d += ` L${a.x} ${a.y} Q${at.x} ${at.y} ${b.x} ${b.y}`;
  }
  return d;
}

/** The point halfway along a polyline. */
export function midpoint(points: Point[]): Point {
  const lengths = points.slice(1).map((p, i) => Math.hypot(p.x - points[i]!.x, p.y - points[i]!.y));
  let left = lengths.reduce((a, b) => a + b, 0) / 2;
  for (let i = 0; i < lengths.length; i++) {
    const len = lengths[i]!;
    if (left <= len && len > 0) {
      const a = points[i]!, b = points[i + 1]!;
      return { x: a.x + ((b.x - a.x) * left) / len, y: a.y + ((b.y - a.y) * left) / len };
    }
    left -= len;
  }
  return points[points.length - 1] ?? { x: 0, y: 0 };
}

/**
 * The path along `route` between the nodes' current rects, or null when the
 * route no longer fits (an end moved, or the edge was reversed): then the
 * caller falls back to the plain router.
 */
export function routedPath(
  route: EdgeRoute | undefined,
  source: string,
  target: string,
  src: Rect,
  tgt: Rect,
  srcOutline: Outline = 'box',
  tgtOutline: Outline = 'box',
): RoutedPath | null {
  if (!route || route.points.length < 3 || !routeHolds(route, source, target, src, tgt)) {
    return null;
  }
  const inner = route.points.slice(1, -1);
  const start = clipToOutline(src, inner[0]!, srcOutline);
  const tip = clipToOutline(tgt, inner[inner.length - 1]!, tgtOutline);
  const points = [start, ...inner, tip];
  const last = points[points.length - 2]!;
  const len = Math.hypot(tip.x - last.x, tip.y - last.y) || 1;
  const next = points[1]!;
  const out = Math.hypot(next.x - start.x, next.y - start.y) || 1;
  return {
    d: roundedPath(points),
    label: route.label ?? midpoint(points),
    start,
    tip,
    heading: { x: (tip.x - last.x) / len, y: (tip.y - last.y) / len },
    leaving: { x: (next.x - start.x) / out, y: (next.y - start.y) / out },
  };
}

/**
 * `box` grown to take in every route that still holds (and its label), so
 * fitting the view keeps a route that swings past the outermost node on
 * screen. `rectOf` gives a node's rect now, or undefined if it is gone.
 */
export function withRoutes(
  box: { x: number; y: number; width: number; height: number },
  edges: readonly { source: string; target: string; route?: EdgeRoute }[],
  rectOf: (id: string) => Rect | undefined,
): { x: number; y: number; width: number; height: number } {
  let [x0, y0, x1, y1] = [box.x, box.y, box.x + box.width, box.y + box.height];
  for (const e of edges) {
    const s = rectOf(e.source);
    const t = rectOf(e.target);
    if (!e.route || !s || !t || !routeHolds(e.route, e.source, e.target, s, t)) {
      continue;
    }
    for (const p of e.route.label ? [...e.route.points, e.route.label] : e.route.points) {
      [x0, y0, x1, y1] = [Math.min(x0, p.x), Math.min(y0, p.y), Math.max(x1, p.x), Math.max(y1, p.y)];
    }
  }
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}
