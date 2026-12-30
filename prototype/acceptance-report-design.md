# 验收报告阅读与验收体验：诊断 + 方案

原型：`prototype/acceptance-report.html`（单文件，可切换案例 / 状态 / 改前改后 / 宽窄栏 / 暗色）。截图：`prototype/screenshots/acceptance-report-*.png`。

目标口径：缩短「理解上下文 → 拍板方案 → 验收交付」的人力时间。验收者打开节点详情后，**5 秒内知道结论，30 秒内能逐条核对证据并点通过/打回**。

---

## ① 现状问题诊断（逐条指向代码）

| # | 问题 | 位置 | 说明 |
|---|------|------|------|
| 1 | 目标 / 方案 / 前置节点同级灰字平铺 | `client/task-progress-map-view.tsx:352-365` | 三段都用 `detailSummary`/`bodyText` + `foregroundMuted`，无层级、无字重差。 |
| 2 | 方案不渲染 Markdown，字面 `\n2.` 不换行 | 同上 `:357-358` | `method` 直接 `<Text>{node.method}</Text>`。Agent 经 JSON 传参时常把换行写成字面 `\n`，而 `upsertNodeInputSchema.method` 只是 `string`（`shared/plan-contracts.ts:~189`），没人规范化。 |
| 3 | 「明确不做」埋在 method 末尾 | `server/plan-agent-tools.ts:79`（工具描述要求「明确不做什么（写入 method）」） | 契约上没有独立字段，前端无从突出。 |
| 4 | 方案预览 / 验收报告是两个灰框纯文本，无结论、无状态 | `task-progress-map-view.tsx:301-307, 385-411` | `panels` 只渲染 `summary` 文本 + 截图；`reportSummaryBox` 一律灰底。 |
| 5 | 验收条件和报告分离，无「预期 ↔ 证据」对照；`evidence` 只是条目下一行灰字 | `:413-473`（`evidenceLine`） | 数据其实已有 `criterion.evidence`（`submitReviewInputSchema` 要求每项提供），但视觉上不是对照表，没有状态标签（通过 / 待人工 / 未通过）。 |
| 6 | 截图单列竖铺，窄栏纵向极长 | `:405-407`，`ReportThumbnail` `:179-` | 每张图一整行，右栏 ~400px 下 4 张图占数屏。 |
| 7 | **`screenshot.caption` 已入库但几乎没用**：缩略图下有，列表里无关联；灯箱有 | `:199, 1121-1131` | 图注是 Agent 写的「该截图的简短说明」，但没有"这图证明哪条验收标准"。 |
| 8 | 灯箱只有一张图、点任意处关闭 | `:1121-1131` | 无左右切换、无计数、无关联条件、无方案预览对照；`onOpenLightbox(dataUrl, caption)` 只传单张。 |
| 9 | 无遗留问题的结构化位置 | `acceptanceReportSchema`（`plan-contracts.ts:34-37`）只有 `summary` + `screenshots` | 工具描述要求「report.summary 写结论和遗留问题」（`plan-agent-tools.ts:415`），全挤进一段话。 |
| 10 | 打回表单可用但闭环不可见 | `:477-546`、`DetailAction` | 打回成功只有一行 notice；没有"已打回 + 原因 + 附图数"的持久状态呈现；人工项逐条确认再点通过，步骤多。 |

确认：`caption`、`evidence`、`verifiedBy` **都已在契约和 Agent 工具里**，前端用得不充分（evidence 只作灰字，caption 只在缩略图下和灯箱）。所以大部分改进可纯前端完成。

---

## ② 设计取舍

