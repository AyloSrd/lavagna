import * as assert from 'assert';
import { suite, test } from 'vitest';
import { midpoint, roundedPath, routedPath, routeHolds } from '../../webview/editors/flow/edgePath';
import { clipToOutline } from '../../webview/editors/flow/outline';
import type { EdgeRoute } from '../../webview/editors/flow/layout';

const box = { x: 0, y: 0, w: 100, h: 40 };
const below = { x: 0, y: 200, w: 100, h: 40 };
// An edge from the lower box back up to the upper one, routed round the right.
const route: EdgeRoute = {
  points: [{ x: 100, y: 220 }, { x: 160, y: 120 }, { x: 100, y: 20 }],
  source: { id: 'b', x: 0, y: 200 },
  target: { id: 'a', x: 0, y: 0 },
};

suite('edge path', () => {
  test('clips the line from the centre to the nearer side', () => {
    assert.deepStrictEqual(clipToOutline(box, { x: 50, y: -100 }), { x: 50, y: 0 });
    assert.deepStrictEqual(clipToOutline(box, { x: 250, y: 20 }), { x: 100, y: 20 });
    assert.deepStrictEqual(clipToOutline(box, { x: 50, y: 20 }), { x: 50, y: 20 });
  });

  test('ends on a diamond or an ellipse where it is drawn, not on its box', () => {
    const sq = { x: 0, y: 0, w: 100, h: 100 };
    const diamond = [[50, 0], [100, 50], [50, 100], [0, 50]] as const;
    // Towards the top-right corner: the diamond's side runs through (75, 25).
    assert.deepStrictEqual(clipToOutline(sq, { x: 200, y: -100 }, diamond), { x: 75, y: 25 });
    const e = clipToOutline(sq, { x: 200, y: -100 }, 'ellipse');
    assert.ok(Math.abs(Math.hypot(e.x - 50, e.y - 50) - 50) < 1e-9, JSON.stringify(e));
    // A route ending on a diamond reaches its drawn side.
    const r = routedPath(route, 'b', 'a', below, box, diamond, 'box');
    const start = r!.d.match(/^M(\S+) (\S+)/)!.slice(1).map(Number);
    assert.ok(Math.abs(Math.abs(start[0]! - 50) / 50 + Math.abs(start[1]! - 220) / 20 - 1) < 1e-9, r!.d);
  });

  test('rounds corners, and leaves a straight line alone', () => {
    assert.strictEqual(roundedPath([{ x: 0, y: 0 }, { x: 0, y: 100 }]), 'M0 0 L0 100');
    assert.strictEqual(roundedPath([{ x: 0, y: 0 }, { x: 0, y: 100 }, { x: 100, y: 100 }]), 'M0 0 L0 90 Q0 100 10 100 L100 100');
    assert.strictEqual(roundedPath([]), '');
  });

  test('finds the point halfway along', () => {
    assert.deepStrictEqual(midpoint([{ x: 0, y: 0 }, { x: 0, y: 100 }, { x: 100, y: 100 }]), { x: 0, y: 100 });
    assert.deepStrictEqual(midpoint([{ x: 0, y: 0 }, { x: 10, y: 0 }]), { x: 5, y: 0 });
  });

  test('draws along a route that still holds, border to border', () => {
    const r = routedPath(route, 'b', 'a', below, box);
    assert.ok(r);
    // Each end is clipped on the line from the node's centre to the waypoint beside it.
    assert.ok(r.d.startsWith('M72 200 '), r.d); // the source's top border
    assert.deepStrictEqual(r.tip, { x: 72, y: 40 }); // the target's bottom border
    assert.ok(r.heading.x < 0 && r.heading.y < 0); // pointing up and left, into the target
    // Without a label position from Tidy, the label sits halfway along the drawn path.
    assert.deepStrictEqual(r.label, midpoint([clipToOutline(below, { x: 160, y: 120 }), { x: 160, y: 120 }, r.tip]));
  });

  test('uses the label position Tidy left room for', () => {
    const r = routedPath({ ...route, label: { x: 170, y: 120 } }, 'b', 'a', below, box);
    assert.deepStrictEqual(r?.label, { x: 170, y: 120 });
  });

  test('falls back once an end moves or the edge is reversed', () => {
    assert.ok(routeHolds(route, 'b', 'a', { ...below, x: 1 }, box), 'a 1px move keeps it');
    assert.strictEqual(routedPath(route, 'b', 'a', { ...below, x: 2 }, box), null);
    assert.strictEqual(routedPath(route, 'b', 'a', below, { ...box, y: -30 }), null);
    assert.strictEqual(routedPath(route, 'a', 'b', box, below), null);
    assert.strictEqual(routedPath(undefined, 'b', 'a', below, box), null);
  });
});
