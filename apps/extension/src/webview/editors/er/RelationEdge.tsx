import React, { useContext, useLayoutEffect, useRef, useState } from 'react';
import {
  EdgeLabelRenderer,
  EdgeToolbar,
  getSmoothStepPath,
  Position,
  useInternalNode,
  useStore,
  type Edge,
  type EdgeProps,
  type InternalNode,
} from '@xyflow/react';
import { CARDINALITIES, CARDINALITY_LABELS, Cardinality, ErRelationship } from '../../format/er';
import { IconButton, Segmented, Separator } from '../../ui/controls';
import { InlineInput } from '../flow/InlineInput';
import type { Side } from '../flow/model';
import { route, type Rect } from '../flow/routing';
import { ErActionsContext } from './EntityNode';

// A relationship: drawn between the facing sides of its two entities, with a
// crow's-foot mark at each end and its label as a pill. When selected, a bar
// picks each end's cardinality and solid (identifying) vs dashed.

export type ErRFEdge = Edge<{ rel: ErRelationship }, 'rel'>;

const POSITION: Record<Side, Position> = {
  top: Position.Top, right: Position.Right, bottom: Position.Bottom, left: Position.Left,
};
/** Unit vector pointing out of a node through each side. */
const OUTWARD: Record<Side, [number, number]> = { top: [0, -1], bottom: [0, 1], left: [-1, 0], right: [1, 0] };

function rectOf(n: InternalNode): Rect {
  const p = n.internals.positionAbsolute;
  return { x: p.x, y: p.y, w: n.measured.width ?? 180, h: n.measured.height ?? 100 };
}

/** Crow's-foot mark at (x, y) on a node border, line leaving along (ox, oy). */
function CrowFoot({ x, y, ox, oy, card, className }: {
  x: number; y: number; ox: number; oy: number; card: Cardinality; className: string;
}) {
  const at = (t: number, s: number) => `${x + ox * t - oy * s} ${y + oy * t + ox * s}`;
  const many = card === 'zeroOrMore' || card === 'oneOrMore';
  const zero = card === 'zeroOrOne' || card === 'zeroOrMore';
  const bar = (t: number) => `M${at(t, -5)} L${at(t, 5)}`;
  let d = many ? `M${at(0, -6)} L${at(10, 0)} L${at(0, 6)} M${at(0, 0)} L${at(10, 0)}` : bar(5);
  if (!zero) {
    d += ` ${bar(many ? 13 : 10)}`;
  }
  const c = (many ? 17 : 14);
  return (
    <g className={className}>
      <path d={d} />
      {zero && <circle cx={x + ox * c} cy={y + oy * c} r={3.5} />}
    </g>
  );
}

const cardOptions = CARDINALITIES.map((card) => ({
  value: card,
  label: CARDINALITY_LABELS[card],
  content: (
    <svg className="lv-svg" width={26} height={14} viewBox="0 0 26 14" aria-hidden="true">
      <path d="M2 7h22" />
      <CrowFoot x={24} y={7} ox={-1} oy={0} card={card} className="lv-er-mark-icon" />
    </svg>
  ),
}));

const LINE_OPTIONS = [true, false].map((identifying) => ({
  value: identifying ? 'solid' : 'dashed',
  label: identifying ? 'Identifying (solid)' : 'Non-identifying (dashed)',
  content: (
    <svg className="lv-svg" width={26} height={14} viewBox="0 0 26 14" aria-hidden="true">
      <path d="M2 7h22" strokeDasharray={identifying ? undefined : '3 3'} />
    </svg>
  ),
}));

