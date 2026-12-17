# Change Log

## 0.7.0

### Added

- **Copy Prompt to Publish as GitHub Artifact.** Copies a prompt that asks
  your coding agent to publish a board as an artifact on the pull request for
  the current branch, with its file links pointing at the code on GitHub and
  its images attached. Right-click a board in the Lavagna panel, use the `…`
  menu of an open board, or run it from the Command Palette. The agent shows
  you the command and waits for your OK before publishing. Lavagna itself
  runs no git or gh and connects to nothing: it only copies text.

The agent skills are unchanged in this release.

## 0.6.5

### Changed

- **Tidy layout for flowcharts and ER diagrams now uses dagre**, the engine
  behind Mermaid's own flowchart rendering, so a diagram opens in roughly the
  shape the Markdown preview gives it. A step that feeds the flow partway down
  now sits next to the step it joins instead of in the top row, and edge
  labels get room between ranks.
- Nodes added to a flowchart from outside the editor (a text edit, your
  assistant) are laid out at once, together with the rest of the diagram.
- Tidy draws fewer crossing edges: when dagre's first drawing has crossings,
  it lays the diagram out a second time with the edges in reverse order and
  keeps whichever drawing crosses less.
- **Tidy routes edges around the diagram the way Mermaid does.** An edge that
  points back up the flow, or skips a rank, follows the path dagre planned
  around the other nodes instead of cutting through them and their labels.
  Move one of its nodes and only that node's edges go back to the direct
  line; the rest keep their routes until the next Tidy. Routes are view
  state, nothing is written to the Markdown.
