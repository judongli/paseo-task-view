# Task Workbench & Secretary v2.1.0

Task Workbench & Secretary adds a bucketed task sidebar, a goal-driven Progress Map, and a full-screen ✦ Secretary workbench to Paseo.

## What it does

- **Task sidebar.** Groups root workspaces into Pending, In Progress, Paused, and Completed. Rename, pause, resume, complete, restore, or archive tasks in place. Child worktrees and background helpers stay out of the top-level list.
- **Three-column Secretary workbench.** The left column holds Today and Memos. The center offers a native-style conversation, direct `@Leader` messaging, `⌘V` image paste, and Model, Thinking, and Mode popovers. The right shows the unified Progress Map and active Leaders. Use `⌘M` to toggle between Secretary and the last task workspace, or `⌘⇧M` to open Today and focus quick add.
- **Personal memory and daily Auto-Dream.** Secretary automatically loads the standing `MEMORY.md` index, with separate `.md` files for topics. The brain icon in the upper right opens a 520 px Live Preview drawer that fills compact screens. Use **Dream** to organize memory on demand. Daily Auto-Dream is enabled by default at 03:00 in the daemon’s local time, with one catch-up run after wake or startup if that day’s run was missed. The drawer has a schedule switch and shows the last result.
- **Shared Markdown memos.** A Live Preview renders bold, italic, inline code, lists, images, and checkboxes in place. The editor has a single-row icon-only toolbar and `⌘V` image paste. Use **→ Today** to turn a note into a task. A completion plays a 550 ms confetti animation and updates the `✓ N` daily counter. Completing a linked task or approving its Goal marks the source checklist item `- [x]`.
- **Unified Progress Map.** Secretary and the Leader workspace share `TaskProgressMapView` in the original Leader style. Green cards and badges mark accepted nodes. Both panes offer node details, acceptance reports, a screenshot lightbox, and controls to approve a Goal or request changes.
- **Single Worker orbit.** A 16 × 16 px ring shows one to seven equally spaced satellites moving together at a constant speed, without a separate numeric badge.
- **Mobile layout.** Below 900 px, three touch-driven pages snap into place without a tab bar. Swipe between Today/Memos, conversation, and Progress Map. The composer reflows so its controls do not overlap.

## How it works

- Foreground root-workspace Leaders receive a coordination protocol that reads your Paseo Agent Profiles, plus `task_map_*` tools. Path nodes can verify automatically when checks pass. The single Goal node goes to human review with an acceptance report and any attached local screenshots.
- A dedicated background Secretary agent manages Today and Memos, summarizes active tasks, and replies to Leaders. `secretary_dispatch_task` creates a top-level foreground Leader without a `paseo.parent-agent-id` label, starts a supplied `initialPrompt`, and attaches the Progress Map tools automatically.
- `secretary_tasks_overview` shows the latest assistant message and unread status for active Leaders. Secretary can use `secretary_read_leader_messages` to retrieve recent messages and identify the recipient of a reply without an explicit `@Leader`. An explicit `@Leader` goes directly to that Leader, and optional Jev policy routing can route high-confidence matches.
- Leader notifications persist across refreshes and fold into expandable one-line summaries after they are read, answered, or resolved through Goal review.

## Setup

- **Requirements.** Paseo `>= 0.18.2`. Managed Git installation uses npm on the daemon host to prepare locked runtime dependencies. The listed keyboard shortcuts use macOS notation. The Command Center and sidebar also provide access.
- **Task sidebar.** Select **Task View** (`任务视图`) in Paseo’s sidebar view selector.
- **Worker profiles.** Configure preferred Worker models in Paseo’s **Agent Profiles**.
- **Optional Jev routing.** Set `TYPESAFE_API_KEY` and optionally `TYPESAFE_ENDPOINT` in the daemon environment, or use the Jev status strip above the composer to save settings locally. No routing key is needed to use Secretary or direct messaging.

## Data access, storage, and limitations

- **Local storage.** Personal memory and its schedule live under `~/.paseo/plugin-data/paseo-task-view/memory/`. Shared Markdown memos live separately in `memos/`. Task plans, Today items, read markers, routing receipts, archived feed snapshots, and optional Jev configuration are also stored under the plugin’s data directory. Local Jev configuration uses `0600` permissions.
- **External data flow.** Prompts, attachments, tool inputs, and tool results go to the configured Paseo agent providers during agent runs. This can include the memory index, topic and memo content, and recent messages used by Dream to organize memory. Auto-Dream does not wake the host. It checks for missed runs once the daemon is running. If Jev routing is enabled, message text and compact summaries of active task titles, goals, branches, and recent Leader snippets go to the configured System One endpoint.
- **Runtime limits.** The plugin does not download or install external binaries or packages at runtime. Optional host extensions add GenUI cards and an Explorer branch switcher. Without them, the feed uses Markdown and the branch switcher is hidden.
