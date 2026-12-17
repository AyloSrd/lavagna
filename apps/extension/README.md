# Lavagna

**Plan in markdown. Draw where words aren't enough. Your AI assistant reads
the same file.**

A blackboard for prompts and plans in VS Code and Cursor. A board is an
ordinary markdown file, so autocomplete, inline chat, search, undo and git
all keep working. Where a picture says it better — a flowchart, a data model,
a sketch — Lavagna opens a visual editor beside the text and writes every
change straight back into the file.

## Getting started

1. Click the **Lavagna** icon (the spiral) in the activity bar.
2. Click **New Board** and give it a name.
3. Start writing. Type **`/`** to insert a block.

![Open the Lavagna panel, create a board, type / to insert a flowchart](https://raw.githubusercontent.com/AyloSrd/lavagna/main/docs/assets/readme/new-board.gif)

Boards live in a `.lavagna/` folder at the root of your project, as
`<name>.lavagna.md` files. The folder appears with your first board, and your
other markdown files are never touched.

![The / menu](https://raw.githubusercontent.com/AyloSrd/lavagna/main/docs/assets/readme/slash-menu.png)

The quickest way to use a board is to lean on what VS Code already does with
markdown: headings for sections, lists for steps, and above all code or
pseudocode in fenced blocks, like `` ```ts `` … `` ``` ``, which get the same
highlighting as a real file. Then ask your assistant to work from it: review
the plan, fill the gaps, fix the sketch, or implement it.

![Sketch a socket hook in a plan and ask whether it leaks; the assistant fixes it in the board](https://raw.githubusercontent.com/AyloSrd/lavagna/main/docs/assets/readme/markdown-agent.gif)

## One plan, two readers

You edit the diagram; your assistant reads and edits the markdown.

![Editing a flowchart visually: the markdown updates as you go](https://raw.githubusercontent.com/AyloSrd/lavagna/main/docs/assets/readme/flowchart.gif)

Ask Copilot, Cursor or Claude Code to change the plan and the open editor
follows along.

![Copilot adds a step to the plan; the open flowchart updates live](https://raw.githubusercontent.com/AyloSrd/lavagna/main/docs/assets/readme/copilot.gif)

Lavagna has no AI of its own: you use the assistant already in your IDE, at no
additional cost.

## Blocks

| Block | What you get |
| --- | --- |
| **Flowchart** | Boxes and arrows you can drag, with all of mermaid's node shapes and arrow styles |
| **Sequence diagram** | Who talks to whom, in order: participants, messages and notes |
| **ER diagram** | Entities, attributes with PK / FK / UK, relationships and their cardinality |
| **Tree** | An outliner: Enter for a new line, Tab / Shift+Tab to indent |
| **Table** | A spreadsheet-like grid with rows, columns and alignment |
| **Excalidraw** | A whiteboard for sketches, added to the board as a picture |
| **File reference** | A link to a file, or to lines in it |
| **Spiral ꩜** | A small marker for a question or a to-do |

Click **Edit … · Lavagna** above a block, or hover it, to open its visual
editor. Edits land in the file as you go, `Cmd+S` saves, and `Cmd+Z` undoes
them like any other edit. Diagrams you wrote by hand open too and stay as you
wrote them; anything the editor can't handle safely opens read-only. Drag
empty space to pan.

| ER diagram | Sequence diagram |
| --- | --- |
| ![ER diagram editor](https://raw.githubusercontent.com/AyloSrd/lavagna/main/docs/assets/readme/er-editor.png) | ![Sequence diagram editor](https://raw.githubusercontent.com/AyloSrd/lavagna/main/docs/assets/readme/sequence-editor.png) |

## Sketch with Excalidraw

`/` → **Excalidraw (new)** opens the workspace's Excalidraw drawing, kept in
`.lavagna/media/excalidraw/`. Select some shapes and click **Add to lavagna as
png** (`Shift+Alt+L`): the selection lands in the board you were editing, as
an image. **Open Excalidraw** above that image brings you back to the drawing
with the image selected.

![Draw in Excalidraw, add it to the board, reopen it from the board](https://raw.githubusercontent.com/AyloSrd/lavagna/main/docs/assets/readme/excalidraw.gif)

Images are saved in `.lavagna/media/images/`. **Clean Unused Media** (the
broom in the Lavagna panel's title bar) lists the ones no board mentions any
more, and moves the ones you confirm to the trash.

## Link to code

Copy some code, paste it into a board, and you get a link like
`[@src/api/orders.ts:17-30](src/api/orders.ts#L17-L30)` instead of the raw
code. Click it to jump back to those lines. Want the code itself?
Right-click → **Paste as Text**. **Insert File Reference** searches your
project's files and inserts links to the ones you tick.

![Copy code, paste a link to it](https://raw.githubusercontent.com/AyloSrd/lavagna/main/docs/assets/readme/code-link.gif)

To turn the paste behaviour off, set `lavagna.pasteAsFileReference` to `false`.

## Share a board on a pull request

**Copy Prompt to Publish as GitHub Artifact** copies a prompt for your coding
agent: publish this board as an artifact on the pull request for the current
branch, with its file links pointing at the code on GitHub and its images
attached. Right-click a board in the Lavagna panel, open the `…` menu of a
board you're editing, or run it from the Command Palette. Paste the prompt
into your agent's chat.

- You need the GitHub CLI (`gh`), signed in, its `gh-pr-artifact` extension,
  and Pull Request Artifacts turned on in your GitHub Feature preview. The
  agent checks these first and tells you what's missing.
- The agent shows you the command and asks before publishing. That is an
  instruction in the prompt, not a lock: an agent set to run commands without
  asking may not stop.
- The artifact is built from the board as it's saved on disk, not from git.
  If the board has unsaved changes, Lavagna offers to save it first.
- Lavagna itself runs no git or gh: it only copies the prompt, which names the
  board's path and nothing else from your project.

## Shortcuts

| Action | Mac | Windows / Linux |
| --- | --- | --- |
| New board | `⌘⌥L` then `N` | `Ctrl+Alt+L` then `N` |
| Edit the block under the cursor | `⌘⌥L` then `E` | `Ctrl+Alt+L` then `E` |
| Insert a block | `/` | `/` |
| Add the Excalidraw selection to the board | `⇧⌥L` | `Shift+Alt+L` |

## Private by design

- Lavagna never connects to the internet and has no AI of its own: your
  editor's assistant works in boards because they're plain markdown.
- Everything stays in your project, as files you can read, diff and commit.
- **Copy Prompt to Publish as GitHub Artifact** only copies text; Lavagna
  still connects to nothing. What your agent then publishes is visible on
  GitHub to anyone who can see the pull request.
- Deleted boards and cleaned-up images go to your system's trash.

## Good to know

- Works in VS Code and Cursor 1.105 or newer, in a folder you've opened and
  trusted. It stays off in untrusted (Restricted Mode) windows.
- The **Canvas** block is deprecated in favour of Excalidraw; existing
  canvases still open and save.

Found a bug or a security issue? See the
[repository](https://github.com/AyloSrd/lavagna); security reports go through
its [private reporting](https://github.com/AyloSrd/lavagna/security).
