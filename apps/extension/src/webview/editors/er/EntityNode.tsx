import React, { createContext, useContext, useRef, useState } from 'react';
import { Handle, Position, type Node, type NodeProps } from '@xyflow/react';
import { ER_KEYS, ErAttribute, ErKey, ErRelationship } from '../../format/er';
import { IconButton } from '../../ui/controls';
import { InlineInput } from '../flow/InlineInput';

// An entity: its name as the header (the drag handle; double-click to
// rename), one row per attribute — type · name · PK/FK/UK · comment — and "+"
// handles on hover to drag a relationship to another entity. A row with no
// comment shows a button on hover to add one; clearing a comment removes it.

export type ErRFNode = Node<{ attributes: ErAttribute[] }, 'entity'>;

/** What nodes and edges may ask the editor to do; passed by context so their data stays plain. */
export interface ErActions {
  editingName: string | null;
  editingEdge: string | null;
  startRename(name: string): void;
  commitRename(name: string, text: string): void;
  cancelEdit(): void;
  removeEntity(name: string): void;
  setAttr(name: string, index: number, patch: Partial<ErAttribute>): void;
  addAttr(name: string): void;
  removeAttr(name: string, index: number): void;
  startEdgeEdit(id: string): void;
  commitEdgeLabel(id: string, text: string): void;
  patchRel(id: string, patch: Partial<ErRelationship>): void;
  removeRel(id: string): void;
}

export const ErActionsContext = createContext<ErActions>(null as unknown as ErActions);

const SIDES = [Position.Top, Position.Right, Position.Bottom, Position.Left];

/** Act on mousedown so a click never takes focus (Enter would re-press it); keyboard still clicks. */
const press = (fn: () => void) => ({
  onMouseDown: (e: React.MouseEvent) => { e.preventDefault(); fn(); },
  onClick: (e: React.MouseEvent) => { if (e.detail === 0) { fn(); } },
});

/** A text field that keeps its draft local and commits on blur or Enter; Escape reverts. */
function Field({ value, label, className, placeholder, autoFocus, onCommit, onDone }: {
  value: string; label: string; className?: string; placeholder?: string; autoFocus?: boolean;
  onCommit(text: string): void;
  /** After every blur, committed or not. */
  onDone?(): void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const cancelled = useRef(false);
  const text = draft ?? value;
  return (
    <input
      className={`nodrag nopan lv-er-field${className ? ` ${className}` : ''}`}
      aria-label={label}
      title={label}
      value={text}
      placeholder={placeholder}
      autoFocus={autoFocus}
      spellCheck={false}
      style={{ width: `${Math.max(text.length || (placeholder?.length ?? 0), 3) + 1}ch` }}
      onFocus={() => setDraft(value)}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => {
        if (draft !== null && draft !== value && !cancelled.current) {
          onCommit(draft);
        }
        cancelled.current = false;
        setDraft(null);
        onDone?.();
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        cancelled.current = e.key === 'Escape';
        if (e.key === 'Enter' || e.key === 'Escape') {
          e.preventDefault();
          (e.target as HTMLInputElement).blur();
        }
      }}
    />
  );
}

export function EntityNode({ id, data, selected }: NodeProps<ErRFNode>) {
  const a = useContext(ErActionsContext);
  const editing = a.editingName === id;
  /** The row whose new comment is being typed. */
  const [commenting, setCommenting] = useState<number | null>(null);
  const toggle = (i: number, attr: ErAttribute, key: ErKey) =>
    a.setAttr(id, i, { keys: attr.keys.includes(key) ? attr.keys.filter((k) => k !== key) : [...attr.keys, key] });

  return (
    <div className={`lv-er-node${selected ? ' is-selected' : ''}`}>
      {SIDES.map((p) => (
        <Handle key={p} id={p} type="source" position={p} className={`lv-flow-plus lv-flow-plus--${p}`} title="Drag to another entity to relate them">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 6v12M6 12h12" /></svg>
        </Handle>
      ))}
      <div className="lv-er-head" onDoubleClick={() => a.startRename(id)}>
        <span>
          {editing
            ? <InlineInput initial={id} placeholder="ENTITY" onCommit={(t) => a.commitRename(id, t)} onCancel={a.cancelEdit} />
            : id}
        </span>
        <IconButton icon="trash" label="Delete entity" danger onPress={() => a.removeEntity(id)} />
      </div>
      {data.attributes.map((attr, i) => (
        <div className="lv-er-row" key={i}>
          <Field value={attr.type} label="Type" className="lv-er-type" onCommit={(t) => a.setAttr(id, i, { type: t })} />
          <Field value={attr.name} label="Attribute name" onCommit={(t) => a.setAttr(id, i, { name: t })} />
          <span className="lv-spacer" />
          {ER_KEYS.map((k) => (
            <button
              key={k}
              type="button"
              className="nodrag lv-er-key"
              aria-pressed={attr.keys.includes(k)}
              title={{ PK: 'Primary key', FK: 'Foreign key', UK: 'Unique key' }[k]}
              {...press(() => toggle(i, attr, k))}
            >
              {k}
            </button>
          ))}
          {attr.comment !== undefined || commenting === i
            ? (
              <Field
                value={attr.comment ?? ''}
                label="Comment"
                className="lv-er-comment"
                placeholder="comment"
                autoFocus={commenting === i}
                onCommit={(t) => a.setAttr(id, i, { comment: t })}
                onDone={() => setCommenting(null)}
              />
            )
            : <IconButton icon="note" label="Add comment" onPress={() => setCommenting(i)} />}
          <IconButton icon="close" label="Remove attribute" onPress={() => a.removeAttr(id, i)} />
        </div>
      ))}
      <button type="button" className="nodrag lv-er-add" {...press(() => a.addAttr(id))}>+ attribute</button>
    </div>
  );
}
