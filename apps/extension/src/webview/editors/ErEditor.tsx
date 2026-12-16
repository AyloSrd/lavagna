import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Background,
  BackgroundVariant,
  ConnectionMode,
  ReactFlow,
  ReactFlowProvider,
  applyEdgeChanges,
  applyNodeChanges,
  getViewportForBounds,
  useNodesInitialized,
  useReactFlow,
  useViewport,
  type Connection,
  type EdgeChange,
  type FinalConnectionState,
  type NodeChange,
} from '@xyflow/react';
import type { EditorProps } from '../BlockEditorApp';
import type { FlowData } from '../format/mermaid';
import {
  clean,
  EMPTY_ER,
  ErData,
  ErEntity,
  ErRelationship,
  parseEr,
  removeEntities,
  renameEntity,
  toEr,
  toIdent,
  uniqueEntityName,
} from '../format/er';
import { CodePane } from '../ui/CodePane';
import { Hint, IconButton, isTyping, Separator, ZoomControls } from '../ui/controls';
import { Icon } from '../ui/icons';
import { UndoStack } from '../ui/undoStack';
import { ErActions, ErActionsContext, EntityNode, ErRFNode } from './er/EntityNode';
import { ER_DIRECTION, ErRFEdge, RelationEdge } from './er/RelationEdge';
import { withRoutes } from './flow/edgePath';
import { FLOW_CSS } from './flow/flowCss';
import { tidyWithRoutes, type EdgeRoute } from './flow/layout';
import { freeSpotNear } from './flow/model';
import { ReadOnlyFallback } from './ReadOnlyFallback';

// The fence stores mermaid `erDiagram` text; ErData is the editing model.
// Same contract as the flowchart editor: nothing is written back until the
// user edits, an external change re-parses (or falls back to read-only), and
// positions are view state only — mermaid stores none, so the diagram is laid
// out with the flowchart's Tidy when it opens.

const NODE_TYPES = { entity: EntityNode };
const EDGE_TYPES = { rel: RelationEdge };
const FIT = { padding: 0.2, minZoom: 0.2, maxZoom: 1 };
const NEW_SIZE = { w: 200, h: 110 };

type XY = { x: number; y: number };
const relId = (i: number) => `r${i}`;
const newRel = (from: string, to: string): ErRelationship =>
  ({ from, to, left: 'exactlyOne', right: 'zeroOrMore', identifying: true, label: 'has' });
const relIndex = (id: string) => Number(id.slice(1));

/** The ER graph as a flowchart, to reuse the flowchart's layout helpers. */
function asFlow(er: ErData, at: (name: string) => XY | undefined): FlowData {
  return {
    direction: ER_DIRECTION,
    nodes: er.entities.map((e) => ({ id: e.name, shape: 'square', label: e.name, ...(at(e.name) ?? { x: 0, y: 0 }) })),
    // The label is kept so the layout leaves room for it between ranks.
    edges: er.relationships.map((r, i) => ({ id: relId(i), source: r.from, target: r.to, label: r.label, stroke: 'normal', arrow: 'point' })),
  };
}

function toNodes(er: ErData, prev: ErRFNode[], placed: Map<string, XY>): ErRFNode[] {
  const old = new Map(prev.map((n) => [n.id, n]));
  return er.entities.map((e) => {
    const o = old.get(e.name);
    return {
      id: e.name,
      type: 'entity',
      dragHandle: '.lv-er-head',
      position: o?.position ?? placed.get(e.name) ?? { x: 0, y: 0 },
      data: { attributes: e.attributes },
      selected: o?.selected ?? false,
      measured: o?.measured,
    };
  });
}

/**
 * React Flow edges for the relationships. `routes` comes from a fresh Tidy and
 * replaces every route; without it each edge keeps the route it had
 * (RelationEdge drops it on its own once an end has moved).
 */
