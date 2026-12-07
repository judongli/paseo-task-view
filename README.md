# Task Workbench & Secretary (`paseo-task-view`)

## v2.1.0 — Secretary Memory & Auto-Dream

A Paseo plugin with a task-centric sidebar and a three-column ✦ Secretary workbench for today’s tasks, shared notes, conversations, and Leader progress.

![Secretary v2 Workbench with fictional tasks and notes](./assets/screenshot.png)

Illustrative workbench preview from v2.0.0, rendered with fictional demo data.

- **Personal Memory & Daily Auto-Dream.** Secretary automatically loads the standing `MEMORY.md` index and can look up separate Markdown topic files. Use the brain icon at the top right to open the 520 px Live Preview drawer, which expands to full width on compact screens. Run **Dream** on demand, or leave the daily schedule enabled to run at or after 03:00 in the daemon’s local time. A missed run is caught up after wake or startup, at most once per local day. The drawer has an on/off switch and shows the last result.
- **Leader conversations in context.** `secretary_tasks_overview` shows the latest assistant message and unread state for active Leaders. `secretary_read_leader_messages` retrieves recent messages when more context is needed, helping Secretary route replies even without an explicit `@Leader`.
- **Original Leader Progress Map in both panes.** Secretary and the Leader workspace share `TaskProgressMapView`, with green accepted cards and badges, node details, acceptance reports, a screenshot lightbox, and controls to approve or request changes.
- **Single Worker orbit.** A compact 16 × 16 px ring shows one to seven equally spaced satellites rotating together at a constant speed, without a separate numeric badge.
- **Foreground Leader dispatch.** `secretary_dispatch_task` creates a top-level foreground Leader without a `paseo.parent-agent-id` label. It starts the supplied `initialPrompt` and attaches the Progress Map tools automatically.

### Workbench essentials

- **Three-column Secretary workbench.** Press `⌘M` to switch between Secretary and the last task workspace, or `⌘⇧M` to open Today and focus quick add. The left column holds Today and Memos. The center has a native-style conversation, direct messaging via `@Leader`, `⌘V` image paste, and Model, Thinking, and Mode popovers. The right column shows the unified Progress Map and active Leaders.
- **Shared Markdown memos.** Real `.md` files live in `~/.paseo/plugin-data/paseo-task-view/memos/`, separate from personal memory. The Live Preview renders bold, italic, inline code, lists, images, and checkboxes in place. A single-row icon toolbar, `⌘V` image paste, and **→ Today** help turn notes into tasks. Completing a Today item plays a 550 ms confetti animation and updates the `✓ N` daily counter. Completing a linked item or approving its Goal writes `- [x]` back to the source note.
- **Tab-free mobile layout.** At widths below 900 px, swipe through Today/Memos, conversation, and Progress Map with snap-to-page scrolling. The responsive composer keeps its controls from overlapping.

See [OVERVIEW.md](./OVERVIEW.md) ([中文说明](./OVERVIEW.zh-CN.md)) for setup, architecture, and data flow.

## Install

Requires Paseo 0.18.2 or later. Managed Git installation uses npm on the daemon host to prepare locked runtime dependencies.

### Option 1: From the Paseo Plugin Registry (after approval)

```bash
paseo plugin add judongli/paseo-task-view
```

### Option 2: Direct GitHub install (pin v2.1.0)

```bash
paseo plugin add github:judongli/paseo-task-view --ref v2.1.0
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
bun test
npm pack --dry-run --ignore-scripts
```
