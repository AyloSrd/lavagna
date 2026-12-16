import * as assert from 'assert';
import { suite, test } from 'vitest';
import { FlowData, FlowEdge } from '../../webview/format/mermaid';
import { tidy } from '../../webview/editors/flow/layout';

const size = { w: 100, h: 40 };
const sizeOf = () => size;

function graph(edges: [string, string][], direction: FlowData['direction'] = 'TD'): FlowData {
  const ids = [...new Set(edges.flat())];
  return {
    direction,
    nodes: ids.map((id) => ({ id, shape: 'square', label: id, x: 0, y: 0 })),
    edges: edges.map(([source, target], i): FlowEdge => ({ id: `e${i}`, source, target, stroke: 'normal', arrow: 'point' })),
  };
}
const at = (f: FlowData, id: string) => f.nodes.find((n) => n.id === id)!;
const overlap = (f: FlowData, a: string, b: string) =>
  Math.abs(at(f, a).x - at(f, b).x) < size.w && Math.abs(at(f, a).y - at(f, b).y) < size.h;

suite('flow layout', () => {
  test('a chain runs down in order', () => {
    const f = tidy(graph([['a', 'b'], ['b', 'c'], ['a', 'c']]), sizeOf);
    assert.ok(at(f, 'a').y < at(f, 'b').y && at(f, 'b').y < at(f, 'c').y);
  });

  test('a back edge does not push its target down', () => {
    const f = tidy(graph([['start', 'read'], ['read', 'ok'], ['ok', 'ask'], ['ask', 'read']]), sizeOf);
    const ys = ['start', 'read', 'ok', 'ask'].map((id) => at(f, id).y);
    assert.deepStrictEqual([...ys].sort((p, q) => p - q), ys);
  });

  test('top-down stacks ranks downwards and keeps siblings apart', () => {
    const f = tidy(graph([['a', 'b'], ['a', 'c']]), sizeOf);
    assert.ok(at(f, 'b').y > at(f, 'a').y);
    assert.strictEqual(at(f, 'b').y, at(f, 'c').y);
    assert.ok(Math.abs(at(f, 'b').x - at(f, 'c').x) >= size.w);
    // The single parent sits centred over its two children.
    assert.ok(Math.abs(at(f, 'a').x + size.w / 2 - (at(f, 'b').x + at(f, 'c').x + size.w) / 2) <= 1);
  });

  test('every direction lays ranks along its own axis', () => {
    const chain = graph([['a', 'b']]);
    const d = (dir: FlowData['direction']) => {
      const f = tidy(chain, sizeOf, dir);
      return { dx: at(f, 'b').x - at(f, 'a').x, dy: at(f, 'b').y - at(f, 'a').y, dir: f.direction };
    };
    assert.ok(d('TD').dy > 0 && d('TD').dx === 0);
    assert.ok(d('BT').dy < 0 && d('BT').dx === 0);
    assert.ok(d('LR').dx > 0 && d('LR').dy === 0);
    assert.ok(d('RL').dx < 0 && d('RL').dy === 0);
    assert.strictEqual(d('LR').dir, 'LR');
  });

  test('a second source sits just above the node it feeds, not in the top row', () => {
    // A long chain with loops, and two side inputs (x, y) joining it late.
    const f = tidy(graph([
      ['a', 'b'], ['b', 'c'], ['c', 'd'], ['d', 'b'], ['d', 'e'],
      ['e', 'f'], ['x', 'f'], ['f', 'g'], ['y', 'g'], ['g', 'h'], ['h', 'g'],
    ]), sizeOf);
    assert.strictEqual(at(f, 'x').y, at(f, 'e').y);
    assert.strictEqual(at(f, 'y').y, at(f, 'f').y);
    assert.ok(at(f, 'x').y > at(f, 'a').y);
  });

  test('picks the edge order that avoids a crossing dagre would draw', () => {
    // dagre alone, edges in this order, puts b left of a and crosses a->c with b->e.
    for (const dir of ['TD', 'LR'] as const) {
      const f = tidy(graph([['a', 'c'], ['b', 'd'], ['a', 'e'], ['b', 'e']], dir), sizeOf);
      const across = (id: string) => (dir === 'TD' ? at(f, id).x : at(f, id).y);
      const swapped = (p: string, q: string, r: string, s: string) => (across(p) - across(r)) * (across(q) - across(s)) < 0;
      assert.ok(!swapped('a', 'c', 'b', 'd') && !swapped('a', 'c', 'b', 'e') && !swapped('a', 'e', 'b', 'd'), dir);
    }
  });

  test('nodes never overlap', () => {
    const f = tidy(graph([['a', 'b'], ['a', 'c'], ['a', 'd'], ['b', 'e'], ['c', 'e'], ['d', 'e'], ['e', 'a']]), sizeOf);
    const ids = f.nodes.map((n) => n.id);
    for (const p of ids) {
      for (const q of ids) {
        assert.ok(p === q || !overlap(f, p, q), `${p} overlaps ${q}`);
      }
    }
  });

  test('a labelled edge leaves more room between its ranks', () => {
    const plain = tidy(graph([['a', 'b']]), sizeOf);
    const labelled = graph([['a', 'b']]);
    labelled.edges[0].label = 'a fairly long label';
    const f = tidy(labelled, sizeOf);
    assert.ok(at(f, 'b').y - at(f, 'a').y > at(plain, 'b').y - at(plain, 'a').y);
  });

  test('handles empty graphs, self-loops, lone nodes and dangling edges', () => {
    assert.deepStrictEqual(tidy({ direction: 'TD', nodes: [], edges: [] }, sizeOf).nodes, []);
    const f = tidy(graph([['a', 'a']]), sizeOf);
    assert.ok(Number.isFinite(at(f, 'a').x) && Number.isFinite(at(f, 'a').y));
    const g = graph([['a', 'b']]);
    g.edges.push({ id: 'x', source: 'a', target: 'gone', stroke: 'normal', arrow: 'point' });
    assert.strictEqual(tidy(g, sizeOf).nodes.length, 2);
  });

  test('keeps labels, shapes and edges untouched', () => {
    const g = graph([['a', 'b']]);
    const f = tidy(g, sizeOf);
    assert.deepStrictEqual(f.edges, g.edges);
    assert.deepStrictEqual(f.nodes.map((n) => [n.id, n.label, n.shape]), g.nodes.map((n) => [n.id, n.label, n.shape]));
  });
});
