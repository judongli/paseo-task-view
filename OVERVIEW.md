# Task Workbench & Secretary v2.2.0

Task Workbench & Secretary adds a bucketed task sidebar, a goal-driven Progress Map, and a full-screen ✦ Secretary workbench to Paseo.

## What it does

- **Task sidebar.** Groups root workspaces into Pending, In Progress, Paused, and Completed. Rename, pause, resume, complete, restore, or archive tasks in place. Child worktrees and background helpers stay out of the top-level list. A stale workspace status does not leave a finished task looking busy. Row actions remain visible as the pointer moves onto them.
- **Three-column Secretary workbench.** The left column holds Today and Memos. The center offers a native-style conversation, direct `@Leader` messaging, `⌘V` image paste, and Model, Thinking, and Mode popovers. The right shows the unified Progress Map and active Leaders. Use `⌘M` to toggle between Secretary and the last task workspace, or `⌘⇧M` to open Today and focus quick add. On desktop and web, scrolling past a Leader card switches the map, with a lock to protect explicit selection and programmatic scrolling. Use `⌘⌥↑/↓` or `k/j` outside text inputs to jump between cards. When the current Leader is eligible, it appears first in the mention list and `@` then `Enter` selects it.
- **On-demand memory and hourly task sync.** The system prompt contains short lookup instructions with no memory text. Secretary reads `MEMORY.md` and its topics as needed. Each hour a local comparison checks for transitions between In Progress, Paused, and Completed and for substantive Progress Map node changes. Temporary `running` ↔ `idle` changes are ignored. Unchanged checks use zero model tokens. Changed checks run quietly in the background and organize `tasks.md` into current work, recent outcomes, and historical milestones.
- **Memory drawer and daily Auto-Dream.** The upper-right brain icon opens the Live Preview drawer, which fills compact screens. Use **Dream** to organize memory on demand. Daily Auto-Dream defaults to 03:00 in the daemon’s local time and catches up once after wake or startup if that day was missed. The drawer has a schedule switch and shows the last result.
- **Shared Markdown memos.** A Live Preview renders bold, italic, inline code, lists, images, and checkboxes in place. The editor has a single-row icon-only toolbar and `⌘V` image paste. Use **→ Today** to turn a note into a task. A completion plays a 550 ms confetti animation and updates the `✓ N` daily counter. Completing a linked task or approving its Goal marks the source checklist item `- [x]`.
- **Unified Progress Map.** Secretary and the Leader workspace share `TaskProgressMapView` in the original Leader style. Green cards and badges mark accepted nodes. Both panes offer node details, acceptance reports, a screenshot lightbox, and controls to approve a Goal or request changes.
- **Single Worker orbit.** A 16 × 16 px ring shows one to seven equally spaced satellites moving together at a constant speed, without a separate numeric badge.
- **Mobile layout.** Below 900 px, three touch-driven pages snap into place without a tab bar. Swipe between Today/Memos, conversation, and Progress Map. The composer reflows so its controls do not overlap.

## How it works

- Foreground root-workspace Leaders receive a coordination protocol that reads your Paseo Agent Profiles, plus `task_map_*` tools. Path nodes can verify automatically when checks pass. The single Goal node goes to human review with an acceptance report and any attached local screenshots.
- A dedicated background Secretary agent manages Today and Memos, summarizes active tasks, and replies to Leaders. `secretary_dispatch_task` creates a top-level foreground Leader without a `paseo.parent-agent-id` label, starts a supplied `initialPrompt`, and attaches the Progress Map tools automatically.
- `secretary_tasks_overview` shows the latest assistant message and unread status for active Leaders and includes up to 15 recent completed or paused tasks by default. `secretary_read_task_plan(workspaceId)` reads the task’s goal, nodes, and review outcomes when needed. Secretary can use `secretary_read_leader_messages` to identify the recipient of a reply without an explicit `@Leader`. An explicit `@Leader` goes directly to that Leader, and optional Jev policy routing can route high-confidence matches.
- Leader notifications persist across refreshes and fold into expandable one-line summaries after they are read, answered, or resolved through Goal review.

## Setup

- **Requirements.** Paseo `>= 0.18.2`. Managed Git installation uses npm on the daemon host to prepare locked runtime dependencies. The listed keyboard shortcuts use macOS notation. The Command Center and sidebar also provide access.
- **Task sidebar.** Select **Task View** (`任务视图`) in Paseo’s sidebar view selector.
- **Worker profiles.** Configure preferred Worker models in Paseo’s **Agent Profiles**.
- **Optional Jev routing.** Set `TYPESAFE_API_KEY` and optionally `TYPESAFE_ENDPOINT` in the daemon environment, or use the Jev status strip above the composer to save settings locally. No routing key is needed to use Secretary or direct messaging.

## Data access, storage, and limitations

- **Local storage.** Personal memory and its schedule live under `~/.paseo/plugin-data/paseo-task-view/memory/`. Shared Markdown memos live separately in `memos/`. Task plans, Today items, read markers, routing receipts, archived feed snapshots, and optional Jev configuration are also stored under the plugin’s data directory. Local Jev configuration uses `0600` permissions.
- **External data flow.** Prompts, attachments, tool inputs, and tool results go to the configured Paseo agent providers during agent runs. This can include the memory index, topic and memo content, and recent messages used by Dream to organize memory. When hourly task sync detects changes, the provider may receive task and Progress Map summaries plus excerpts from `MEMORY.md` and `tasks.md`. Schedules do not wake the host. If Jev routing is enabled, message text and compact summaries of active task titles, goals, branches, and recent Leader snippets go to the configured System One endpoint.
- **Runtime limits.** The plugin does not download or install external binaries or packages at runtime. Optional host extensions add GenUI cards and an Explorer branch switcher. Without them, the feed uses Markdown and the branch switcher is hidden.
- **Existing Secretary sessions.** A session created by an older version may retain the memory snapshot in its original saved prompt. The plugin keeps the conversation intact, does not refresh that snapshot, and directs Secretary to look up the current files.
