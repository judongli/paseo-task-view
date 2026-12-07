# v2.0.0 — Secretary v2 Workbench

Task Workbench & Secretary adds a bucketed task sidebar, a goal-driven Progress Map, and a full-screen ✦ Secretary workbench to Paseo.

## What it does

- **Task sidebar.** Groups root workspaces into Pending, In Progress, Paused, and Completed. Rename, pause, resume, complete, restore, or archive tasks in place. Child worktrees and background helpers stay out of the top-level list.
- **Three-column Secretary workbench.** The left column holds Today and Memos. The center offers a native-style conversation, direct `@Leader` messaging, `⌘V` image paste, and Model, Thinking, and Mode popovers. The right shows the unified Progress Map and active Leaders. Use `⌘M` to toggle between Secretary and the last task workspace, or `⌘⇧M` to open Today and focus quick add.
- **Shared Markdown memory.** A Typora- and Obsidian-style Live Preview renders bold, italic, inline code, lists, images, and checkboxes in place. The editor has a single-row icon-only toolbar and `⌘V` image paste. Use **→ Today** to turn a note into a task. A completion plays a 550 ms confetti animation and updates the `✓ N` daily counter. Completing a linked task or approving its Goal marks the source checklist item `- [x]`.
- **Unified Progress Map.** Secretary and Leader workspaces use the same map for node details, acceptance reports, a screenshot lightbox, and Goal approval or requests for changes. Active Leaders show a live Worker count and up to seven unevenly spaced satellites moving at different speeds in both directions.
- **Mobile layout.** Below 900 px, three touch-driven pages snap into place without a tab bar. Swipe between Today/Memos, conversation, and Progress Map. The composer reflows so its controls do not overlap.

## How it works

- Foreground root-workspace Leaders receive a coordination protocol that reads your Paseo Agent Profiles, plus `task_map_*` tools. Path nodes can verify automatically when checks pass. The single Goal node goes to human review with an acceptance report and any attached local screenshots.
- A dedicated background Secretary agent can manage Today and Memos, summarize active tasks, reply to Leaders, and create task workspaces. Leader notifications persist across refreshes and fold into expandable one-line summaries after they are read, answered, or resolved through Goal review.
- Explicit `@Leader` messages go directly to the selected Leader. Optional Jev policy routing can route unaddressed messages to a high-confidence Leader match. Other messages go to the Secretary agent.

## Setup

- **Requirements.** Paseo `>= 0.18.2`. The listed keyboard shortcuts use macOS notation. The Command Center and sidebar also provide access.
- **Task sidebar.** Select **Task View** (`任务视图`) in Paseo’s sidebar view selector.
- **Worker profiles.** Configure preferred Worker models in Paseo’s **Agent Profiles**.
- **Optional Jev routing.** Set `TYPESAFE_API_KEY` and optionally `TYPESAFE_ENDPOINT` in the daemon environment, or use the Jev status strip above the composer to save settings locally. No routing key is needed to use Secretary or direct messaging.

## Data access, storage, and limitations

- **Local storage.** Shared notes are real `.md` files in `~/.paseo/plugin-data/paseo-task-view/memos/`. Task plans, Today items, read markers, routing receipts, archived feed snapshots, and optional Jev configuration are also stored under the plugin’s data directory. Local Jev configuration uses `0600` permissions.
- **External data flow.** Prompts, attachments, tool inputs, and tool results go to the configured Paseo agent providers as part of agent runs. This can include memo content when the Secretary reads it for a request. If Jev routing is enabled, message text and compact summaries of active task titles, goals, branches, and recent Leader snippets go to the configured System One endpoint.
- **Runtime limits.** The plugin does not download or install external binaries or packages at runtime. Optional host extensions add GenUI cards and an Explorer branch switcher. Without them, the feed uses Markdown and the branch switcher is hidden.
