import * as vscode from 'vscode';
import { LavagnaBlock } from '../domain/blocks/types';

/**
 * Lavagna boards are plain markdown files named `*.lavagna.md` — the language
 * id stays `markdown` so Copilot, inline chat, and markdown tooling keep working.
 */
export const LAVAGNA_DOC_SELECTOR: vscode.DocumentSelector = {
  language: 'markdown',
  pattern: '**/*.lavagna.md',
  scheme: 'file',
};

/** Block kinds that have a visual side editor. */
export const EDITABLE_KINDS = ['mermaid', 'tree', 'table', 'image'] as const;

/**
 * Whether to offer visual editing for a block. Unclosed fences are excluded:
 * their extent runs to end-of-file, so editing one would rewrite everything
 * after it. Keep every affordance (CodeLens, hover, the editBlock command)
 * behind this one predicate so they can't disagree.
 */
export function isEditableBlock(block: LavagnaBlock): boolean {
  return (EDITABLE_KINDS as readonly string[]).includes(block.kind) && block.closed;
}

/** An image line whose alt text is `excalidraw`: a PNG added from the Excalidraw panel. */
export function isExcalidrawImage(block: LavagnaBlock): boolean {
  return block.kind === 'image' && /^!\[excalidraw\]\(/.test(block.content.trim());
}

/**
 * The file name an Excalidraw image line links to (`![excalidraw](media/images/<name>.png)`),
 * when it is a PNG directly in `media/images/`; otherwise undefined.
 */
export function excalidrawImageName(block: LavagnaBlock): string | undefined {
  const m = /^!\[excalidraw\]\(<?([^()<>\s]*)>?\)/.exec(block.content.trim());
  const parts = m?.[1].split('/') ?? [];
  const name = parts.pop() ?? '';
  return parts.join('/').endsWith('media/images') && /^[A-Za-z0-9_-]{1,64}\.png$/.test(name) ? name : undefined;
}

export const KIND_LABEL: Record<string, string> = {
  mermaid: 'flowchart',
  tree: 'tree',
  table: 'table',
  image: 'Canvas (deprecated)',
};

/** The first word of a mermaid block's first line that is not blank or a `%%` comment, lowercased. */
export function mermaidHeader(content: string): string {
  const first = content.split('\n').map((l) => l.trim()).find((l) => l !== '' && !l.startsWith('%%'));
  return (first ?? '').split(/\s/)[0].toLowerCase();
}

/**
 * What a block is called in "Edit <label> · Lavagna", its hover and its editor
 * tab. Mermaid blocks are named by their header; any other diagram stays a flowchart.
 */
export function blockLabel(block: Pick<LavagnaBlock, 'kind' | 'content'>): string {
  if (block.kind === 'mermaid') {
    const header = mermaidHeader(block.content);
    if (header === 'erdiagram') {
      return 'ER diagram';
    }
    if (header === 'sequencediagram') {
      return 'sequence diagram';
    }
  }
  return KIND_LABEL[block.kind] ?? block.kind;
}
