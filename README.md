# Task Workbench & Secretary (`paseo-task-view`)

## v2.3.0 — Plan A Card Distinction & Multi-Goal Map Lifecycle

A Paseo plugin with a task-centric sidebar and a three-column ✦ Secretary workbench for today’s tasks, shared notes, conversations, and Leader progress.

![Secretary v2 Workbench with fictional tasks and notes](./assets/screenshot.png)

Illustrative workbench preview from v2.0.0, rendered with fictional demo data.

- **Secretary messages and Leader reports at a glance.** Secretary messages flow without a card frame and use a forest-green circular ✦ badge. Leader reports use a pale slate-blue inset header with a 22 px rounded square, task name, muted status pill, progress or time, and actions. A soft 2.5 px slate-blue rail replaces the previous visual emphasis on solid orange badges.
- **Clear user context.** Leader cards show the latest user message in a rounded quote block with a 3 px green accent and high-contrast text.
- **Progress Maps follow goal acceptance.** `task_map_get` exposes `goalState.acceptedByUser`. Before acceptance, new paths attach to the current goal and `resetMap: true` is blocked. After acceptance, a related goal can keep the accepted goal as a completed prerequisite. An independent goal can start a clean map with `task_map_upsert_nodes` and `resetMap: true`.

### Workbench essentials

- **Persistent task memory.** Secretary’s system prompt carries only short lookup instructions. It reads `MEMORY.md` and its topics on demand. An hourly local comparison detects transitions between In Progress, Paused, and Completed and substantive Progress Map node changes. Transient `running` ↔ `idle` changes are ignored. With no change, the check uses zero model tokens. When there is a change, a quiet background run updates `tasks.md`, keeping current work first, recent outcomes next, and older milestones last.
- **Task context on demand.** `secretary_tasks_overview` now includes up to 15 recent completed or paused tasks, alongside active tasks and their Leader context. Use `secretary_read_task_plan(workspaceId)` to look up a task’s goal, nodes, and review outcomes, or `secretary_read_leader_messages` to retrieve recent replies.
- **Linked chat and Progress Map.** Scrolling past a Leader card switches the map. Explicit selection and programmatic scrolls are protected from focus-stealing switches. On desktop and web, press `⌘⌥↑/↓` or `k/j` when not typing to jump between Leader cards. The current Leader is first in the `@` suggestions when eligible, so `@` then `Enter` selects it.
- **Task sidebar fixes.** A stale workspace `running` status no longer leaves a finished task looking busy, and row actions stay visible as the pointer moves onto them.
- **Original Leader Progress Map in both panes.** Secretary and the Leader workspace share `TaskProgressMapView`, with green accepted cards and badges, node details, acceptance reports, a screenshot lightbox, and controls to approve or request changes.
- **Single Worker orbit.** A compact 16 × 16 px ring shows one to seven equally spaced satellites rotating together at a constant speed, without a separate numeric badge.
- **Foreground Leader dispatch.** `secretary_dispatch_task` creates a top-level foreground Leader without a `paseo.parent-agent-id` label. It starts the supplied `initialPrompt` and attaches the Progress Map tools automatically.

- **Three-column Secretary workbench.** Press `⌘M` to switch between Secretary and the last task workspace, or `⌘⇧M` to open Today and focus quick add. The left column holds Today and Memos. The center has a native-style conversation, direct messaging via `@Leader`, `⌘V` image paste, and Model, Thinking, and Mode popovers. The right column shows the unified Progress Map and active Leaders.
- **Personal memory and daily Auto-Dream.** Open the memory drawer from the brain icon to browse and edit topics, trigger Dream on demand, or manage the daily schedule. Daily Auto-Dream defaults to 03:00 in the daemon’s local time and catches up once after wake or startup if missed.
- **Shared Markdown memos.** Real `.md` files live in `~/.paseo/plugin-data/paseo-task-view/memos/`, separate from personal memory. The Live Preview renders bold, italic, inline code, lists, images, and checkboxes in place. A single-row icon toolbar, `⌘V` image paste, and **→ Today** help turn notes into tasks. Completing a Today item plays a 550 ms confetti animation and updates the `✓ N` daily counter. Completing a linked item or approving its Goal writes `- [x]` back to the source note.
- **Tab-free mobile layout.** At widths below 900 px, swipe through Today/Memos, conversation, and Progress Map with snap-to-page scrolling. The responsive composer keeps its controls from overlapping.

**v2.3.0 中文速览** — 秘书用森林绿圆形 ✦ 与无框对话，Leader 汇报用淡石板蓝顶栏和 2.5 px 细竖线。「你：…」引用使用圆角底色、3 px 绿色竖条和高对比正文。进展图以用户验收为分界，验收前的新增路径汇入当前目标，验收后可沉淀旧目标继续迭代，或用 `resetMap: true` 开新图。

Upgrades keep existing conversations intact. An older Secretary session may retain its original saved memory snapshot, but new sessions do not embed memory in their system prompts. See [OVERVIEW.md](./OVERVIEW.md) ([中文说明](./OVERVIEW.zh-CN.md)) for setup, architecture, and data flow.

## Install

Requires Paseo 0.18.2 or later. Managed Git installation uses npm on the daemon host to prepare locked runtime dependencies.

### Option 1: From the Paseo Plugin Registry

Installs the registry’s currently approved version, which may be older than v2.3.0.

```bash
paseo plugin add judongli/task-view
```

### Option 2: Direct GitHub install (pin v2.3.0)

```bash
paseo plugin add github:judongli/paseo-task-view --ref v2.3.0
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
