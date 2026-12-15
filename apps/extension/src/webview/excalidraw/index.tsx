import React from 'react';
import { createRoot } from 'react-dom/client';
import excalidrawCss from '@excalidraw/excalidraw/index.css';
import type { ExcalidrawToHost, HostToExcalidraw } from '../../shared/messages';
import { ExcalidrawApp } from './ExcalidrawApp';

declare global {
  interface Window {
    EXCALIDRAW_ASSET_PATH?: string | string[];
  }
}
declare function acquireVsCodeApi(): { postMessage(msg: unknown): void };

// The host passes the webview URI of the self-hosted assets folder; Excalidraw
// reads it to load its fonts, so it must be set before the first render.
const rootElement = document.getElementById('root')!;
const assetPath = rootElement.dataset.assetPath ?? '';
window.EXCALIDRAW_ASSET_PATH = assetPath;

// Bundled as text (no extra <link>); its UI-font urls are relative to the
// package's dist folder, so point them at the self-hosted copy. The Web Embed
// and Mermaid entries of the extra-tools menu share one test id: both are off
// (embeds would load third-party pages, Mermaid import is not bundled). So are
// the "save to disk / export image" offers of the dialog that confirms
// replacing the scene with a dropped file: downloads go nowhere in a webview.
const style = document.createElement('style');
style.textContent = `${excalidrawCss.split('url("./fonts/').join(`url("${assetPath}fonts/`)}
.excalidraw .App-toolbar__extra-tools-dropdown .dropdown-menu-item-base[data-testid="toolbar-embeddable"] { display: none; }
.excalidraw .OverwriteConfirm__Actions { display: none; }
.lavagna-add-png { display: inline-flex; align-items: center; gap: 0.4rem; flex-shrink: 0; white-space: nowrap;
  height: 2.25rem; padding: 0 0.75rem; border: none; border-radius: 0.5rem; cursor: pointer;
  font: inherit; font-size: 0.875rem; color: var(--color-surface-lowest); background: var(--color-primary); }
.lavagna-add-png--compact { width: 2.25rem; padding: 0; justify-content: center; }
.excalidraw .lavagna-add-png--mobile { position: absolute; top: calc(5rem - var(--editor-container-padding));
  right: calc(2.5rem - var(--editor-container-padding)); }
.lavagna-add-png:hover:not(:disabled) { background: var(--color-primary-darker); }
.lavagna-add-png:disabled { opacity: 0.4; cursor: default; }`;
document.head.appendChild(style);

const vscode = acquireVsCodeApi();
const post = (msg: ExcalidrawToHost) => vscode.postMessage(msg);
let handler: ((msg: HostToExcalidraw) => void) | null = null;
/** Messages that came after init but before the app subscribed (an image to show, say). */
let queued: HostToExcalidraw[] = [];
const subscribe = (fn: (msg: HostToExcalidraw) => void) => {
  handler = fn;
  const waiting = queued;
  queued = [];
  waiting.forEach(fn);
};
const root = createRoot(rootElement);

window.addEventListener('message', (event: MessageEvent<HostToExcalidraw>) => {
  const msg = event.data;
  if (msg?.type === 'excalidraw.init') {
    root.render(<ExcalidrawApp init={msg} post={post} subscribe={subscribe} />);
  } else if (msg) {
    if (handler) {
      handler(msg);
    } else {
      queued.push(msg);
    }
  }
});
post({ type: 'excalidraw.ready' });
