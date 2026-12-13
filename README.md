# Task Workbench & Secretary (`paseo-task-view`)

## v2.4.0 — Safe Inline Gen-UI, Unified Memo Tab & Leader-Secretary Bridge

A Paseo plugin with a task-centric sidebar and a three-column ✦ Secretary workbench for today’s tasks, shared notes, conversations, and Leader progress.

![Secretary v2 Workbench with fictional tasks and notes](./assets/screenshot.png)

Illustrative workbench preview from v2.0.0, rendered with fictional demo data.

- **Leader–Secretary collaboration.** Foreground top-level Leaders use `leader_message_secretary` to ask Secretary to look up or update shared memos, record Today items, or coordinate across tasks. The plugin attaches the Leader and workspace identity. Secretary manages memos, Today, and memory and replies asynchronously through `secretary_reply_leader`.
- **Inline Gen-UI.** On hosts without a rich-message renderer, including stock Paseo 0.20.2, a built-in recursive-descent parser renders supported UI blocks without dynamic JavaScript execution. Tables fill the card and scroll horizontally when needed. Trees fold by branch. Cards, steps, callouts, forms, choices, text areas, and follow-ups render inline. User submissions go to the Leader or Secretary who wrote the message.
- **Memos in the workspace.** The Memos tab in Leader and Worker workspaces shares `MemoLibraryView` and its Live Preview editor with the Secretary sidebar, using the same list rows and controls.
- **Leader chat and goal review.** Leader cards show the status, user quote, and actual Leader reply. The Progress Map holds the acceptance report, screenshots, and controls to approve or request changes.

### Workbench essentials

- **Secretary messages and Leader reports at a glance.** Secretary messages flow without a card frame and use a forest-green circular ✦ badge. Leader reports use a pale slate-blue inset header with a 22 px rounded square, task name, muted status pill, progress or time, and actions. A soft 2.5 px slate-blue rail replaces the previous visual emphasis on solid orange badges.
- **Clear user context.** Leader cards show the latest user message in a rounded quote block with a 3 px green accent and high-contrast text.
- **Progress Maps follow goal acceptance.** `task_map_get` exposes `goalState.acceptedByUser`. Before acceptance, new paths attach to the current goal and `resetMap: true` is blocked. After acceptance, a related goal can keep the accepted goal as a completed prerequisite. An independent goal can start a clean map with `task_map_upsert_nodes` and `resetMap: true`.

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

### v2.4.0 中文速览

- **Leader 与秘书双向协作。** 前台顶层 Leader 可用 `leader_message_secretary` 请秘书查阅或编辑备忘、记录今日待办，或协调跨任务信息。插件附上可信的工作区和 Leader 身份。秘书统一管理备忘、待办与记忆，并通过 `secretary_reply_leader` 异步回传。
- **内置 Gen-UI。** 宿主未提供富消息渲染器时（例如原版 Paseo 0.20.2），插件用递归下降解析器渲染支持的界面块，全程无动态 JavaScript 执行。表格铺满卡片，空间不足时可横向滚动。树可按分支折叠，卡片、步骤、提示、表单、单选、多行输入和快捷追问可直接在消息中使用。提交内容发给原消息的 Leader 或秘书。
- **工作区右侧「备忘」。** Leader、Worker 工作区和秘书左栏共用 `MemoLibraryView`，列表行、控件与 Live Preview 编辑器采用同一套组件和样式。
- **Leader 对话与目标验收。** 聊天卡片显示状态、用户引用与 Leader 真实回复。验收报告、截图和通过或打回操作统一在进展图中。

Upgrades keep existing conversations intact. An older Secretary session may retain its original saved memory snapshot, but new sessions do not embed memory in their system prompts. See [OVERVIEW.md](./OVERVIEW.md) ([中文说明](./OVERVIEW.zh-CN.md)) for setup, architecture, and data flow.

## Install

Requires Paseo 0.18.2 or later. Managed Git installation uses npm on the daemon host to prepare locked runtime dependencies.

### Option 1: From the Paseo Plugin Registry

Installs the registry’s currently approved version, which may be older than v2.4.0.

```bash
paseo plugin add judongli/task-view
```

### Option 2: Direct GitHub install (pin v2.4.0)

```bash
paseo plugin add github:judongli/paseo-task-view --ref v2.4.0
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
