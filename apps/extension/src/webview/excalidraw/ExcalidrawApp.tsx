import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Excalidraw, exportToBlob, restore } from '@excalidraw/excalidraw';
import type { ImportedDataState } from '@excalidraw/excalidraw/data/types';
import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import type { AppState, BinaryFiles, ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import type { ExcalidrawToHost, HostToExcalidraw } from '../../shared/messages';

type InitMessage = Extract<HostToExcalidraw, { type: 'excalidraw.init' }>;

interface Props {
  init: InitMessage;
  post: (msg: ExcalidrawToHost) => void;
  /** Host messages after init: theme changes and toasts. */
  subscribe: (handler: (msg: HostToExcalidraw) => void) => void;
}

const SAVE_DEBOUNCE_MS = 1000;
/** The appState worth keeping (not scroll or zoom); the host keeps only these keys, too. */
const KEPT_APP_STATE = ['viewBackgroundColor', 'gridSize', 'gridStep', 'gridModeEnabled'] as const;

const sceneOf = (elements: readonly ExcalidrawElement[], appState: AppState) => ({
  elements: elements.filter((e) => !e.isDeleted) as unknown as Record<string, unknown>[],
  appState: Object.fromEntries(KEPT_APP_STATE.map((key) => [key, appState[key]])),
});

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).slice(String(reader.result).indexOf(',') + 1));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

