# Task Workbench & Secretary v2.5.0

Task Workbench & Secretary adds a task sidebar, a Progress Map and a three-column Secretary workbench to Paseo.

## Working with tasks

- **Sidebar and Secretary.** The sidebar groups root workspaces into Pending, In Progress, Paused and Completed. Child worktrees and background helpers stay out of the root list. In Secretary’s right pane, right-click a task to rename it in place or change its status. Both views stay in sync. Archiving requires a second confirmation.
- **Adjustable columns.** Today and Memos sit on the left, conversations in the center, and the map and Leaders on the right. Drag either divider to resize a pane. The web client saves widths in `localStorage`. Double-click a divider to restore that side’s default. On narrow screens, swipe between pages.
- **Leader reports.** Scroll between reports to follow their maps. Use the footer to mark a message read or unread, or choose **原现场 →** to return to the original conversation. Type `@Leader` to send a direct message. Outside text inputs, use `⌘⌥↑/↓` or `k/j` to move between cards.
- **Inline content.** Secretary can display forms, tables, trees and interactive choices. On web surfaces, fenced `app` blocks render in two nested sandboxed iframes. Content security policies block external requests. Previews inherit light or dark theme colors, adjust their height and let you switch to source. Native clients show the code.
- **Shared memos.** Secretary, Leaders and Workers share a Markdown editor with live preview, checklists and image paste. Use **→ Today** to link a checklist item. Completing the Today item updates the source note. Approval also completes linked work when every delivery in the workspace has been accepted.

## Deliveries and review

A four-sentence Leader protocol covers delegating work to Workers, agreeing on the goal and acceptance criteria, linking follow-ups and submitting evidence. A Leader can start another delivery with `task_map_create_delivery` while earlier work awaits review. Each entry in `deliveries[]` has its own graph. A follow-up links to its parent via `parentDeliveryId`. Older maps open as a single delivery with their dependencies, evidence and acceptance history intact. A legacy pending report without a review ID needs a fresh submission.

Independent deliveries appear in horizontal lanes. The first follow-up continues below its parent, and additional branches get their own labeled lanes. Long titles wrap. One or a few lanes expand to fill the panel. Open **✓ 已验收 (N)** at the top right to inspect fully accepted chains and their reports.

Only `task_map_submit_review` opens review. All paths must be complete, all automatic checks must pass with evidence, every manual item needs evidence for the user, and the report needs a summary plus valid local files for any screenshots. The Leader receives a list of missing items if submission fails. Path verification, checkbox changes and status edits cannot submit or approve a goal. Approval checks the current review ID and automatic results, then confirms only the manual items.

To request changes, paste images with `⌘V` in the feedback field. Preview or remove them before confirming. The server checks the format and dimensions, saves private local copies, then forwards the images, local file paths and comments to the submitting Leader. PNG, JPEG, WebP and GIF are supported, up to four images, 3 MiB each and 6 MiB combined. If delivery cannot be confirmed, the map displays a warning and keeps the feedback.

## Setup

- Requires Paseo 0.18.2 or later. Managed Git installations use npm on the daemon host to prepare locked dependencies. Choose **Task View** in the sidebar selector and configure Workers in **Agent Profiles**.
- Shortcuts use macOS notation. Press `⌘M` to switch between Secretary and your last task workspace or `⌘⇧M` to add a Today item. The Command Center also provides access.
- Optional Jev routing can be configured in the status strip above the composer. Secretary and direct messages work without a routing account.

## Data access and limits

- **Local data.** The plugin stores plans, review attachments, Today items, Markdown memos, personal memory, read markers, routing receipts and feed snapshots in its local data directory. Web pane widths stay in browser storage. Approved delivery history is read-only. A fresh submission clears the previous rejection’s image references from the goal. The files remain on the host.
- **Agent access.** Secretary can dispatch foreground Leaders, read recent messages and task plans, and manage Today and memos on a Leader’s behalf. Agent providers receive prompts, attachments, tool inputs and results during runs. This can include feedback images, notes, task summaries and recent conversation excerpts. Optional Jev routing sends message text and compact task context to the configured endpoint.
- **Memory.** Secretary looks up memory on demand. An hourly local comparison runs a background update only for meaningful task or map changes. Use the memory drawer to edit topics or run Dream. Daily organization defaults to 03:00 host time and catches up once after a missed run. Schedules do not wake the host. Older sessions can retain their original memory snapshot.
- **Host support.** The plugin does not install software at runtime. The built-in renderer handles supported form blocks when the host has no rich-message renderer. Automatic Memos tab placement and branch switching depend on the host. Open Memos from the Command Center if needed.