function toEdges(er: ErData, prev: ErRFEdge[], routes?: Map<string, EdgeRoute>): ErRFEdge[] {
  const old = new Map(prev.map((e) => [e.id, e]));
  return er.relationships.map((rel, i) => {
    const id = relId(i);
    const route = routes ? routes.get(id) : old.get(id)?.data?.route;
    return {
      id,
      type: 'rel',
      source: rel.from,
      target: rel.to,
      data: route ? { rel, route } : { rel },
      selected: old.get(id)?.selected ?? false,
    };
  });
}

export function ErEditor(props: EditorProps) {
  return (
    <ReactFlowProvider>
      <ErWorkspace {...props} />
    </ReactFlowProvider>
  );
}

function ErWorkspace({ value, onChange, onGestureEnd }: EditorProps) {
  const rf = useReactFlow<ErRFNode, ErRFEdge>();
  const { zoom } = useViewport();
  const nodesInitialized = useNodesInitialized();

  const lastWritten = useRef(value);
  const initial = useRef<ErData | null | undefined>(undefined);
  if (initial.current === undefined) {
    initial.current = parseEr(value);
  }
  const [fallback, setFallback] = useState(initial.current === null);
  const [er, setEr] = useState<ErData>(initial.current ?? EMPTY_ER);
  const erRef = useRef(er);
  erRef.current = er;
  /** Where entities added in the editor (or renamed) should appear. */
  const placed = useRef(new Map<string, XY>());
  const needsLayout = useRef(true);
  const [nodes, setNodes] = useState<ErRFNode[]>(() => toNodes(er, [], placed.current));
  const [edges, setEdges] = useState<ErRFEdge[]>(() => toEdges(er, []));
  const [editingName, setEditingName] = useState<string | null>(null);
  const [editingEdge, setEditingEdge] = useState<string | null>(null);
  const [showCode, setShowCode] = useState(() => window.innerWidth > 900);
  const undo = useRef(new UndoStack<ErData>());
  const [, setHistoryTick] = useState(0);

  useEffect(() => {
    setNodes((prev) => toNodes(er, prev, placed.current));
    setEdges((prev) => toEdges(er, prev));
  }, [er]);

  /** Show `next` and write it to the fence. Null (nothing to undo/redo) does nothing. */
  const show = useCallback((next: ErData | null) => {
    if (!next) {
      return;
    }
    // Remember where every entity is, so one deleted and brought back by undo returns there.
    rf.getNodes().forEach((n) => placed.current.set(n.id, n.position));
    erRef.current = next;
    setEr(next);
    const text = toEr(next);
    if (text !== lastWritten.current) {
      lastWritten.current = text;
      onChange(text);
      onGestureEnd();
    }
    setHistoryTick((t) => t + 1);
  }, [rf, onChange, onGestureEnd]);

  /** A user edit: recorded for undo, then written. No-op edits record nothing. */
  const commit = useCallback((next: ErData) => {
    if (toEr(next) === toEr(erRef.current)) {
      return;
    }
    undo.current.record(erRef.current);
    show(next);
  }, [show]);

  const doUndo = useCallback(() => show(undo.current.undo(erRef.current)), [show]);
  const doRedo = useCallback(() => show(undo.current.redo(erRef.current)), [show]);

  // Re-parse only on external change (file edit, text undo), never our own echo.
  useEffect(() => {
    if (value === lastWritten.current) {
      return;
    }
    lastWritten.current = value;
    const parsed = parseEr(value);
    setFallback(parsed === null);
    if (!parsed) {
      return;
    }
    undo.current.clear();
    setEditingName(null);
    setEditingEdge(null);
    const known = new Set(erRef.current.entities.map((e) => e.name));
    needsLayout.current = parsed.entities.some((e) => !known.has(e.name));
    erRef.current = parsed;
    setEr(parsed);
  }, [value]);

  /** Fit the diagram on screen: its entities, and the routes Tidy drew round them. */
  const fitSoon = useCallback(() => {
    requestAnimationFrame(() => {
      const stage = document.querySelector('.lv-er .react-flow')?.getBoundingClientRect();
      const all = rf.getNodes();
      if (!stage || !all.length) {
        void rf.fitView({ ...FIT, duration: 200 });
        return;
      }
      const rectOf = (id: string) => {
        const n = rf.getInternalNode(id);
        return n && { x: n.internals.positionAbsolute.x, y: n.internals.positionAbsolute.y, w: n.measured.width ?? NEW_SIZE.w, h: n.measured.height ?? NEW_SIZE.h };
      };
      const edges = rf.getEdges().map((e) => ({ source: e.source, target: e.target, route: e.data?.route }));
      const box = withRoutes(rf.getNodesBounds(all), edges, rectOf);
      void rf.setViewport(getViewportForBounds(box, stage.width, stage.height, FIT.minZoom, FIT.maxZoom, FIT.padding), { duration: 200 });
    });
  }, [rf]);

  const sizeOf = useCallback((id: string) => {
    const m = rf.getNode(id)?.measured;
    return m?.width && m.height ? { w: m.width, h: m.height } : NEW_SIZE;
  }, [rf]);

  /** Tidy, top to bottom, with measured sizes, routing long and back relationships. View state only — never writes. */
  const relayout = useCallback(() => {
    const laid = tidyWithRoutes(asFlow(erRef.current, () => undefined), sizeOf);
    const pos = new Map(laid.data.nodes.map((n) => [n.id, { x: n.x, y: n.y }]));
    setNodes((ns) => ns.map((n) => ({ ...n, position: pos.get(n.id) ?? n.position })));
    setEdges((es) => toEdges(erRef.current, es, laid.routes));
    fitSoon();
  }, [sizeOf, fitSoon]);

  /** An entity just added, to rename once React Flow has measured (and so shown) it. */
  const renameWhenShown = useRef<string | null>(null);
  useEffect(() => {
    if (!nodesInitialized) {
      return;
    }
    if (needsLayout.current) {
      needsLayout.current = false;
      relayout();
    }
    if (renameWhenShown.current) {
      setEditingName(renameWhenShown.current);
      renameWhenShown.current = null;
    }
  }, [nodesInitialized, relayout]);

  // ---- editing actions ------------------------------------------------------

  /** A new entity at `at` (or mid-view), optionally related from `from`, in one edit. */
  const addEntity = useCallback((at?: XY, from?: string) => {
    const d = erRef.current;
    const name = uniqueEntityName(d, 'ENTITY');
    let spot = at;
    if (!spot) {
      const stage = document.querySelector('.lv-er .react-flow')?.getBoundingClientRect();
      const mid = stage ? rf.screenToFlowPosition({ x: stage.left + stage.width / 2, y: stage.top + stage.height / 2 }) : { x: 0, y: 0 };
      spot = freeSpotNear(asFlow(d, (n) => rf.getNode(n)?.position), mid, sizeOf, NEW_SIZE);
    }
    placed.current.set(name, spot);
    const entity: ErEntity = { name, attributes: [{ type: 'string', name: 'id', keys: ['PK'] }] };
    commit({
      entities: [...d.entities, entity],
      relationships: from ? [...d.relationships, newRel(from, name)] : d.relationships,
    });
    renameWhenShown.current = name;
  }, [commit, rf, sizeOf]);

  const relate = useCallback((from: string, to: string) => {
    if (from !== to) {
      const d = erRef.current;
      commit({ ...d, relationships: [...d.relationships, newRel(from, to)] });
    }
  }, [commit]);

  const actions: ErActions = useMemo(() => {
    const patchEntity = (name: string, fn: (e: ErEntity) => ErEntity) => {
      const d = erRef.current;
      commit({ ...d, entities: d.entities.map((e) => (e.name === name ? fn(e) : e)) });
    };
    const patchRel = (id: string, patch: Partial<ErRelationship>) => {
      const d = erRef.current;
      commit({ ...d, relationships: d.relationships.map((r, i) => (relId(i) === id ? { ...r, ...patch } : r)) });
    };
    return {
      editingName,
      editingEdge,
      startRename: (name) => { setEditingEdge(null); setEditingName(name); },
      commitRename: (name, text) => {
        setEditingName(null);
        const d = erRef.current;
        const wanted = toIdent(text, name);
        if (wanted === name) {
          return;
        }
        const next = uniqueEntityName(d, wanted);
        const at = rf.getNode(name)?.position;
        if (at) {
          placed.current.set(next, at);
        }
        commit(renameEntity(d, name, next));
      },
      cancelEdit: () => { setEditingName(null); setEditingEdge(null); },
      removeEntity: (name) => commit(removeEntities(erRef.current, [name])),
      setAttr: (name, index, patch) => patchEntity(name, (e) => ({
        ...e,
        attributes: e.attributes.map((x, i) => (i !== index ? x : {
          ...x,
          ...patch,
          type: patch.type !== undefined ? toIdent(patch.type, x.type, 'word') : x.type,
          name: patch.name !== undefined ? toIdent(patch.name, x.name, 'word') : x.name,
        })),
      })),
      addAttr: (name) => patchEntity(name, (e) => ({
        ...e,
        attributes: [...e.attributes, { type: 'string', name: `field${e.attributes.length + 1}`, keys: [] }],
      })),
      removeAttr: (name, index) => patchEntity(name, (e) => ({ ...e, attributes: e.attributes.filter((_, i) => i !== index) })),
      startEdgeEdit: (id) => { setEditingName(null); setEditingEdge(id); },
      commitEdgeLabel: (id, text) => {
        setEditingEdge(null);
        patchRel(id, { label: clean(text) });
      },
      patchRel,
      removeRel: (id) => {
        const d = erRef.current;
        commit({ ...d, relationships: d.relationships.filter((_, i) => relId(i) !== id) });
      },
    };
  }, [editingName, editingEdge, commit, rf]);

  // ---- React Flow wiring ----------------------------------------------------

  const onNodesChange = useCallback((changes: NodeChange<ErRFNode>[]) => {
    // Removals arrive through onDelete as one edit; positions are view state.
    setNodes((ns) => applyNodeChanges(changes.filter((c) => c.type !== 'remove'), ns));
  }, []);
  const onEdgesChange = useCallback((changes: EdgeChange<ErRFEdge>[]) => {
    setEdges((es) => applyEdgeChanges(changes.filter((c) => c.type !== 'remove'), es));
  }, []);
  const onDelete = useCallback(({ nodes: ns, edges: es }: { nodes: ErRFNode[]; edges: ErRFEdge[] }) => {
    const gone = new Set(es.map((e) => relIndex(e.id)));
    const d = erRef.current;
    commit(removeEntities({ ...d, relationships: d.relationships.filter((_, i) => !gone.has(i)) }, ns.map((n) => n.id)));
  }, [commit]);
  const onConnect = useCallback((c: Connection) => relate(c.source, c.target), [relate]);
  const onConnectEnd = useCallback((e: MouseEvent | TouchEvent, state: FinalConnectionState) => {
    if (state.isValid || !state.fromNode) {
      return; // a valid drop is handled by onConnect
    }
    const p = 'changedTouches' in e ? e.changedTouches[0] : e;
    const over = document.elementFromPoint(p.clientX, p.clientY)?.closest<HTMLElement>('.react-flow__node');
    if (over?.dataset.id) {
      relate(state.fromNode.id, over.dataset.id);
    } else {
      // Released on empty canvas: a new entity there, related.
      const at = rf.screenToFlowPosition({ x: p.clientX, y: p.clientY });
      addEntity({ x: at.x - NEW_SIZE.w / 2, y: at.y - 16 }, state.fromNode.id);
    }
  }, [relate, addEntity, rf]);

  const onEdgeDoubleClick = useCallback((_e: React.MouseEvent, edge: ErRFEdge) => actions.startEdgeEdit(edge.id), [actions]);
  const onStageDoubleClick = (e: React.MouseEvent) => {
    if ((e.target as Element).classList.contains('react-flow__pane')) {
      const at = rf.screenToFlowPosition({ x: e.clientX, y: e.clientY });
      addEntity({ x: at.x - NEW_SIZE.w / 2, y: at.y - 16 });
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e) || fallback) {
        return;
      }
      const mod = e.metaKey || e.ctrlKey;
      const k = e.key.toLowerCase();
      if (mod && (k === 'z' || k === 'y')) {
        e.preventDefault();
        if (k === 'y' || e.shiftKey) { doRedo(); } else { doUndo(); }
      } else if (e.key === 'Escape') {
        setNodes((ns) => ns.map((n) => (n.selected ? { ...n, selected: false } : n)));
        setEdges((es) => es.map((x) => (x.selected ? { ...x, selected: false } : x)));
      } else if (e.key === '!' || (e.shiftKey && e.code === 'Digit1')) {
        fitSoon();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [fallback, doUndo, doRedo, fitSoon]);

  if (fallback) {
    return (
      <ReadOnlyFallback
        content={value}
        message="This ER diagram uses features the visual editor can't edit without losing them (direction, aliases, styles/classes, word cardinalities or unknown lines) — edit it as text; the block is left untouched."
      />
    );
  }

  const hint = edges.some((x) => x.selected)
    ? <>Pick each end's cardinality and the line style · double-click to label · <kbd>⌫</kbd> deletes</>
    : er.entities.length
      ? <>Double-click to add an entity · drag a <b>+</b> to relate · double-click a name to rename</>
      : <>Double-click anywhere, or press <b>Entity</b>, to add the first entity</>;

  return (
    <div className="lv-editor lv-flow lv-er">
      <style>{FLOW_CSS + ER_CSS}</style>
      <div className="lv-bar">
        <button type="button" className="lv-btn lv-btn--ghost" title="Add an entity" onMouseDown={(e) => { e.preventDefault(); addEntity(); }}>
          <Icon name="plus" /> Entity
        </button>
        <button type="button" className="lv-btn lv-btn--ghost" title="Tidy: lay the entities out" onMouseDown={(e) => { e.preventDefault(); relayout(); }}>
          <Icon name="tidy" /> Tidy
        </button>
        <span className="lv-spacer" />
        <IconButton icon="undo" label="Undo" shortcut="⌘Z" disabled={!undo.current.canUndo} onPress={doUndo} />
        <IconButton icon="redo" label="Redo" shortcut="⇧⌘Z" disabled={!undo.current.canRedo} onPress={doRedo} />
        <Separator />
        <IconButton icon="code" label={showCode ? 'Hide mermaid' : 'Show mermaid'} pressed={showCode} onPress={() => setShowCode((s) => !s)} />
      </div>
      <div className="lv-body">
        <div className="lv-stage" onDoubleClick={onStageDoubleClick}>
          <ErActionsContext.Provider value={actions}>
            <ReactFlow<ErRFNode, ErRFEdge>
              nodes={nodes}
              edges={edges}
              nodeTypes={NODE_TYPES}
              edgeTypes={EDGE_TYPES}
              onNodesChange={onNodesChange}
              onEdgesChange={onEdgesChange}
              onDelete={onDelete}
              onConnect={onConnect}
              onConnectEnd={onConnectEnd}
              onEdgeDoubleClick={onEdgeDoubleClick}
              connectionMode={ConnectionMode.Loose}
              connectOnClick={false}
              connectionRadius={28}
              deleteKeyCode={['Delete', 'Backspace']}
              multiSelectionKeyCode={['Shift', 'Meta', 'Control']}
              selectionKeyCode="Shift"
              panOnDrag={[0, 1]}
              panOnScroll
              zoomOnScroll={false}
              zoomOnDoubleClick={false}
              zoomActivationKeyCode={['Meta', 'Control']}
              disableKeyboardA11y
              nodesFocusable={false}
              edgesFocusable={false}
              elevateEdgesOnSelect
              fitView
              fitViewOptions={FIT}
              minZoom={FIT.minZoom}
              maxZoom={2.5}
              proOptions={{ hideAttribution: true }}
            >
              <Background variant={BackgroundVariant.Dots} gap={20} size={1.2} color="color-mix(in srgb, var(--vscode-foreground) 20%, transparent)" />
            </ReactFlow>
          </ErActionsContext.Provider>
          <ZoomControls
            zoom={zoom}
            onZoomIn={() => { void rf.zoomIn({ duration: 150 }); }}
            onZoomOut={() => { void rf.zoomOut({ duration: 150 }); }}
            onFit={fitSoon}
          />
          <Hint>{hint}</Hint>
        </div>
        {showCode && <CodePane value={value} onClose={() => setShowCode(false)} />}
      </div>
    </div>
  );
}