**做什么（按验收者阅读顺序）**
1. **目标一句话（加粗）→ 方案（Markdown 渲染，可折叠）→「明确不做」琥珀虚线块 → 前置节点 chip**。目标最大字重，方案在浅底框里，明确不做用克制的琥珀色，不抢结论。
2. **一句话结论条置顶于对照区**：标题（headline）+ 三枚计数标签（N 通过 / N 待人工确认 / N 未通过）+「无遗留 / N 个遗留」+ 细进度条 + 原 summary 作为补充。颜色语义：绿 = 可放心、琥珀 = 需你动手、红 = 有问题。
3. **逐条对照表**：方案预期（验收条件）｜实际证据（evidence）｜结果（状态标签 + 📷图N 链接 + 人工项的「确认通过 / 未通过」）。点一行 → 下方截图网格只高亮关联图，其余变淡；点 📷 直接开灯箱。窄栏（<640px 容器宽）自动堆叠成卡片。
4. **遗留问题独立区**，没有也明示「✓ 无遗留」——让"没写"和"确实没有"可区分。
5. **截图 2~4 列网格 + 图注 + 关联条件号**，按条件筛选；方案预览图单独一小行。
6. **灯箱**：← → / Esc / 计数 `2 / 4` / 图注 / 关联的验收条件（带状态）/ 底部胶片条；对有对应预览的图提供「对照方案预览」左右并排（快捷键 C）。
7. **验收闭环**：粘底操作条。存在人工项时按钮为「确认并通过（含 N 条人工项）」一键搞定；有未通过/遗留时文案提示建议打回；人工项点「未通过」会自动预填打回原因。打回必填原因、可附图（⌘V / 选图），提交后顶部出现「已打回 · 原因 · 附图数」横幅；通过后「已归档 · 只读」。

**明确不做**
- 不做可编辑的验收报告、不做评论/批注系统（超出"验收闭环"）。
- 不做截图标注/圈画工具；原型里的红框是 Agent 自带图内标注。
- 不引入新依赖（Markdown 用 ~30 行子集渲染器，仅列表 / 粗体 / 行内代码 / 段落，不放 HTML，天然无 XSS 面）。
- 不改验收状态机、不改 `reviewGoalRpc` 语义。
- 不为"未通过"新增人工项三态字段：人工项「未通过」只是前端动作，直接转成打回草稿（现有 `reviewGoalRpc(approved=false, comment, images)` 已够）。

**为什么这么做**：用户的瓶颈是"读"，不是"点"。把结论、对照、状态前置，把截图从纵向流水账变成可定位的证据，才省时间。

---

## ③ 改造范围

### A. 纯前端（零契约变更，可先上线）
| 项 | 做法 | 文件 |
|---|---|---|
| 字面 `\n` 规范化 | `text.replace(/\\n/g, "\n")`；并把 `。2. ` 这类行内编号拆成列表 | 新 `client/report-text.ts` |
| 轻量 Markdown 渲染 | 有序 / 无序列表、`**粗**`、`` `code` ``、段落；返回 RN `<Text>` 节点（不用 dangerouslySetInnerHTML） | 同上 + `NodeDetail` |
| 旧数据「明确不做」抽取 | 对 `method` 按 `明确不做[:：]` 切分，条目按 `，(?=不)` 拆；抽不出保持原文 | 同上 |
| 目标/方案/不做/前置 层级 | 重排 `detailHero` | `NodeDetail` `:352-365` |
| 结论条 | 由 `criteria` 统计 + `report.summary` 首句（或首行）作 headline | 新 `VerdictBanner` |
| 对照表 | 把 `:413-473` 验收条件改为 3 列（窄栏堆叠），状态标签 | 新 `CriteriaTable` |
| 截图网格 + 筛选 + 点击条目定位 | 替换 `ReportThumbnail` 单列 | 新 `ShotGrid` |
| 灯箱 | `Modal` 内加左右切换 / 键盘 / 计数 / 图注 / 胶片条；`OpenLightbox` 改为传 `{items, index}`（需把各 shot 的 dataUrl 预取或在灯箱里 `useQuery`） | `:1121` 附近，新 `Lightbox` |
| 一键「确认并通过」 | 先批量 `onToggle` 人工项，再 `onReview(true)`；或服务端接受 | `NodeDetail` |
| 打回后横幅 | 本地 state + 节点 `failureReason` 回显 | `NodeDetail` |
| 无遗留 / 遗留降级 | 无结构字段时：从 summary 中匹配「遗留」段落尽力展示，否则显示"未单独说明遗留" | `VerdictBanner` |

