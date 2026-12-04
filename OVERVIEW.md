Task Workbench & Secretary turns Paseo into a task-centric multi-agent workbench with three coordinated surfaces: a bucketed task sidebar, a goal-driven Progress Map panel, and a full-screen Secretary command center.

## What it does

- **Task sidebar view**: Groups root workspaces into Pending, In Progress, Paused, and Completed buckets with inline rename, pause/resume, complete/restore, and archive actions. Child worktrees and background helper agents stay out of the top-level list.
- **Goal-driven Progress Map**: Adds a Progress Map workspace panel and injects `task_map_*` tools into foreground Leader sessions. Path nodes auto-verify when automated checks pass; the single Goal node enters human review with an acceptance report and verified local screenshots.
- **Full-screen Secretary screen (`⌘M`)**: Provides a unified chronological feed combining Leader notifications, a dedicated hidden background Secretary agent, personal agenda items with one-click Leader dispatch, and a split-view Progress Map pane on wide displays. Pressing `⌘M` toggles between the Secretary screen and the last active task workspace.
- **Optional Jev policy routing**: When configured with a System One API key, natural-language replies in the Secretary composer are scored by a low-latency choice router. High-confidence matches route directly to the target Leader; ambiguous or general messages fall back to the Secretary agent.

## How it works

The plugin registers a sidebar view, a workspace panel, a full-page screen, a sidebar header item, Command Center commands, plugin RPCs/subscriptions, and an `agent.open.before` hook.

- Foreground root-workspace sessions receive the Leader coordination protocol (including your configured Paseo Agent Profiles) and `task_map_*` tools.
- The dedicated background Secretary agent (labeled `paseo.role=secretary`) receives only Secretary tools for managing your agenda, inspecting active task summaries, replying to Leaders, and creating task workspaces.
- Leader notifications remain persisted locally across refreshes and automatically fold into single-line read strips once marked read, replied to in the Secretary screen, replied to directly in the original workspace, or reviewed via the Goal acceptance flow.

## Setup

- **Requirements**: Paseo `>= 0.18.2`.
- **Switch sidebar view**: Select **Task View** (`任务视图`) in Paseo's sidebar view selector to use the bucketed task list.
- **Worker profiles**: Configure your preferred Worker models in Paseo's built-in **Agent Profiles**; Leader sessions automatically read those profiles.
- **Optional Jev policy router**: Set `TYPESAFE_API_KEY` (and optionally `TYPESAFE_ENDPOINT`) in the daemon environment, or click the Jev status strip above the Secretary composer to save an API key and endpoint locally. Without a Jev key, all non-quoted messages go directly to the Secretary agent.

## Data access, storage, and limitations

- **Local storage**: Task plans, personal agenda items, read markers, routing receipts, archived feed snapshots, and optional Jev configuration (saved with `0600` permissions) are stored under `~/.paseo/plugin-data/paseo-task-view/`.
- **External data flow**: Prompts, tool inputs, and tool results are sent to the configured Paseo agent providers. When Jev policy routing is enabled, your message text together with compact summaries of active task titles, goals, branches, and recent Leader snippets are sent to the configured System One endpoint.
- **No background downloads**: The plugin does not download or install external binaries or packages at runtime.
- **Vanilla host compatibility**: All core surfaces work on stock Paseo `>= 0.18.2`. Optional host extensions for rendering GenUI cards inside the Secretary feed and switching child worktree branches from the Explorer toolbar degrade gracefully when not present on the host.
