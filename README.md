# Task Workbench & Secretary (`paseo-task-view`)

A Paseo plugin with a task-centric sidebar and a three-column ✦ Secretary workbench for today’s tasks, shared notes, conversations, and Leader progress.

![Secretary v2 Workbench with fictional tasks and notes](./assets/screenshot.png)

Illustrative workbench preview from v2.0.0, rendered with fictional demo data.

## v2.5.0 highlights

1. **Multiple deliveries in one Leader chat.** Start a new request while another awaits review. Each entry in `deliveries[]` owns its goal, paths and evidence. Link a follow-up with `parentDeliveryId`. Older maps open as one delivery with their original graph and history intact.
2. **Explicit review.** A four-sentence Leader protocol covers delegation, alignment, follow-ups and submission. Only `task_map_submit_review` opens review. It checks every path, automatic result, manual preview and report. Only the user can approve the current submission.
3. **Progress Map lanes.** Independent deliveries sit side by side. A follow-up continues below its parent. Titles wrap, and one or a few lanes fill the panel. Open **✓ 已验收 (N)** at the top right for fully accepted chains.
4. **Visual feedback.** Paste with `⌘V` in the request-changes field, preview the images and confirm. The server validates the files, saves private local copies and forwards the images with your comments to the submitting Leader.
5. **Right-click task actions.** Right-click a task in Secretary’s right pane to rename it in place or sync its status with the sidebar. Archiving requires a second confirmation.
6. **Leader report footer.** Mark a report read or unread, or use **原现场 →** to reopen the original conversation, at the end of the message.
7. **Inline apps.** Secretary previews fenced `app` blocks in two nested sandboxed frames on web surfaces. A content security policy blocks external requests. Previews inherit light or dark theme colors, resize to fit and offer a source view.
8. **Resizable workbench.** Drag either column divider. The web client remembers widths in `localStorage`. Double-click a divider to reset just that side.

## v2.5.0 中文速览

1. **同一对话，多次交付。** 上一份交付还在待验收时就能开新需求。`deliveries[]` 中每份交付独立保存目标、路径与证据，后续迭代通过 `parentDeliveryId` 关联。旧单图整体保留为一份交付，原有依赖和历史可查。
2. **明确提审。** 四句 Leader 协议涵盖分工、立项对齐、迭代与提审。只有 `task_map_submit_review` 能发起验收。服务端逐项核对路径、自动验证、人工评审材料和报告，最终由用户确认当前版本。
3. **多列进展图。** 独立交付横向并列，延续迭代沿父交付向下排列。标题完整换行，单列或少量泳道自适应铺满。右上角「✓ 已验收 (N)」收纳整条已验收的交付链。
4. **打回可贴图。** 在打回意见框按 `⌘V` 粘贴图片，预览后确认。服务端校验图片并以受限权限保存到本地，将原图和意见一起发给提审的 Leader。
5. **右键管理任务。** 在秘书右栏右键任务可原地改名或切换状态，变更同步到任务侧边栏。归档需要二次确认。
6. **汇报底栏。** 读完 Leader 消息后，可在末尾标记已读或未读，也可点「原现场 →」回到原对话。
7. **内嵌交互应用。** 秘书在网页端用双层沙箱框架展示 `app` 代码块，通过内容安全策略阻止外网请求。预览跟随浅色或深色主题、自动调整高度，并可切换查看源码。
8. **三栏宽度可调。** 拖动任一分隔线调宽，网页端通过 `localStorage` 记住宽度。双击分隔线可单独恢复该侧默认值。

## Review rules / 验收规则

| Check | Requirement | 提审要求 |
| --- | --- | --- |
| Paths | Every path is done. | 所有路径均已完成。 |
| Automatic checks | Every check passes with evidence. | 自动项全部通过且有证据。 |
| Manual review | Every item has evidence for the user to assess. | 人工项逐条附上可供判断的材料，等待用户决定。 |
| Report | A summary is required. Any attached screenshot must exist on the host. | 摘要必填，附带的截图必须在主机上真实存在。 |

`task_map_verify_node` handles paths only. Checkboxes and direct status edits cannot submit or approve goals. Approval checks the current `reviewId`, rechecks automatic results and confirms only manual items.

`task_map_verify_node` 仅验证路径。勾选条件或直接改状态均无法代替提审或验收。通过时校验当前 `reviewId`、复核自动项，只确认人工项。

See [Overview](./OVERVIEW.md) or [中文说明](./OVERVIEW.zh-CN.md) for shortcuts, setup, storage and data sharing.

## Install

Requires Paseo 0.18.2 or later. Managed Git installation uses npm on the daemon host to prepare locked runtime dependencies.

### Option 1: From the Paseo Plugin Registry

Installs the registry’s currently approved version, which may be older than v2.5.0.

```bash
paseo plugin add judongli/task-view
```

### Option 2: Direct GitHub install (pin v2.5.0)

```bash
paseo plugin add github:judongli/paseo-task-view --ref v2.5.0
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