export function RelationEdge({ id, source, target, data, selected }: EdgeProps<ErRFEdge>) {
  const a = useContext(ErActionsContext);
  const src = useInternalNode(source);
  const tgt = useInternalNode(target);
  if (!src || !tgt || !data) {
    return null;
  }
  const { rel } = data;
  const { from, to } = route(rectOf(src), rectOf(tgt), 'LR');
  const [path, lx, ly] = getSmoothStepPath({
    sourceX: from.x, sourceY: from.y, sourcePosition: POSITION[from.side],
    targetX: to.x, targetY: to.y, targetPosition: POSITION[to.side],
    borderRadius: 10, offset: 28,
  });
  const editing = a.editingEdge === id;
  const sel = selected ? ' is-selected' : '';
  const mark = `lv-er-mark${sel}`;

  return (
    <>
      <path className="react-flow__edge-interaction" d={path} fill="none" strokeOpacity={0} strokeWidth={16} />
      <path className={`lv-flow-edge${rel.identifying ? '' : ' lv-flow-edge--dotted'}${sel}`} d={path} fill="none" />
      <CrowFoot x={from.x} y={from.y} ox={OUTWARD[from.side][0]} oy={OUTWARD[from.side][1]} card={rel.left} className={mark} />
      <CrowFoot x={to.x} y={to.y} ox={OUTWARD[to.side][0]} oy={OUTWARD[to.side][1]} card={rel.right} className={mark} />
      {(rel.label || editing) && (
        <EdgeLabelRenderer>
          <div
            className={`lv-flow-pill nodrag nopan${sel}`}
            style={{ transform: `translate(-50%, -50%) translate(${lx}px, ${ly}px)` }}
            onDoubleClick={(e) => { e.stopPropagation(); a.startEdgeEdit(id); }}
          >
            {editing
              ? <InlineInput initial={rel.label} placeholder="label" onCommit={(t) => a.commitEdgeLabel(id, t)} onCancel={a.cancelEdit} />
              : rel.label}
          </div>
        </EdgeLabelRenderer>
      )}
      <EdgeToolbar edgeId={id} x={lx} y={ly - 16} alignY="bottom" isVisible={selected && !editing}>
        <ClampedBar>
          <span className="lv-er-end">{rel.from}</span>
          <Segmented label={`${rel.from} end`} options={cardOptions} value={rel.left} onChange={(left) => a.patchRel(id, { left })} />
          <Separator />
          <Segmented
            label="Line"
            options={LINE_OPTIONS}
            value={rel.identifying ? 'solid' : 'dashed'}
            onChange={(v) => a.patchRel(id, { identifying: v === 'solid' })}
          />
          <Separator />
          <span className="lv-er-end">{rel.to}</span>
          <Segmented label={`${rel.to} end`} options={cardOptions} value={rel.right} onChange={(right) => a.patchRel(id, { right })} />
          <Separator />
          <IconButton icon="rename" label={rel.label ? 'Edit label' : 'Add label'} onPress={() => a.startEdgeEdit(id)} />
          <IconButton icon="trash" label="Delete relationship" shortcut="⌫" danger onPress={() => a.removeRel(id)} />
        </ClampedBar>
      </EdgeToolbar>
    </>
  );
}

const BAR_MARGIN = 8;

/**
 * The relationship bar, kept inside the panel: it wraps when the panel is
 * narrower than the bar, and slides sideways when its edge sits near a side.
 * Re-measured whenever the viewport moves.
 */
function ClampedBar({ children }: { children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [shift, setShift] = useState(0);
  useStore((s) => s.transform);
  useLayoutEffect(() => {
    const r = ref.current?.getBoundingClientRect();
    if (!r) {
      return;
    }
    const left = r.left - shift;
    const right = r.right - shift;
    const max = window.innerWidth - BAR_MARGIN;
    const next = left < BAR_MARGIN ? BAR_MARGIN - left : right > max ? Math.max(BAR_MARGIN - left, max - right) : 0;
    if (Math.abs(next - shift) > 0.5) {
      setShift(next);
    }
  });
  return (
    <div ref={ref} className="lv-float lv-flow-bar lv-er-rel-bar nodrag nopan" style={{ translate: `${shift}px 0` }}>
      {children}
    </div>
  );
}