export function ExcalidrawApp({ init, post, subscribe }: Props) {
  const [api, setApi] = useState<ExcalidrawImperativeAPI | null>(null);
  const [theme, setTheme] = useState(init.theme);
  /** Images the host has, or is writing: each is sent once, again only if its write failed. */
  const sent = useRef(new Set(init.files.map((f) => f.id)));
  /** Problems already shown, so a retry that fails again does not repeat the toast. */
  const warned = useRef(new Set<string>());
  /** The last scene saved (or the one loaded), to skip unchanged saves. */
  const lastKey = useRef<string | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const written = useRef(false);
  /** The latest change not saved yet: the debounce writes it, or a flush does. */
  const pending = useRef<Parameters<typeof save> | null>(null);
  /** Set on pointerup: the change that follows ends a gesture and is saved at once. */
  const gestureEnded = useRef(false);

  // `restore` repairs and normalises what the host read (already stripped of
  // iframe/embeddable elements and customData, see domain/excalidraw/scene).
  const initialData = useMemo(() => {
    const data = init.scene ? (init.scene as unknown as ImportedDataState) : null;
    const restored = restore(data, null, null);
    const files: BinaryFiles = {};
    for (const f of init.files) {
      files[f.id] = { id: f.id as never, mimeType: f.mimeType as never, dataURL: f.dataURL as never, created: Date.now() };
    }
    // Scroll is not stored: open on the drawing.
    return { elements: restored.elements, appState: restored.appState, files, scrollToContent: true };
  }, [init]);

  useEffect(() => {
    subscribe((msg) => {
      if (msg.type === 'excalidraw.theme') {
        setTheme(msg.theme);
      } else if (msg.type === 'excalidraw.toast') {
        api?.setToast({ message: msg.message, duration: 3000 });
      } else if (msg.type === 'excalidraw.flush') {
        flush();
      } else if (msg.type === 'excalidraw.saved') {
        onSaved(msg);
      }
    });
  }, [api, subscribe]);

  // A panel closed inside the debounce window would lose the last change, and
  // nothing the page sends once closing has begun reaches the host. So save as
  // soon as a gesture ends, and flush whenever focus leaves the page (a click
  // on the tab's close button) or a Cmd/Ctrl shortcut (Cmd+W) is pressed.
  // `pagehide`/`visibilitychange` cover a reload or a hidden page.
  useEffect(() => {
    const onHidden = () => document.visibilityState === 'hidden' && flush();
    const onPointerUp = () => (gestureEnded.current = true);
    const onShortcut = (e: KeyboardEvent) => (e.metaKey || e.ctrlKey) && flush();
    const listeners: [EventTarget, string, EventListener, boolean][] = [
      [window, 'pointerup', onPointerUp, true],
      [window, 'keydown', onShortcut as EventListener, true],
      [window, 'blur', flush, false],
      [window, 'pagehide', flush, false],
      [document, 'visibilitychange', onHidden, false],
    ];
    listeners.forEach(([target, type, fn, capture]) => target.addEventListener(type, fn, capture));
    return () => listeners.forEach(([target, type, fn, capture]) => target.removeEventListener(type, fn, capture));
  }, []);

  const save = (elements: readonly ExcalidrawElement[], appState: AppState, files: BinaryFiles) => {
    const scene = sceneOf(elements, appState);
    const key = JSON.stringify(scene);
    if (key === lastKey.current) {
      return;
    }
    lastKey.current = key;
    // Panning an empty new scene writes nothing: the file appears with the first shape.
    if (!init.scene && !written.current && scene.elements.length === 0) {
      return;
    }
    written.current = true;
    const fresh = scene.elements
      .map((e) => (e.type === 'image' && typeof e.fileId === 'string' ? files[e.fileId] : undefined))
      .filter((f): f is NonNullable<typeof f> => f !== undefined && !sent.current.has(f.id));
    fresh.forEach((f) => sent.current.add(f.id));
    post({ type: 'excalidraw.save', scene, files: fresh.map((f) => ({ id: f.id, mimeType: f.mimeType, dataURL: f.dataURL })) });
  };

  function onSaved({ refused, failed, error }: Extract<HostToExcalidraw, { type: 'excalidraw.saved' }>) {
    if (failed.length > 0 || error) {
      // Not on disk: send these again, and do not take the scene as saved.
      failed.forEach((id) => sent.current.delete(id));
      lastKey.current = '';
    }
    const fresh = [...refused, ...failed, ...(error ? [error] : [])].filter((key) => !warned.current.has(key));
    if (fresh.length === 0) {
      return;
    }
    fresh.forEach((key) => warned.current.add(key));
    const message = failed.length > 0 || (error && refused.length === 0)
      ? `Not saved${error ? ` (${error})` : ''}: retrying with the next change`
      : `${refused.length} image(s) not saved: not a PNG, JPEG, GIF, WebP, BMP or SVG under 4 MB`;
    api?.setToast({ message, duration: 5000 });
  }

  function flush() {
    window.clearTimeout(timer.current);
    const args = pending.current;
    pending.current = null;
    if (args) {
      save(...args);
    }
  }

  const addPng = async () => {
    if (!api) {
      return;
    }
    const appState = api.getAppState();
    const picked = (id: string | null | undefined) => !!id && appState.selectedElementIds[id];
    // A shape's bound text is not in the selection itself.
    const selected = api.getSceneElements().filter((e) => picked(e.id) || ('containerId' in e && picked(e.containerId)));
    if (selected.length === 0) {
      api.setToast({ message: 'Select something to add to the board', duration: 3000 });
      return;
    }
    const blob = await exportToBlob({
      elements: selected,
      appState: { ...appState, exportBackground: true },
      files: api.getFiles(),
      mimeType: 'image/png',
      getDimensions: (width: number, height: number) => ({ width: width * 2, height: height * 2, scale: 2 }),
    });
    post({ type: 'excalidraw.addPng', dataBase64: await blobToBase64(blob) });
  };

  return (
    <div
      style={{ height: '100vh' }}
      onKeyDownCapture={(e) => {
        if (e.shiftKey && e.altKey && e.code === 'KeyL') {
          e.preventDefault();
          e.stopPropagation();
          void addPng();
        } else if (e.shiftKey && (e.metaKey || e.ctrlKey) && e.code === 'KeyS') {
          // "Save to disk": a download the webview drops, yet Excalidraw says "File saved."
          e.preventDefault();
          e.stopPropagation();
        }
      }}
    >
      <Excalidraw
        excalidrawAPI={setApi}
        initialData={initialData}
        theme={theme}
        viewModeEnabled={init.readOnly || undefined}
        aiEnabled={false}
        // One scene per workspace: no opening or saving other files over it.
        // "Save to…" and "Export image…" end in a download, which a VS Code
        // webview drops without a word: "Add to lavagna as png" and copying to
        // the clipboard are the ways out.
        UIOptions={{ canvasActions: { loadScene: false, saveToActiveFile: false, export: false, saveAsImage: false } }}
        validateEmbeddable={() => false}
        renderTopRightUI={(isMobile, appState) => (
          <AddPngButton mobile={isMobile} compact={isMobile || appState.width < COMPACT_BELOW} onPress={() => void addPng()} />
        )}
        onChange={(elements, appState, files) => {
          // Cmd/Ctrl+Shift+E still opens the (hidden) export dialog's state.
          if (appState.openDialog?.name === 'imageExport') {
            api?.updateScene({ appState: { openDialog: null } });
          }
          if (init.readOnly) {
            return;
          }
          if (lastKey.current === null) {
            // The first call comes at mount: the loaded scene is the baseline, not a change.
            lastKey.current = JSON.stringify(sceneOf(elements, appState));
            return;
          }
          pending.current = [elements, appState, files];
          window.clearTimeout(timer.current);
          if (gestureEnded.current) {
            gestureEnded.current = false;
            flush();
          } else {
            timer.current = window.setTimeout(flush, SAVE_DEBOUNCE_MS);
          }
        }}
      />
    </div>
  );
}

/** Below this canvas width the button shows only its icon, so it never clips. */
const COMPACT_BELOW = 1000;

/**
 * In Excalidraw's mobile layout the top-right slot sits after the shapes
 * toolbar, which already fills the row; there the button floats beside the
 * column of small tools on the right instead.
 */
function AddPngButton({ mobile, compact, onPress }: { mobile: boolean; compact: boolean; onPress: () => void }) {
  return (
    <button
      className={`lavagna-add-png${compact ? ' lavagna-add-png--compact' : ''}${mobile ? ' lavagna-add-png--mobile' : ''}`}
      title="Add to lavagna as png (Shift+Alt+L)"
      aria-label="Add to lavagna as png"
      onClick={onPress}
    >
      <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7" />
        <path d="M16 5h6M19 2v6" />
        <path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21" />
        <circle cx="9" cy="9" r="2" />
      </svg>
      {!compact && <span>Add to lavagna as png</span>}
    </button>
  );
}