const ER_CSS = `
.lv-er .react-flow__node-entity { padding: 0; border: 0; background: transparent; }
.lv-er-node {
  position: relative; min-width: 190px; padding-bottom: 4px; border-radius: 6px; font-size: 12px;
  color: var(--vscode-foreground); background: var(--vscode-editorWidget-background);
  border: 1.4px solid color-mix(in srgb, var(--vscode-foreground) 38%, transparent);
}
.lv-er-node::before { content: ""; position: absolute; inset: -28px; pointer-events: none; }
.lv-er-node:hover::before { pointer-events: auto; }
.lv-er-node.is-selected { border-color: var(--vscode-focusBorder); }
.lv-er .lv-er-node:hover .lv-flow-plus, .lv-er .lv-er-node.is-selected .lv-flow-plus { opacity: 1; pointer-events: all; }
.lv-er .react-flow.is-connecting .lv-flow-plus { opacity: 0; pointer-events: none; }
.lv-er-head {
  position: relative; display: flex; align-items: center; gap: 4px; padding: 2px 2px 2px 10px; cursor: grab;
  font-weight: 600; border-radius: 5px 5px 0 0;
  background: color-mix(in srgb, var(--vscode-focusBorder) 12%, transparent);
  border-bottom: 1px solid color-mix(in srgb, var(--vscode-foreground) 20%, transparent);
}
.lv-er-head > span { flex: 1; white-space: nowrap; }
.lv-er-row { position: relative; display: flex; align-items: center; gap: 2px; padding: 0 2px 0 6px; }
.lv-er-row .lv-icon, .lv-er-head .lv-icon { width: 22px; height: 22px; opacity: 0; }
.lv-er-row:hover .lv-icon, .lv-er-node.is-selected .lv-er-head .lv-icon { opacity: 1; }
.lv-er-field {
  font: inherit; color: inherit; background: transparent; padding: 1px 3px; min-width: 3ch;
  border: 1px solid transparent; border-radius: 3px; outline: none;
}
.lv-er-field:hover { border-color: color-mix(in srgb, var(--vscode-foreground) 25%, transparent); }
.lv-er-field:focus { border-color: var(--vscode-focusBorder); background: var(--vscode-input-background); }
.lv-er-type { color: var(--vscode-descriptionForeground); }
.lv-er-key {
  font: 600 9.5px/1 var(--vscode-editor-font-family, monospace); padding: 3px; border: 0; border-radius: 3px;
  background: transparent; color: var(--vscode-descriptionForeground); opacity: 0.4; cursor: pointer;
}
.lv-er-key:hover { opacity: 0.8; }
.lv-er-key[aria-pressed="true"] { opacity: 1; color: var(--vscode-button-foreground); background: var(--vscode-button-background); }
.lv-er-add {
  position: relative; margin: 2px 6px 0; padding: 2px 4px; border: 0; border-radius: 3px; font: inherit; font-size: 11px;
  background: transparent; color: var(--vscode-descriptionForeground); cursor: pointer;
}
.lv-er-add:hover { color: var(--vscode-foreground); background: var(--vscode-toolbar-hoverBackground, rgba(90, 93, 94, 0.31)); }
.lv-er-mark path { fill: none; stroke: var(--lv-flow-line); stroke-width: 1.5; }
.lv-er-mark circle { fill: var(--vscode-editor-background); stroke: var(--lv-flow-line); stroke-width: 1.5; }
.lv-er-mark.is-selected path, .lv-er-mark.is-selected circle { stroke: var(--vscode-focusBorder); }
.lv-er-end { font-size: 11px; padding: 0 4px; color: var(--vscode-descriptionForeground); }
.lv-er-rel-bar { flex-wrap: wrap; justify-content: center; row-gap: 4px; max-width: calc(100vw - 16px); }
`;
