# Task Workbench & Secretary (`paseo-task-view`)

## v2.0.0 — Secretary v2 Workbench

A Paseo plugin with a task-centric sidebar and a three-column ✦ Secretary workbench for today’s tasks, shared notes, conversations, and Leader progress.

![Secretary v2 Workbench with fictional tasks and notes](./assets/screenshot.png)

Illustrative preview rendered with fictional demo data.

- **Three-column Secretary workbench.** Press `⌘M` to switch between Secretary and the last task workspace, or `⌘⇧M` to open Today and focus quick add. The left column holds Today and Memos. The center has a native-style conversation, direct messaging via `@Leader`, `⌘V` image paste, and Model, Thinking, and Mode popovers. The right column shows the unified Progress Map and active Leaders.
- **Shared Markdown memory.** Real `.md` files live in `~/.paseo/plugin-data/paseo-task-view/memos/`. The Typora- and Obsidian-style Live Preview renders bold, italic, inline code, lists, images, and checkboxes in place. A single-row icon toolbar, `⌘V` image paste, and **→ Today** help turn notes into tasks. Completing a Today item plays a 550 ms confetti animation and updates the `✓ N` daily counter. Completing a linked item or approving its Goal writes `- [x]` back to the source note.
- **Unified Progress Map.** Secretary and the Leader workspace share `TaskProgressMapView`, including node details, acceptance reports with a screenshot lightbox, and controls to approve or request changes. The live Worker count is paired with an orbital ring of up to seven unevenly spaced satellites moving at different speeds in both directions.
- **Tab-free mobile layout.** At widths below 900 px, swipe through Today/Memos, conversation, and Progress Map with snap-to-page scrolling. The responsive composer keeps its controls from overlapping.

See [OVERVIEW.md](./OVERVIEW.md) ([中文说明](./OVERVIEW.zh-CN.md)) for setup, architecture, and data flow.

## Install

### Option 1: From the Paseo Plugin Registry (after approval)

```bash
paseo plugin add judongli/paseo-task-view
```

### Option 2: Direct GitHub install (pin v2.0.0)

```bash
paseo plugin add github:judongli/paseo-task-view --ref v2.0.0
```

### Option 3: Local development checkout

```bash
paseo plugin add /path/to/paseo-task-view
paseo plugin reload paseo-task-view
```

## Development

```bash
npm install
npm run typecheck
bun test tests/memo-markdown.test.mjs
npm pack --dry-run --ignore-scripts
```
