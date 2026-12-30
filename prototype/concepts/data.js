// Shared sample data for every concept prototype. Same facts, different forms.
// state: ask = waiting on the boss's decision, review = waiting on acceptance,
//        run = working, idle = stalled. steps: d done, c current, w waiting on boss, t todo.
window.BOARD_DATA = {
  boss: "老板",
  lastVisit: "2 小时前",
  sinceLastVisit: { stepsDone: 6, newAsks: 2, merged: 1 },
  leaders: [
    {
      id: "lark", state: "ask", name: "飞书周报同步", project: "协作工具", thing: "每周五自动发周报到飞书",
      steps: ["汇总本周已验收的事:d", "确定发送目标群:w", "定时任务上线并试发:t"], updatedMin: 12,
      ask: { q: "周报发到哪个群？", why: "内容已经能生成，就差目标群。",
        options: [{ label: "产品周会群", hint: "老板和产品都在", recommended: true }, { label: "研发大群", hint: "人多，可能被刷掉" }, { label: "先只发给我", hint: "试跑两周再说" }] },
      thread: [
        { who: "leader", at: "10:42", text: "周报内容已经能自动汇总，样例 7 条见进展图。" },
        { who: "leader", at: "10:43", text: "周报发到哪个群？建议产品周会群。" },
      ],
    },
    {
      id: "e2e", state: "ask", name: "e2e 用例欠债补全", project: "质量", thing: "1.2、1.3 飞书导图验收",
      steps: ["筛选清单定稿:d", "Worktree 隔离执行:d", "Agent 执行过程展示:d", "3 个预期问题处理:w", "代码审查与修复:c", "1.2 复跑:c", "1.3 复跑:t", "汇总报告:t", "提审:t"], updatedMin: 3,
      ask: { q: "3 个预期问题要不要一并修？", why: "1.3 Q01 修了会多半天，不修会留一处已知失败。",
        options: [{ label: "一并修", hint: "多半天，交付干净", recommended: true }, { label: "只修 Q01，其它记账" }, { label: "都不修，先交付" }] },
      thread: [
        { who: "leader", at: "11:50", text: "Skill 改 3 处已完成，1.1 已退回返工。" },
        { who: "leader", at: "11:54", text: "3 个预期问题要不要一并修？" },
      ],
    },
    {
      id: "flip", state: "review", name: "秘书卡片横滑", project: "Paseo 插件", thing: "卡片横滑切换进展图",
      steps: ["手势判定写好并测过:d", "卡片能翻面:d", "翻面后保持阅读位置:d", "原型与真机截图:d"], updatedMin: 180,
      review: { conclusion: "4 步全部完成：点圆点或横滑都能翻到进展图", shots: ["横滑翻面", "翻回不跳"], criteria: { passed: 3, total: 3 } },
      thread: [{ who: "leader", at: "09:10", text: "4 步都做完了，已提交验收。" }],
    },
    {
      id: "group", state: "review", name: "任务分组改造", project: "Paseo 插件", thing: "「优先处理」改成「Leader 自主执行」",
      steps: ["worktree 改好并测试:d", "合入 main:d", "实机截图:d"], updatedMin: 900,
      review: { conclusion: "分组已改名并挪到「处理中」下面，已合入 main", shots: ["侧栏分组", "秘书页分组", "右键菜单"], criteria: { passed: 2, total: 4 } },
      thread: [{ who: "leader", at: "昨天", text: "已合入 main，测试全过，截图已补。" }],
    },
    {
      id: "cdn", state: "run", name: "官网下载与 CDN", project: "发布", thing: "IDE / CLI 安装包发布", activity: "Worker 正在上传 CDN 凭证",
      steps: ["上传凭证配好:d", "三个仓库改动:d", "前端对接:d", "审查修复:d", "MR 合入:d", "发布 v1.10:d", "自动更新:c", "回归验证:c"], updatedMin: 1,
      thread: [{ who: "leader", at: "11:30", text: "!267 进 release/v1.10.0，!268 进 dev，正在接自动更新。" }],
    },
    {
      id: "memo", state: "run", name: "备忘双链", project: "Paseo 插件", thing: "[[双链]] 跳转", activity: "Worker 跑测试中",
      steps: ["双链解析器与测试:d", "编辑器里渲染可点:c", "反向链接列表:t", "截图提审:t"], updatedMin: 5,
      thread: [{ who: "leader", at: "11:20", text: "解析器 18 条用例通过，正在接编辑器。" }],
    },
    {
      id: "rel", state: "idle", name: "v2.6 发版", project: "发布", thing: "发布 v2.6.0", dependsOn: ["flip", "group", "memo"],
      steps: ["汇总变更日志:t", "打 tag 发布:t"], updatedMin: 2880, idleReason: "在等前面几件验收",
      thread: [{ who: "leader", at: "前天", text: "等横滑、分组、双链验收后再发。" }],
    },
    {
      id: "doc", state: "idle", name: "AI 工作流分享文档", project: "协作工具", thing: "Orca → Warpgorge",
      steps: ["大纲:d", "初稿:d", "配图:t"], updatedMin: 1440, idleReason: "无人等待，可能卡住了",
      thread: [{ who: "leader", at: "昨天", text: "初稿写完了。" }],
    },
  ],
  // What happened while the boss was away, newest first.
  events: [
    { at: "11:54", leader: "e2e", kind: "ask", text: "问你：3 个预期问题要不要一并修？" },
    { at: "11:30", leader: "cdn", kind: "progress", text: "两个 MR 合入，v1.10 发布" },
    { at: "11:20", leader: "memo", kind: "progress", text: "解析器 18 条用例通过" },
    { at: "10:43", leader: "lark", kind: "ask", text: "问你：周报发到哪个群？" },
    { at: "09:10", leader: "flip", kind: "review", text: "提交验收" },
  ],
};
