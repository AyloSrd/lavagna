import React, { useContext } from 'react';
import {
  EdgeLabelRenderer,
  EdgeToolbar,
  getSmoothStepPath,
  Position,
  useInternalNode,
  type Edge,
  type EdgeProps,
  type InternalNode,
} from '@xyflow/react';
import { EDGE_STYLES, EdgeArrow, EdgeStroke, type FlowDirection, type MermaidShape } from '../../format/mermaid';
import { IconButton, Segmented, Separator } from '../../ui/controls';
import { FlowActionsContext } from './actions';
import { routedPath } from './edgePath';
import { InlineInput } from './InlineInput';
import type { EdgeRoute } from './layout';
import { DEFAULT_SIZE, edgeOp, type Side } from './model';
import { outlineOf, type Outline } from './outline';
import { route, type Rect } from './routing';

// A flowchart link, drawn between the sides of the two nodes that face each
// other (see routing.ts) instead of fixed handles, with its label as a pill.
// An edge Tidy routed round the other nodes (pointing back, or spanning
// ranks) follows that route until one of its ends is moved. When selected it
// shows a bar with the six mermaid line styles.

export type FlowEdgeData = {
  stroke: EdgeStroke;
  arrow: EdgeArrow;
  /** View state from the last Tidy; never written to the fence. */
  route?: EdgeRoute;
};
export type FlowRFEdge = Edge<FlowEdgeData, 'flow'>;

const POSITION: Record<Side, Position> = {
  top: Position.Top, right: Position.Right, bottom: Position.Bottom, left: Position.Left,
};
/** Unit vector pointing into a node through each side. */
const INWARD: Record<Side, [number, number]> = { top: [0, 1], bottom: [0, -1], left: [1, 0], right: [-1, 0] };

function rectOf(n: InternalNode): Rect {
  return {
    x: n.internals.positionAbsolute.x,
    y: n.internals.positionAbsolute.y,
    w: n.measured.width ?? DEFAULT_SIZE.w,
    h: n.measured.height ?? DEFAULT_SIZE.h,
  };
}

/** The shape a node is drawn as (FlowEditor puts it in the node's data). */
function shapeOf(n: InternalNode): MermaidShape | undefined {
  return (n.data as { shape?: MermaidShape } | undefined)?.shape;
}

/** Small line icon for one of the six styles. */
export function EdgeStyleIcon({ stroke, arrow }: FlowEdgeData) {
  const width = stroke === 'thick' ? 3 : 1.6;
  return (
    <svg className="lv-svg" width={26} height={14} viewBox="0 0 26 14" aria-hidden="true">
      <path d={arrow === 'point' ? 'M2 7h17' : 'M2 7h22'} strokeWidth={width} strokeDasharray={stroke === 'dotted' ? '3 3' : undefined} />
      {arrow === 'point' && <path d="M18 3l6 4-6 4z" fill="currentColor" strokeWidth={1} />}
    </svg>
  );
}

const STYLE_OPTIONS = EDGE_STYLES.map((s) => ({
  value: s.op,
  label: s.label.replace(/^[^a-z]+/, ''),
  content: <EdgeStyleIcon stroke={s.stroke} arrow={s.arrow} />,
}));

/** Arrowhead: tip on the node's border, base 9px back along the way in. */
function arrowHead(tip: { x: number; y: number }, ux: number, uy: number): string {
  const bx = tip.x - ux * 9;
  const by = tip.y - uy * 9;
  return `M${tip.x} ${tip.y} L${bx - uy * 5} ${by + ux * 5} L${bx + uy * 5} ${by - ux * 5} Z`;
}

/** The edge's path, label position and arrowhead: along its route if it still holds, else node to node. */
function shape(
  source: string,
  target: string,
  src: Rect,
  tgt: Rect,
  outlines: [Outline, Outline],
  direction: FlowDirection,
  kept: EdgeRoute | undefined,
) {
  const routed = routedPath(kept, source, target, src, tgt, ...outlines);
  if (routed) {
    return { path: routed.d, lx: routed.label.x, ly: routed.label.y, head: arrowHead(routed.tip, routed.heading.x, routed.heading.y) };
  }
  const { from, to } = route(src, tgt, direction);
  const [path, lx, ly] = getSmoothStepPath({
    sourceX: from.x,
    sourceY: from.y,
    sourcePosition: POSITION[from.side],
    targetX: to.x,
    targetY: to.y,
    targetPosition: POSITION[to.side],
    borderRadius: 10,
    offset: 24,
  });
  const [ix, iy] = INWARD[to.side];
  return { path, lx, ly, head: arrowHead(to, ix, iy) };
}

export function FlowEdgeView({ id, source, target, data, label, selected }: EdgeProps<FlowRFEdge>) {
  const a = useContext(FlowActionsContext);
  const src = useInternalNode(source);
  const tgt = useInternalNode(target);
  if (!src || !tgt) {
    return null;
  }
  const outlines: [Outline, Outline] = [outlineOf(shapeOf(src)), outlineOf(shapeOf(tgt))];
  const { path, lx, ly, head } = shape(source, target, rectOf(src), rectOf(tgt), outlines, a.direction, data?.route);
  const stroke = data?.stroke ?? 'normal';
  const arrow = data?.arrow ?? 'point';
  const text = label ? String(label) : '';
  const editing = a.editingEdgeId === id;
  const cls = `lv-flow-edge lv-flow-edge--${stroke}${selected ? ' is-selected' : ''}`;

  return (
    <>
      <path className="react-flow__edge-interaction" d={path} fill="none" strokeOpacity={0} strokeWidth={16} />
      <path className={cls} d={path} fill="none" />
      {arrow === 'point' && <path className={`${cls} lv-flow-head`} d={head} />}
      {(text || editing) && (
        <EdgeLabelRenderer>
          <div
            className={`lv-flow-pill nodrag nopan${selected ? ' is-selected' : ''}`}
            style={{ transform: `translate(-50%, -50%) translate(${lx}px, ${ly}px)` }}
            onDoubleClick={(e) => { e.stopPropagation(); a.startEdgeEdit(id); }}
          >
            {editing ? (
              <InlineInput
                initial={text}
                placeholder="label"
                onCommit={(t) => a.commitEdgeLabel(id, t)}
                onCancel={a.cancelEdgeEdit}
              />
            ) : text}
          </div>
        </EdgeLabelRenderer>
      )}
      <EdgeToolbar edgeId={id} x={lx} y={ly - 16} alignY="bottom" isVisible={selected && !editing}>
        <div className="lv-float lv-flow-bar nodrag nopan">
          <Segmented label="Line style" options={STYLE_OPTIONS} value={edgeOp(stroke, arrow)} onChange={(op) => a.setEdgeOp(id, op)} />
          <Separator />
          <IconButton icon="rename" label={text ? 'Edit label' : 'Add label'} onPress={() => a.startEdgeEdit(id)} />
          <IconButton icon="swap" label="Reverse direction" onPress={() => a.reverseEdge(id)} />
          <IconButton icon="trash" label="Delete link" shortcut="⌫" danger onPress={() => a.removeEdge(id)} />
        </div>
      </EdgeToolbar>
    </>
  );
}