**旧数据降级**（原型「旧数据兼容」状态已演示）：summary 纯文本保留；无 caption 显示「（未写图注）」；无 `criterionIds` → 不做筛选/定位，截图平铺；无 evidence 显示「未提供证据（旧数据）」；仅在能推断时给「无遗留」并标注是推断。

工作量：前端约 **3–4 人日**（含测试：Markdown/规范化纯函数单测、`tests/` 里已有 NodeDetail 相关测试需补）。

### B. 最小契约升级（建议做，均向后兼容、全部 optional/default）
| 字段 | 必须? | 理由 | 兼容方式 | 影响文件 |
|---|---|---|---|---|
| `reportScreenshot.criterionIds: string[]`（`.default([])`），预览图同样 | **建议（核心价值）** | 把截图绑定到验收条件，才能"点条目定位图 / 灯箱显示关联条件 / 预览↔实际配对"；纯前端只能靠 caption 猜 | 缺省空数组，UI 退化为平铺；`submitReviewInputSchema.report.screenshots[].criterionIds` 校验 id 存在于该节点条件（未知 id 丢弃并 warning，不 hard fail） | `shared/plan-contracts.ts`、`server/plan-store.ts`（写入/校验 `ReviewGap`）、`plan-agent-tools.ts`（工具 zod + 描述） |
| `report.leftovers: string[]`（`.default([])`） | 建议 | 遗留问题结构化后才能区分"没写"与"确实没有"，且可后续转任务 | 缺省 `[]` + 旧数据按摘要推断；工具描述改为"遗留写 leftovers，summary 只写结论"；`submitReview` 无校验强制 | 同上三处 |
| `report.headline: string`（≤60 字，可选） | 可选 | 一句话结论的稳定来源，避免靠"首句"启发式 | 缺省 → 取 summary 首句；工具描述提示填写 | 同上 |
| `node.notDoing: string[]`（`.default([])`） | 可选（有前端启发式兜底） | 「明确不做」结构化，避免正则误拆 | 缺省 `[]`；`upsertNodeInputSchema` / `createDeliveryInputSchema` 增加 optional；工具描述把"明确不做（写入 method）"改成"写入 notDoing"；旧数据走前端抽取 | 同上 + `plan-agent-tools.ts:79,218` 描述 |
| `method` 工具描述：要求 Markdown + 真实换行 | 是（零成本） | 从源头减少 `\n` 字面量 | 仅文案 | `plan-agent-tools.ts:79,218` |
| `acceptanceCriterion.evidence` 保持不变 | — | 已够用 | — | — |

不建议改：`verifiedBy`/`passed` 保持布尔；人工项「未通过」不入库（走打回）。

工作量：契约 + store + 工具描述 + 单测约 **1.5–2 人日**。

---

## ④ 实施拆分（可并行）

1. **路径 1（前端 A，无依赖，先做）**：`report-text.ts`（规范化 + Markdown + 旧数据抽取）+ 单测 → `NodeDetail` 层级重排 + 结论条 + 对照表。
2. **路径 2（前端 A，独立组件）**：`ShotGrid` + `Lightbox`（左右/键盘/胶片条/对照模式）。先用 caption 平铺，等契约到位再接 `criterionIds`。
3. **路径 3（契约 B，独立于前端）**：`plan-contracts.ts` + `plan-store.ts` + `plan-agent-tools.ts`（`criterionIds`、`leftovers`、`headline`、`notDoing`、`method` Markdown 说明）+ 测试。
4. **汇合**：路径 1/2 接入新字段（读取处加 `?? []` 即可），补 E2E 截图验证（1440 / 1024 / 窄栏）。

推荐顺序：先并行 1+2+3；路径 1 单独上线已解决截图里 80% 的痛点（文字墙、`\n`、结论、对照、状态）。