- Routed edges end on the shape drawn (a diamond's side, an ellipse), and
  fitting the view keeps a route that swings past the outermost node on
  screen.
- Edge labels sit on their edge, centred as Mermaid places them, instead of
  beside it.
- **ER diagrams lay out top to bottom**, as the Mermaid preview draws them
  (they ran left to right), and relationships get the same routes, with the
  crow's-foot marks along the route's ends.
- **ER attribute comments show in the editor**, after the keys as the Mermaid
  preview shows them, and are editable in place. A row without a comment
  offers *Add comment* on hover; clearing a comment removes it.
- Marketplace keywords for specs, docs, planning and prompt writing.
- README: opens with a clip of creating a board, and shows sketching in plain
  markdown, then handing the board to your assistant.

## 0.6.3

### Changed

- README: now says Lavagna has no AI of its own, so you use your IDE's assistant
  at no additional cost; the agent-skills paragraph is gone.

## 0.6.2

### Changed

- **Excalidraw: Add to lavagna as png** is greyed out until a shape or an
  image is selected; its tooltip says so.
- Marketplace keywords: *whiteboard*, *blackboard*.

### Fixed

- **Excalidraw:** an image opened from a board link showed as a grey
  placeholder until the mouse moved.

## 0.6.1

### Changed

- **Open Excalidraw from a board image.** The CodeLens and hover on an
  `![excalidraw](…)` image now open the drawing with that image selected and
  in view. If the drawing doesn't hold it yet, it is added next to what is
  already drawn, which stays as it is. Opening Excalidraw from `/` still just
  opens the drawing.

## 0.6.0

### Added

- **Excalidraw.** `/` → **Excalidraw (new)** opens one Excalidraw drawing per
  workspace, kept in `.lavagna/media/excalidraw/`; it is still there the next
  time you open it. **Add to lavagna as png** (toolbar button or
  `⇧⌥L`) exports the selection at 2× into `media/images/` and inserts the link
  at the cursor of the board you last edited. Images you drop on the drawing
  are stored next to it, not inside its file.
- **ER diagrams.** `/` → **ER Diagram** inserts a Mermaid `erDiagram` with a
  visual editor: entities, attributes with PK / FK / UK, relationships with
  their cardinality, identifying or not, Tidy, undo and redo.
- **Drag to pan** in the ER, flowchart and sequence editors, alongside scroll
  and shift-scroll. `⇧` + drag draws a selection box.

### Changed

- **Images live in `.lavagna/media/images/`.** On first start Lavagna offers
  to move existing images there and update every board's links; an image is
  only removed from its old place once nothing points to it any more.
- **The canvas block is deprecated** in favour of Excalidraw. Existing
  canvases still open and save, labelled *Canvas (deprecated)*.
- **Clean Unused Media** has a broom icon and covers `media/images/`.
- Mermaid blocks are named by their type in the CodeLens, hover and editor
  tab: *ER diagram*, *sequence diagram*, *flowchart*.
- A flowchart with a `%%` comment opens read-only, as ER blocks already did:
  the comment would otherwise be lost on the first edit.

### Fixed

- A file reference to a file whose name contains `<` or `>` opened a
  different file.
- A flowchart node or ER entity named `end`, `class`, `style` and the like
  was accepted, then saved as text that could no longer be opened visually.
- A literal `&quot;` in a flowchart label came back as `"`.
- An ER diagram could hold one entity more than the 2,000 limit.

## 0.5.1

### Added

- **Canvas: copy, cut and paste.** `⌘C` / `⌘X` / `⌘V` (Ctrl on Windows and
  Linux), a **Copy** button in the selection bar and a **Paste** button next
  to undo and redo. Each paste lands a little further along and comes back
  selected; arrows between copied marks stay attached. Copies stay inside the
  editor, so they paste into any canvas but not into other apps. An image on
  the system clipboard still pastes as a new picture.

### Changed

- **Canvas: moving a group.** Dragging anywhere inside the selection box —
  including the gaps between marks — moves the whole selection at its size;
  a click in a gap deselects.
- **Canvas: box-select over a picture.** Hold `⌥` (Alt) and drag to draw a
  selection box even when the drag starts on a mark, such as a picture that
  covers the canvas.

## 0.5.0

### Added

- **Canvas: insert images.** Add pictures on top of a canvas with the
  **Insert an image** button (or `I`), by pasting one (`⌘V`), or by dropping a
  file on it. A picture larger than the canvas shrinks to fit inside it,
  proportions kept; a smaller one keeps its size. It stays a mark — move,
  resize (proportions locked, `⇧` frees them), reorder with `]` / `[`, delete,
  undo — until **Save into image** bakes it in. Nothing is written until Save,
  and only PNG, JPEG, GIF, WebP or BMP files are accepted.

### Changed

- **Canvas:** dragging a corner with proportions locked now follows the axis
  you moved more, so a sideways drag shrinks as well as grows.

## 0.4.0

### Added

- **Clean Unused Media:** a brush in the Lavagna panel's title bar finds the
  images in `.lavagna/media/` that no board mentions — unsaved edits in open
  boards included — lists every one so you can untick any to keep, and after
  a final confirmation moves the rest to the trash. If a board can't be read,
  or is a symbolic link, nothing is deleted.

## 0.3.0

### Changed

- **Canvas:** a tool rail with one-key shortcuts, a style bar that follows the
  selection, zoom and pan, undo and redo, and marks that stay selectable,
  movable and restyleable until **Save into image** bakes them in. New:
  highlighter, arrows that stay attached to shapes, labels inside shapes, and
  an optional hand-drawn stroke.
- **Flowchart:** a shape palette, **+** handles to connect or add the next step
  (also with Tab), a bar on the selected step or link for shape, line style and
  label, direction buttons with automatic tidy layout, undo and redo, and a
  live view of the mermaid text.
- **Sequence diagram:** edited on the diagram itself — drag between lifelines to
  add a message, double-click any text to edit it, insert notes and loops
  between rows, reorder steps and participants by dragging — with undo and redo
  and the same live mermaid view.

## 0.2.1

Replaces 0.2.0, which was withdrawn from Open VSX.

### Changed

- A shorter README, written as a guide for people using the extension.

## 0.2.0

### Changed

- New icon and activity-bar mark: the ꩜ spiral, in chalk on a slate tile.
- Dependency updates, among them konva 10.7, react-konva 19.3 and
  @xyflow/react 12.12 in the editors, and esbuild 0.28 in the build.
- The Marketplace categories no longer include *Notebooks*.

### Security

- Saving an image never writes through a symbolic link: if `.lavagna`,
  `.lavagna/media` or the image's file in it is a link — something a cloned
  repository could plant to make Lavagna overwrite a file elsewhere — the save
  is refused with an error instead.
- **Choose image** accepts only real PNG, JPEG, GIF, WebP and BMP files, up to
  32 MB; the file's contents decide, not its name.
- A very long line in a board no longer freezes the editor. Several patterns
  that read board text took seconds to minutes on lines with tens of thousands
  of spaces; they now run in linear time, and very large tree blocks open
  read-only like the other oversized blocks.
- An image link or file reference that leads outside the workspace through a
  symbolic link opens read-only or not at all, and *Delete Board* acts only on
  a board directly inside `.lavagna/`, showing its path before asking.
- Lavagna declares that it does not run in Restricted Mode (untrusted
  workspaces) or in virtual workspaces.

## 0.1.5

### Fixed

- **Paste as Text** sat above Copy in the right-click menu instead of below
  Paste, because its sort order put it at the top of the cut/copy/paste group.
  It now sorts after the native Paste.

## 0.1.4

### Fixed

- A board whose name matches an editor another extension registers — Cursor
  claims `mcp`, so `mcp.lavagna.md` — didn't open from the Lavagna panel. The
  tree used the built-in `vscode.open`, which resolves editor associations and
  handed the file to that editor. Boards now open as text explicitly, the same
  way newly created ones already did.

## 0.1.3

### Added

- **Paste as Text** in the editor's right-click menu (and the command palette):
  pastes the clipboard verbatim inside a board, for when you want the code and
  not a reference. `Cmd+V` is unchanged — it still inserts a reference when it
  can identify the source.

## 0.1.2

### Fixed

- **Lavagna: Insert Sequence Diagram** was missing from the command palette. Its
  `when` clause had a doubled backslash, so the regex looked for a literal
  backslash and matched no filename. Present since the command was added,
  including in 0.1.1; the right-click entry was unaffected.
- Pasting copied code into a board relied on the editor reporting where the copy
  came from, and produced raw text whenever it didn't. The source is now resolved
  by matching the clipboard against recent selections — identical text only, with
  the file re-read to confirm those lines still hold it, so a stale source pastes
  plain rather than referencing the wrong lines.
- The extension activates at startup, so the copy is captured even when no board
  has been opened yet in the window.

### Changed

- One gesture for pasting: `Cmd+V` inserts a reference when the source resolves
  and the code when it doesn't. **Lavagna: Paste as File Reference** and its
  `⌘⌥L V` keybinding are removed; `lavagna.pasteAsFileReference` still turns the
  behaviour off.

## 0.1.1

### Added

- **`/Spiral ꩜`** in the block menu and the right-click *Insert Block* submenu:
  inserts the bare `꩜` character (U+AA5C) with the cursor after it. A marker
  rather than a block — no fence, no editor — for tooling that watches boards for
  these and answers in place.
- Visual editing for mermaid **sequence diagrams**: a rendered lifeline diagram
  above an editable step list, with all eight arrow kinds, participants,
  notes, and `loop`/`alt`/`opt`/`par` nesting preserved across a round trip.
- Copied code pasted into a board becomes a file reference
  (`[@src/foo.ts:12-40](src/foo.ts#L12-L40)`) instead of raw text, with
  **Lavagna: Paste as File Reference** (`⌘⌥L V`) to do it on demand and
  `lavagna.pasteAsFileReference` to turn the automatic behaviour off.

### Fixed

- The file-reference picker kept only the selections matching the current
  search. Picks are now pinned under a **Selected** heading and survive typing a
  new query, so files can be gathered across several searches.
- Opening a board no longer requires touching the Lavagna view or a command
  first: the extension activates on markdown, so the slash menu, CodeLens,
  hover and links are there immediately.
- The slash menu opens mid-line after whitespace, not only at the start of a
  line.
- Data loss, denial-of-service and path-traversal issues in board handling:
  writing to an unclosed fence no longer replaces the rest of the file, a table
  no longer swallows a following fence, and file references are checked for
  containment before opening.

## 0.1.0

First release of the markdown-native Lavagna. Boards are plain `*.lavagna.md`
files edited in the normal text editor — so autocomplete, inline chat, undo,
find/replace and git all keep working — with visual editors for the blocks where
raw text is awkward.

### Boards

- Boards live in `.lavagna/` at the workspace root, listed in a **Lavagna** view
  in the activity bar with create / open / delete and automatic refresh when
  files change outside the panel.
- The folder is created on first use; projects that never use Lavagna are left
  untouched.
- Every feature is scoped to the `*.lavagna.md` filename, so plain `.md` files
  are unaffected. Files keep the `markdown` language id.

### Inserting blocks

- Type **`/`** at the start of a line for a Notion-style block menu: filter as
  you type, Enter to insert, Esc to dismiss. Also available from the editor's
  right-click menu.
- The menu stays quiet mid-line (so `src/`, URLs and dates don't trigger it) and
  inside fenced blocks.

### Visual block editors

Recognised blocks get an *Edit … · Lavagna* CodeLens and hover link, opening a
reusable panel beside the editor.

- **Flowcharts** (` ```mermaid `) — all 14 classic mermaid shapes, six edge
  styles, five directions, click-to-place nodes. Existing and hand-written
  diagrams open for editing, and each node's shape and each edge's stroke
  survive a round trip.
- **Trees** (` ```tree `) — outliner keys: Enter splits, Tab/Shift+Tab indent
  and outdent, Backspace at the start merges up, arrows navigate.
- **Tables** (GFM pipe tables) — grid editing with row/column operations and
  per-column alignment.
- **Canvas** (a markdown image line) — draw on an image: pen, shapes, arrows,
  text, colours. Start from a blank page or your own image; Save flattens the
  drawing into a new PNG in `.lavagna/media/`.

### Referencing files

- **Insert File Reference** — a fuzzy workspace-file picker that inserts
  `[@src/foo.ts](src/foo.ts#L1)`.
- **Copy code, paste into a board** — the paste-as menu offers a reference
  carrying the line range, `[@src/foo.ts:12-40](src/foo.ts#L12-L40)`.
- Clicking a reference opens the file and reveals the range.

### Editing model

- Visual edits are written straight into the markdown: the file goes dirty like
  any other edit, `Cmd+S` saves, and **`Cmd+Z` in the text editor undoes visual
  edits** with the side editor following along.
- Editing a block as text while its editor is open raises a banner offering
  *Load file version* or *Keep mine*.
- Blocks that can't be round-tripped without losing information — mermaid
  subgraphs, styles and classes, non-flowchart diagram types — open read-only
  and their fence is left byte-identical.

### Notes

- AI assistance comes from the editor itself; the extension contributes none of
  its own.
- Requires VS Code or Cursor `^1.105.0` and an open folder.
