// Only the Paseo host is replaced. The screen and the data hook run unchanged.
import React, { useEffect, useMemo, useRef } from "react";
import { ActivityIndicator, FlatList, Pressable, ScrollView, Text, TextInput, View } from "react-native";
// The SDK projection keeps the host's grouping and reference identity semantics.
import { createCollectionQuery } from "../../node_modules/@getpaseo/plugin/dist/client/query.js";

export { FlatList, ScrollView, TextInput };
export const defineRpc = rpc => rpc;
export const defineSubscription = definition => definition;
export const defineSettings = definition => definition;

// ─── Host UI Primitives (@getpaseo/plugin/client/ui) ─────────────────────────
function renderInline(text, keyPrefix) {
  const parts = [];
  const tokenRe = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)]+\))/g;
  let last = 0;
  let match;
  let idx = 0;
  while ((match = tokenRe.exec(text)) !== null) {
    if (match.index > last) parts.push(text.slice(last, match.index));
    const tok = match[0];
    if (tok.startsWith("**")) {
      parts.push(<Text key={`${keyPrefix}-b-${idx++}`} style={{ fontWeight: "700" }}>{tok.slice(2, -2)}</Text>);
    } else if (tok.startsWith("`")) {
      parts.push(
        <Text key={`${keyPrefix}-c-${idx++}`} style={{ fontFamily: "monospace", backgroundColor: "#0000000d", paddingHorizontal: 4, borderRadius: 4 }}>
          {tok.slice(1, -1)}
        </Text>,
      );
    } else if (tok.startsWith("[")) {
      const m = tok.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
      if (m) {
        parts.push(<Text key={`${keyPrefix}-l-${idx++}`} style={{ textDecorationLine: "underline", color: "#006c64" }}>{m[1]}</Text>);
      } else {
        parts.push(tok);
      }
    }
    last = match.index + tok.length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts.length ? parts : text;
}

export function Markdown({ children }) {
  const raw = typeof children === "string" ? children : String(children ?? "");
  const lines = raw.split(/\r?\n/);
  const blocks = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    if (line.trim().startsWith("```")) {
      const codeLines = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith("```")) {
        codeLines.push(lines[i]);
        i++;
      }
      i++;
      blocks.push(
        <View key={`code-${i}`} style={{ backgroundColor: "#f3efe6", borderRadius: 6, padding: 8, marginVertical: 4 }}>
          <Text selectable style={{ fontFamily: "monospace", fontSize: 12, lineHeight: 18, color: "#2c221b" }}>{codeLines.join("\n")}</Text>
        </View>,
      );
      continue;
    }
    const heading = line.match(/^(#{1,3})\s+(.+)$/);
    if (heading) {
      const level = heading[1].length;
      blocks.push(
        <Text key={`h-${i}`} selectable style={{ fontSize: level === 1 ? 16 : level === 2 ? 15 : 14, fontWeight: "700", lineHeight: 22, marginTop: 4, marginBottom: 2 }}>
          {renderInline(heading[2], `h-${i}`)}
        </Text>,
      );
      i++;
      continue;
    }
    const bullet = line.match(/^\s*([-*]|\d+\.)\s+(.+)$/);
    if (bullet) {
      blocks.push(
        <Text key={`li-${i}`} selectable style={{ fontSize: 13.5, lineHeight: 20, paddingLeft: 8 }}>
          {bullet[1] === "-" || bullet[1] === "*" ? "• " : `${bullet[1]} `}
          {renderInline(bullet[2], `li-${i}`)}
        </Text>,
      );
      i++;
      continue;
    }
    blocks.push(
      <Text key={`p-${i}`} selectable style={{ fontSize: 13.5, lineHeight: 20 }}>
        {renderInline(line, `p-${i}`)}
      </Text>,
    );
    i++;
  }
  if (!blocks.length) return null;
  if (blocks.length === 1) return blocks[0];
  return <View style={{ gap: 4 }}>{blocks}</View>;
}

const ICON_GLYPHS = {
  x: "×", close: "×", check: "✓", plus: "+", trash: "⌫", "trash-2": "⌫",
  edit: "✎", "pencil": "✎", search: "⌕", refresh: "↻", "refresh-cw": "↻",
  sparkles: "✦", brain: "🧠", settings: "⚙", sliders: "⚙", "chevron-down": "▾",
  "chevron-up": "▴", "chevron-right": "›", "chevron-left": "‹", calendar: "📅",
  clock: "◷", file: "▤", "file-text": "▤", folder: "📁", send: "↑",
  "arrow-up": "↑", "arrow-right": "→", "arrow-left": "←", copy: "❐",
  "external-link": "↗", info: "ℹ", "alert-circle": "!", "alert-triangle": "⚠",
};

export function Icon({ name, size = 14, color = "currentColor" }) {
  const glyph = ICON_GLYPHS[name] ?? "•";
  return <Text style={{ fontSize: size, lineHeight: Math.round(size * 1.2), color }}>{glyph}</Text>;
}

export function useToast() {
  return useMemo(() => ({
    show: () => {},
    error: () => {},
  }), []);
}

export function Modal({ title, open, onOpenChange, children }) {
  if (!open) return null;
  return (
    <View style={{
      position: "fixed", top: 0, left: 0, right: 0, bottom: 0, zIndex: 999,
      backgroundColor: "rgba(32, 22, 14, 0.45)", alignItems: "center", justifyContent: "center", padding: 16,
    }}>
      <View style={{
        width: "100%", maxWidth: 640, maxHeight: "88%", backgroundColor: "#fff8e6",
        borderRadius: 12, borderWidth: 2, borderColor: "#744023", overflow: "hidden",
      }}>
        <View style={{
          flexDirection: "row", alignItems: "center", justifyContent: "space-between",
          paddingHorizontal: 14, paddingVertical: 10, borderBottomWidth: 1, borderColor: "#d9c8ab",
        }}>
          <Text style={{ fontSize: 14, fontWeight: "700", color: "#2d1f14" }}>{title}</Text>
          <Pressable accessibilityRole="button" accessibilityLabel="关闭" onPress={() => onOpenChange?.(false)}>
            <Text style={{ fontSize: 18, color: "#6d5742" }}>×</Text>
          </Pressable>
        </View>
        {children}
      </View>
    </View>
  );
}
Modal.Content = function ModalContent({ children, style, contentContainerStyle, scrollable = true }) {
  if (!scrollable) return <View style={[{ flex: 1 }, style]}>{children}</View>;
  return <ScrollView style={[{ flex: 1 }, style]} contentContainerStyle={[{ padding: 16, gap: 12 }, contentContainerStyle]}>{children}</ScrollView>;
};

export function Loading() {
  return <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}><ActivityIndicator color="#006c64" /></View>;
}
export function ExternalLink({ children, testID }) {
  return <Text testID={testID} style={{ color: "#006c64", textDecorationLine: "underline" }}>{children}</Text>;
}
export function StreamedText({ text, style, ...rest }) {
  return <Text style={style} {...rest}>{text}</Text>;
}
export async function copyText(text) {
  try { await navigator.clipboard?.writeText?.(text); } catch {}
}
export async function openExternalUrl() {}
export function useHosts() {
  return useMemo(() => [{ serverId: "preview", label: "Preview", status: "online" }], []);
}
export function useSettings() {
  return useMemo(() => ({ value: {}, setValue: async () => {}, loading: false }), []);
}
const scenario = new URLSearchParams(location.search).get("scenario");
const examples = [
  ["小林", "办公室实时讲解", "准备材料", "调整朗读节奏", "声音与画面同步", "试听反馈"],
  ["阿遥", "多人任务协作", "分配任务", "同步团队进度", "状态更新及时", "汇总成果"],
  ["小雨", "工作台改版", "确认布局", "优化横向滚动", "切换保留草稿", "窄屏测试"],
  ["辰辰", "消息提醒", "整理消息", "合并重复提醒", "同一件事只提醒一次", "检查遗漏"],
];
if (scenario === "thirty") examples.push(
  ["青禾", "跨组联调", "整理接口", "联调分工数据", "成员信息一致", "回归测试"],
  ["阿文", "历史记录", "确认字段", "补全操作记录", "可按日期查找", "核对时区"],
  ["夏夏", "搜索体验", "收集反馈", "优化结果排序", "首屏命中目标", "收集样例"],
  ["墨墨", "快捷操作", "梳理菜单", "配置快捷键", "无按键冲突", "更新帮助"],
  ["一帆", "离线草稿", "复现断网", "保存本地草稿", "重连保留内容", "测试恢复"],
  ["小满", "主题配色", "确定色板", "调整暗色对比度", "文字清晰可读", "核对各端"],
);
const teams = examples.map(([name, title, previous, current, acceptance, next], i) => ({
  id: String(i), name, title, previous, current, acceptance, next, active: i !== 2,
  workers: [
    { id: i + "-a", name: "开发", active: i !== 3, task: current },
    { id: i + "-b", name: "测试", active: i === 1, task: acceptance },
  ],
}));
const meeting = {
  leader: teams[0], busy: false,
  entries: [
    ...Array.from({ length: 12 }, (_, i) => ({
      role: i % 2 ? "leader" : "user", name: i % 2 ? "小林" : "我", id: String(i),
      text: [
        "先从哪里开始？", "先整理讲解材料，再安排试听。", "讲解中可以插话吗？", "可以。输入问题时会暂停讲解。",
        "验收时关注什么？", "对照材料，确认声音和画面是否同步。", "怎么回看上一段？", "可以用下面的上一段按钮。",
        "可以改变语速吗？", "可以在讲解栏调整倍速。", "请展示讲解计划。", "好的，我们分三段来看。",
      ][i],
    })),
    {
      role: "leader", name: "小林", id: "lecture", text: "目前在调整朗读节奏。",
      action: {
        kind: "show", title: "办公室实时讲解",
        markdown: "# 办公室实时讲解\n## 准备材料\n按主题梳理讲稿，标出每段的重点。\n## 调整朗读节奏\n根据讲稿长短调整语速，确保声音与画面同步。\n## 试听反馈\n邀请团队成员试用并记录反馈。",
        steps: [
          { text: "首先，准备每个主题的讲稿。", anchor: "准备材料" },
          { text: "接下来调整朗读节奏，确保画面和声音同步。", anchor: "调整朗读节奏" },
          { text: "最后收集试听反馈。", anchor: "试听反馈" },
        ],
      },
    },
  ],
};
if (scenario === "one") teams.splice(1);
if (scenario === "two") teams.splice(2);
if (scenario === "many") {
  teams.push({ ...teams[0], id: "extra", title: "跨组联调", workers: [
    { id: "extra", name: "小林", active: true, task: "对齐口径" },
    { id: "gone", name: "Worker", active: false, unavailable: "missing", task: "检查日志" },
    { id: "pending", name: "待分配", active: false, unavailable: "unassigned", task: "复核" },
  ] });
}
if (scenario === "edge") {
  teams[0].name = "长任务" + "abcdefgh".repeat(20);
  teams[0].title = "办公室跨端实时讲解与消息协作体验优化".repeat(8);
  teams[0].current = "long-word".repeat(40);
  teams[0].acceptance = "在所有客户端核对声音、画面与字幕是否一致".repeat(10);
  Object.assign(teams[1], { previous: "", next: "", acceptance: "", workers: [] });
}
const roots = scenario === "empty" ? [] : teams.map(({ id, name }) => ({ workspaceId: "ws-" + id, name, familyIds: ["ws-" + id] }));
export function agentFixture(data) {
  const snapshots = data.flatMap(team => [team, ...(team.workers ?? []).filter(w => !w.unavailable && w.id !== team.id)]
    .map(({ id, active }, index) => ({
      id, workspaceId: "ws-" + team.id, hostId: "preview", ref: { id, hostId: "preview" },
      status: active ? "running" : "idle", updatedAt: "2026-12-01T00:00:00Z",
      parentAgentId: index ? team.id : null, labels: index ? { "paseo.parent-agent-id": team.id } : {},
    })));
  return function useAgents(query) {
    const project = useMemo(createCollectionQuery, []);
    return project(snapshots, query);
  };
}
const workspaceSnapshots = teams.map((team, i) => ({
  id: "ws-" + team.id,
  hostId: "preview",
  ref: { id: "ws-" + team.id, hostId: "preview" },
  title: team.title,
  name: team.name,
  status: team.active ? "running" : "idle",
  updatedAt: new Date(Date.now() - i * 600_000).toISOString(),
  metadata: { "paseo.taskBucket": "active" },
}));

export function useWorkspaces(query) {
  const project = useMemo(createCollectionQuery, []);
  return project(workspaceSnapshots, query);
}
export function useWorkspace(ref) {
  const id = typeof ref === "string" ? ref : ref?.id;
  return useMemo(() => workspaceSnapshots.find(w => w.id === id) ?? null, [id]);
}
export function useAgent(ref) {
  const id = typeof ref === "string" ? ref : ref?.id;
  return useMemo(() => {
    const team = teams.find(t => t.id === id);
    if (!team) return null;
    return {
      id: team.id, workspaceId: "ws-" + team.id, hostId: "preview", ref: { id: team.id, hostId: "preview" },
      status: team.active ? "running" : "idle", updatedAt: "2026-12-01T00:00:00Z", parentAgentId: null, labels: {},
    };
  }, [id]);
}
export function usePaseo() {
  return useMemo(() => ({
    hostId: "preview",
    workspace: () => ({ updateMetadata: async () => {} }),
  }), []);
}

// ─── Subscription Bus (in-memory only) ───────────────────────────────────────
const subscriptionListeners = new Map();
function emitSubscription(name, event) {
  const set = subscriptionListeners.get(name);
  if (!set) return;
  for (const listener of set) {
    try { listener(event); } catch {}
  }
}
export function useSubscription(definition, _input, onEvent) {
  const cbRef = useRef(onEvent);
  cbRef.current = onEvent;
  const name = definition?.name ?? "";
  useEffect(() => {
    if (!name) return;
    let set = subscriptionListeners.get(name);
    if (!set) { set = new Set(); subscriptionListeners.set(name, set); }
    const handler = ev => cbRef.current?.(ev);
    set.add(handler);
    return () => { set.delete(handler); };
  }, [name]);
  return useMemo(() => ({ status: "connected", error: null }), []);
}

// ─── Secretary & Office Stateful Preview Fixtures ────────────────────────────
const stageMeeting = {
  leader: null,
  busy: false,
  entries: [
    {
      role: "secretary",
      name: "秘书",
      id: "s-0",
      text: "早上好！需要我整理材料，还是请哪位任务负责人过来汇报？\n- 可以直接点名 **小林** 或 **阿遥**\n- 也可以点击左上角计划气泡查看今日跟进",
    },
  ],
};
let stageSeq = 1;
const interactiveScenario = scenario === "stage" || scenario === "panels";
const activeMeeting = interactiveScenario ? stageMeeting : meeting;
export const useAgents = agentFixture(teams);

// 1) Secretary Model Config & Toolbar
let secretaryModelCurrent = {
  provider: "anthropic",
  model: "claude-sonnet-4-5",
  modeId: "default",
  thinkingOptionId: "medium",
  profileName: "秘书主力",
};
const secretaryModelProfiles = [
  { name: "秘书主力", provider: "anthropic", model: "claude-sonnet-4-5", modeId: "default", thinkingOptionId: "medium" },
  { name: "快速响应", provider: "google", model: "gemini-2.5-flash", modeId: "default", thinkingOptionId: "low" },
  { name: "深度分析", provider: "openai", model: "gpt-5.4", modeId: "default", thinkingOptionId: "high" },
];
const secretaryModelProviders = [
  {
    id: "anthropic", label: "Claude", available: true,
    models: [
      { id: "claude-sonnet-4-5", label: "Claude Sonnet 4.5", thinkingOptions: [{ id: "low", label: "低" }, { id: "medium", label: "中" }, { id: "high", label: "高" }] },
      { id: "claude-opus-4-1", label: "Claude Opus 4.1", thinkingOptions: [{ id: "medium", label: "中" }, { id: "high", label: "高" }] },
    ],
    modes: [{ id: "default", label: "默认" }, { id: "plan", label: "规划" }],
  },
  {
    id: "openai", label: "Codex", available: true,
    models: [
      { id: "gpt-5.4", label: "GPT-5.4", thinkingOptions: [{ id: "medium", label: "中" }, { id: "high", label: "高" }] },
    ],
    modes: [{ id: "default", label: "默认" }],
  },
  {
    id: "google", label: "Gemini", available: true,
    models: [
      { id: "gemini-2.5-flash", label: "Gemini 2.5 Flash", thinkingOptions: [{ id: "low", label: "低" }, { id: "medium", label: "中" }] },
      { id: "gemini-2.5-pro", label: "Gemini 2.5 Pro", thinkingOptions: [{ id: "medium", label: "中" }, { id: "high", label: "高" }] },
    ],
    modes: [{ id: "default", label: "默认" }],
  },
];

// 2) Secretary Plans (real SecretaryPlansPanel / secretary-plan-timeline)
function buildPlansSnapshot() {
  const now = new Date();
  const in25m = new Date(now.getTime() + 25 * 60_000);
  const in2h = new Date(now.getTime() + 120 * 60_000);
  const tomorrow = new Date(now.getTime() + 24 * 60 * 60_000);
  tomorrow.setHours(10, 0, 0, 0);
  return {
    now: now.toISOString(),
    plans: [
      {
        key: "plan-realtime-lecture",
        at: in25m.toISOString(),
        reason: "核对办公室实时讲解的字幕与语音同步节奏",
        target: { workspaceId: "ws-0", thingId: "thing-0" },
        targetTitle: "办公室实时讲解",
      },
      {
        key: "plan-collab-sync",
        at: in2h.toISOString(),
        reason: "验收多人任务协作看板的待办同步与提醒去重",
        target: { workspaceId: "ws-1", thingId: "thing-1" },
        targetTitle: "多人任务协作",
      },
      {
        key: "plan-workbench-narrow",
        at: tomorrow.toISOString(),
        reason: "跟进工作台改版窄屏折叠交互与草稿恢复回归",
        target: { workspaceId: "ws-2", thingId: "thing-2" },
        targetTitle: "工作台改版",
      },
    ],
    pending: [
      {
        key: "decide-win7",
        kind: "decision",
        title: "Win7 是否纳入本次发版",
        summary: "影响面已梳理：安装包需额外内置运行库，体积增加约 18MB。\n建议：本次不纳入，单独排期。需要你确认。",
        reportedAt: new Date(now.getTime() - 12 * 60_000).toISOString(),
        target: { workspaceId: "ws-2", thingId: "thing-2" },
      },
      {
        key: "accept-input",
        kind: "acceptance",
        title: "输入框改动可以验收了",
        summary: "已完成：粘贴图片、草稿恢复、窄屏折叠。请在窄屏和桌面各试一次后告诉我结果。",
        reportedAt: new Date(now.getTime() - 3 * 60 * 60_000).toISOString(),
      },
    ],
  };
}

// 3) Todo Doc & Memo Library & Agenda
let revCounter = 1;
const nextRev = () => (revCounter++).toString(16).padStart(64, "a");
function summarizeDoc(id, content, updatedAt = new Date().toISOString()) {
  const lines = content.split(/\r?\n/);
  const titleLine = lines.find(l => l.trim().startsWith("#"))?.replace(/^#+\s*/, "").trim() || id;
  const done = lines.filter(l => /^\s*-\s*\[[xX]\]/.test(l)).length;
  const open = lines.filter(l => /^\s*-\s*\[\s\]/.test(l)).length;
  const preview = lines.filter(l => l.trim() && !l.trim().startsWith("#")).slice(0, 2).join(" ").slice(0, 80);
  return { id, title: titleLine, preview, checklistDone: done, checklistTotal: done + open, updatedAt };
}

let todoDoc = (() => {
  const content = "# 待办\n\n- [ ] 验收小林的办公室实时讲解方案\n- [ ] 确认阿遥的多人任务协作进度\n- [x] 核对暖色木框与奶油纸面板对比度\n";
  return { ...summarizeDoc("todo", content), content, revision: nextRev() };
})();

const memoDocs = new Map([
  ["office-notes", (() => {
    const content = "# 办公室面板记录\n\n- [ ] 检查 1440 / 390 窄屏折叠\n- [x] 确认计划气泡点击直达真实计划面板\n";
    return { ...summarizeDoc("office-notes", content), content, revision: nextRev() };
  })()],
]);

let agendaDoc = {
  revision: 1,
  updatedAt: new Date().toISOString(),
  items: [
    {
      id: "ag-1", title: "验收办公室实时讲解", kind: "manual", status: "todo", bucket: "today",
      completedAt: null, workspaceId: "ws-0", notes: "重点检查声音与画面同步", dueLabel: "今天 15:00",
      memoRef: null, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    },
    {
      id: "ag-2", title: "确认多人任务协作提醒去重", kind: "agent", status: "in_progress", bucket: "today",
      completedAt: null, workspaceId: "ws-1", notes: "同一件事只提醒一次", dueLabel: "今天 17:00",
      memoRef: null, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    },
  ],
};

// 4) Secretary Memory
const memoryFiles = new Map([
  ["MEMORY.md", {
    name: "MEMORY.md", title: "秘书记忆索引", description: "核心偏好与工作节奏", isIndex: true,
    content: "# 秘书记忆\n\n- 偏好紧凑、暖色木框、奶油纸和墨绿按钮。\n- 优先在办公室直接展示讲解方案并附带验收要点。\n",
    byteSize: 128, updatedAt: new Date().toISOString(), revision: "mem-rev-1",
  }],
]);
let dreamSchedule = {
  enabled: true, hour: 2, minute: 30,
  lastAutoRunDate: null, lastRunAt: null, lastStatus: null, lastSummary: null,
};

// 5) Pending Acceptance / Inbox / Feed / Roster / Overview
const inboxItemsState = [
  ...(teams[0] ? [{
    workspaceId: "ws-0", hostId: "preview", workspaceTitle: "办公室实时讲解", projectDisplayName: "paseo-task-view",
    branch: "feat/office-lecture", workspaceDirectory: "/preview/ws-0", kind: "pending_review",
    agentId: teams[0].id, goalNodeId: "goal-0", goalTitle: "完成实时讲解与朗读节奏同步",
    planProgress: "3/3", plan: null, lastUserMessage: "请展示讲解计划",
    lastLeaderMessage: "已完成朗读节奏调整，三段讲稿与画面锚点均已对齐，请验收。",
    leaderTurn: [{ type: "text", text: "已完成朗读节奏调整，三段讲稿与画面锚点均已对齐，请验收。" }],
    reportSummary: "声音与画面同步，支持暂停插话与倍速调节。",
    reportScreenshots: [], updatedAt: new Date(Date.now() - 180_000).toISOString(), unread: true,
  }] : []),
  ...(teams[1] ? [{
    workspaceId: "ws-1", hostId: "preview", workspaceTitle: "多人任务协作", projectDisplayName: "paseo-task-view",
    branch: "feat/multi-collab", workspaceDirectory: "/preview/ws-1", kind: "needs_input",
    agentId: teams[1].id, goalNodeId: "goal-1", goalTitle: "同步团队进度与提醒策略",
    planProgress: "2/4", plan: null, lastUserMessage: "同步下进度",
    lastLeaderMessage: "提醒合并窗口选 30 秒还是 60 秒？确认后我马上收尾。",
    leaderTurn: [{ type: "text", text: "提醒合并窗口选 30 秒还是 60 秒？确认后我马上收尾。" }],
    reportSummary: null, reportScreenshots: [], updatedAt: new Date(Date.now() - 420_000).toISOString(), unread: true,
  }] : []),
];

function buildOverviewSnapshot() {
  const roster = buildFeedSnapshot().leaderRoster;
  return {
    leaders: roster.map((entry, i) => {
      const { plan: _plan, ...rest } = entry;
      if (i === 0) {
        return {
          entry: rest,
          focusThingId: "thing-0",
          things: [{
            id: "thing-0",
            title: "办公室实时讲解",
            status: "pending_review",
            summary: "三段讲稿与画面锚点均已对齐，支持暂停插话与倍速调节，请验收。",
            waiting: [],
            steps: [
              { title: "准备材料", status: "done" },
              { title: "调整朗读节奏", status: "done" },
              { title: "试听反馈", status: "done" },
            ],
          }],
        };
      }
      if (i === 1) {
        return {
          entry: rest,
          focusThingId: "thing-1",
          things: [{
            id: "thing-1",
            title: "多人任务协作",
            status: "waiting",
            summary: "等待确认提醒合并窗口策略。",
            waiting: ["提醒合并窗口选 30 秒还是 60 秒？确认后我马上收尾。"],
            steps: [
              { title: "分配任务", status: "done" },
              { title: "同步团队进度", status: "in_progress" },
            ],
          }],
        };
      }
      return { entry: rest, focusThingId: null, things: [] };
    }),
  };
}

function buildFeedSnapshot() {
  const leaderRoster = teams.map((team, i) => ({
    workspaceId: "ws-" + team.id,
    workspaceTitle: team.title,
    liveState: i === 0 ? "pending_review" : i === 1 ? "needs_input" : team.active ? "running" : "idle",
    runningAgentCount: team.active ? 2 : 0,
    runningWorkerCount: team.active ? 1 : 0,
    activityLabel: team.current,
    startedAt: new Date(Date.now() - (i + 1) * 900_000).toISOString(),
    plan: null, done: i === 0 ? 3 : 1, total: 3,
    updatedAt: new Date(Date.now() - i * 180_000).toISOString(),
    autonomous: false,
  }));
  return {
    inboxItems: inboxItemsState.map(item => ({ ...item })),
    secretaryMessages: [
      { id: "sm-1", role: "assistant", text: "已有 1 项待验收任务（办公室实时讲解）与 1 项待确认问题（多人任务协作）。", timestamp: new Date().toISOString() },
    ],
    secretaryAgentId: "secretary-preview",
    secretaryStatus: "idle",
    secretaryActivityLabel: null,
    receipts: [],
    runningLeaders: teams.filter(t => t.active).map(t => ({
      workspaceId: "ws-" + t.id, workspaceTitle: t.title, agentId: t.id, activityLabel: t.current, startedAt: new Date().toISOString(),
    })),
    leaderRoster,
    mentionableLeaders: teams.map(t => ({
      workspaceId: "ws-" + t.id, workspaceTitle: t.title, agentId: t.id, running: t.active,
    })),
    runningCount: teams.filter(t => t.active).length,
    jevStatus: { configured: true, endpoint: "preview", model: "mock", lastStatus: "ok", lastLatencyMs: 42, lastError: null },
  };
}

// 44-byte valid silent WAV encoded as base64 for office.voice
const SILENT_WAV_BASE64 = "UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQAAAAA=";

function buildLeaderMaterial(team) {
  if (!team || team.id === teams[0]?.id) return meeting.entries.at(-1).action;
  return {
    kind: "show",
    title: team.title,
    markdown: `# ${team.title}\n## ${team.previous || "背景梳理"}\n梳理当前核心目标与任务分工。\n## ${team.current || "当前推进"}\n同步各协作者进度并合并重复提醒。\n## ${team.next || "后续安排"}\n确认验收口径并安排回归测试。`,
    steps: [
      { text: `首先回顾「${team.previous || "背景梳理"}」阶段的完成情况。`, anchor: team.previous || "背景梳理" },
      { text: `当前重点在「${team.current || "当前推进"}」，确保状态同步及时。`, anchor: team.current || "当前推进" },
      { text: `最后完成「${team.next || "后续安排"}」并核对验收标准。`, anchor: team.next || "后续安排" },
    ],
  };
}

const rpcHandlers = {
  "office.send-now": async ({ clientId }) => {
    if (!interactiveScenario) throw new Error("只读预览，未连接宿主");
    const queue = activeMeeting.queue ?? [];
    const row = queue.find(item => item.clientId === clientId);
    if (!row) throw new Error("该待发消息已不存在");
    activeMeeting.queue = queue.filter(item => item !== row);
    activeMeeting.entries = [...activeMeeting.entries, { role: "user", name: "我", id: "u-" + stageSeq++, clientId, text: row.text }];
    return { ...activeMeeting, entries: [...activeMeeting.entries] };
  },
  "office.get": async () => ({ ...activeMeeting, entries: [...activeMeeting.entries] }),
  "office.send": async input => {
    if (!interactiveScenario) throw new Error("只读预览，未连接宿主");
    const uid = "u-" + stageSeq++;
    const rid = "r-" + stageSeq++;
    const text = (input.text ?? "").trim();
    const imageCount = Array.isArray(input.images) && input.images.length > 0 ? input.images.length : undefined;
    const nextEntries = [
      ...activeMeeting.entries,
      { role: "user", name: "我", id: uid, text, ...(imageCount ? { imageCount } : {}) },
    ];
    let nextLeader = activeMeeting.leader;
    let replyRole = input.target === "secretary" ? "secretary" : (nextLeader ? "leader" : "secretary");
    let replyName = replyRole === "secretary" ? "秘书" : nextLeader.name;
    let replyText = input.reference
      ? `收到，结合你引用的「${input.reference.slice(0, 40)}」，我来补充说明。`
      : imageCount && !text
        ? `已收到你发来的 ${imageCount} 张图片，这就帮你核对细节。`
        : imageCount
          ? `已收到你的消息和 ${imageCount} 张图片，这就结合图片处理。`
          : "收到，已记下你的意见。";
    let action;

    if (scenario === "panels") {
      // Simulated real segmented streaming via `office.stream` subscription
      if (text.includes("流式")) {
        const round = "round-" + stageSeq++;
        const streamRole = input.target === "secretary" || !activeMeeting.leader ? "secretary" : "leader";
        const streamName = streamRole === "secretary" ? "秘书" : activeMeeting.leader.name;
        const streamAgentId = streamRole === "secretary" ? "secretary-preview" : activeMeeting.leader.id;
        const chunks = [
          "第一段流式回复：正在整理核心指标，",
          "第二段流式回复：已完成逐项核对，",
          "最后一段流式回复：全部结论已就绪。",
        ];
        const fullText = chunks.join("");
        activeMeeting.entries = nextEntries;
        activeMeeting.busy = true;
        activeMeeting.pendingRound = round;

        setTimeout(() => {
          emitSubscription("office.stream", {
            kind: "delta", round, role: streamRole, name: streamName, agentId: streamAgentId, delta: chunks[0], seq: 1,
          });
        }, 120);
        setTimeout(() => {
          emitSubscription("office.stream", {
            kind: "delta", round, role: streamRole, name: streamName, agentId: streamAgentId, delta: chunks[1], seq: 2,
          });
        }, 700);
        setTimeout(() => {
          emitSubscription("office.stream", {
            kind: "delta", round, role: streamRole, name: streamName, agentId: streamAgentId, delta: chunks[2], seq: 3,
          });
        }, 1300);
        setTimeout(() => {
          activeMeeting.entries = [
            ...activeMeeting.entries,
            { role: streamRole, name: streamName, id: rid, text: fullText },
          ];
          activeMeeting.busy = false;
          delete activeMeeting.pendingRound;
          emitSubscription("office.stream", {
            kind: "done", round, role: streamRole, name: streamName, agentId: streamAgentId, seq: 4,
          });
        }, 1900);

        return { ...activeMeeting, entries: [...activeMeeting.entries] };
      }

      // Strict single-leader-present protocol: match unique workspace title `请 XXX 的负责人来办公室`
      const inviteMatch = text.match(/请\s*([^\s的]+)\s*的负责人来办公室/);
      const matchedTeam = inviteMatch
        ? teams.find(t => t.title === inviteMatch[1])
        : null;

      if (input.target === "secretary" && activeMeeting.leader) {
        replyRole = "secretary";
        replyName = "秘书";
        replyText = imageCount && !text
          ? `明白，已收到发给秘书的 ${imageCount} 张图片并归档。`
          : imageCount
            ? `明白，我已单独记录给秘书处理（附 ${imageCount} 张图片）：**${text.slice(0, 30)}**。`
            : `明白，我已单独记录给秘书处理：**${text.slice(0, 30)}**。`;
      } else if (text.includes("回去") || text.includes("离开")) {
        const prev = nextLeader?.name ?? "负责人";
        nextLeader = null;
        replyRole = "secretary";
        replyName = "秘书";
        replyText = prev + " 已返回工位。";
        action = { kind: "hide" };
      } else if (matchedTeam) {
        if (activeMeeting.leader && activeMeeting.leader.id !== matchedTeam.id) {
          replyRole = "secretary";
          replyName = "秘书";
          replyText = `当前 ${activeMeeting.leader.name} 仍在办公室，请先请其离开后再邀请「${matchedTeam.title}」的负责人。`;
        } else {
          nextLeader = { id: matchedTeam.id, name: matchedTeam.name };
          replyRole = "leader";
          replyName = nextLeader.name;
          replyText = `我到啦，正在同步「${matchedTeam.title}」的最新进展。`;
        }
      } else if (text.includes("展示方案") || text.includes("打开方案")) {
        const currentTeam = teams.find(t => t.id === activeMeeting.leader?.id);
        replyRole = currentTeam ? "leader" : "secretary";
        replyName = currentTeam ? currentTeam.name : "秘书";
        replyText = `好的，已在左侧工作台打开「${currentTeam?.title ?? "办公室实时讲解"}」的最新方案。`;
        action = buildLeaderMaterial(currentTeam);
      }
    } else if (input.target === "secretary" && activeMeeting.leader) {
      replyRole = "secretary";
      replyName = "秘书";
      replyText = `明白，我已单独记录给秘书处理：**${text.slice(0, 30)}**。`;
    } else if (text.includes("回去") || text.includes("离开")) {
      const prev = nextLeader?.name ?? "负责人";
      nextLeader = null;
      replyRole = "secretary";
      replyName = "秘书";
      replyText = prev + " 已返回工位。";
    } else if ((text.includes("阿遥") || text.includes("多人任务协作")) && teams[1]) {
      nextLeader = { id: teams[1].id, name: teams[1].name };
      replyRole = "leader";
      replyName = nextLeader.name;
      replyText = "我到啦，正在同步多人任务协作的最新进展。";
    } else if ((text.includes("小林") || text.includes("办公室实时讲解")) && teams[0]) {
      nextLeader = { id: teams[0].id, name: teams[0].name };
      replyRole = "leader";
      replyName = nextLeader.name;
      replyText = "我来了，这就把办公室实时讲解的方案打开给你看。";
      action = meeting.entries.at(-1).action;
    } else if ((text.includes("小雨") || text.includes("工作台改版")) && teams[2]) {
      nextLeader = { id: teams[2].id, name: teams[2].name };
      replyRole = "leader";
      replyName = nextLeader.name;
      replyText = "我到了，工作台改版已完成窄屏布局测试。";
    } else if ((text.includes("辰辰") || text.includes("消息提醒")) && teams[3]) {
      nextLeader = { id: teams[3].id, name: teams[3].name };
      replyRole = "leader";
      replyName = nextLeader.name;
      replyText = "我到了，消息提醒去重已就绪，随时可以核对。";
    } else if (text.includes("展示方案") || text.includes("打开方案")) {
      replyText = "好的，已在左侧工作台打开最新方案。";
      action = meeting.entries.at(-1).action;
    }
    nextEntries.push({
      role: replyRole,
      name: replyName,
      id: rid,
      text: replyText,
      ...(action ? { action } : {}),
    });
    activeMeeting.leader = nextLeader;
    activeMeeting.entries = nextEntries;
    return { ...activeMeeting, entries: [...activeMeeting.entries] };
  },
  "office.teams": async () => ({ roots }),
  "office.team": async input => {
    const index = roots.findIndex(root => root.workspaceId === input.workspaceId);
    if (scenario === "slow" && index === 0) await new Promise(resolve => setTimeout(resolve, 10000));
    return { team: teams[index]?.id === input.leaderId ? teams[index] : null, incomplete: false };
  },
  "office.voice": async () => ({ audio: SILENT_WAV_BASE64 }),

  // Secretary Model Config
  "secretary.model.catalog": async () => ({
    current: { ...secretaryModelCurrent },
    profiles: secretaryModelProfiles,
    providers: secretaryModelProviders,
  }),
  "secretary.model.update": async input => {
    secretaryModelCurrent = {
      provider: input.provider,
      model: input.model ?? null,
      modeId: input.modeId ?? null,
      thinkingOptionId: input.thinkingOptionId ?? null,
      profileName: input.profileName ?? null,
    };
    return { current: { ...secretaryModelCurrent }, recreated: true };
  },
  "secretary.session.handoff": async () => ({
    previousAgentId: "secretary-prev",
    newAgentId: "secretary-next",
    promptVersion: "preview-v1",
    summaryMode: "llm",
    summaryPreview: "已交接当前办公室上下文与待验收摘要。",
    handedOffTurns: activeMeeting.entries.length,
  }),

  // Secretary Plans
  "secretary.plans": async () => buildPlansSnapshot(),

  // Secretary Todo
  "secretary.todo.get": async () => ({ doc: { ...todoDoc } }),
  "secretary.todo.save": async input => {
    const content = input?.content ?? todoDoc.content;
    todoDoc = { ...summarizeDoc("todo", content), content, revision: nextRev() };
    emitSubscription("secretary.todo.watch", { doc: { ...todoDoc } });
    return { status: "saved", doc: { ...todoDoc } };
  },

  // Secretary Memo
  "secretary.memo.list": async () => ({
    docs: Array.from(memoDocs.values()).map(({ content: _c, revision: _r, ...summary }) => summary),
  }),
  "secretary.memo.get": async input => ({ doc: memoDocs.get(input?.id) ?? null }),
  "secretary.memo.save": async input => {
    const id = input?.id || `memo-${Date.now()}`;
    const content = input?.content ?? "";
    const doc = { ...summarizeDoc(id, content), content, revision: nextRev() };
    memoDocs.set(id, doc);
    emitSubscription("secretary.memo.watch", {
      docs: Array.from(memoDocs.values()).map(({ content: _c, revision: _r, ...summary }) => summary),
    });
    return { status: "saved", doc };
  },
  "secretary.memo.delete": async input => {
    memoDocs.delete(input?.id);
    emitSubscription("secretary.memo.watch", {
      docs: Array.from(memoDocs.values()).map(({ content: _c, revision: _r, ...summary }) => summary),
    });
    return { ok: true };
  },
  "secretary.memo.promote_to_today": async input => {
    const item = {
      id: "ag-" + Date.now(), title: input?.taskText || "新待办", kind: "manual", status: "todo", bucket: "today",
      completedAt: null, workspaceId: null, notes: "", dueLabel: input?.dueLabel || "",
      memoRef: { docId: input?.docId || "office-notes", docTitle: "办公室面板记录", taskText: input?.taskText || "" },
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    };
    agendaDoc = { revision: agendaDoc.revision + 1, updatedAt: new Date().toISOString(), items: [item, ...agendaDoc.items] };
    emitSubscription("secretary.agenda.watch", { agenda: agendaDoc });
    return { agenda: agendaDoc, item };
  },
  "secretary.memo.image.save": async () => ({ relativePath: "assets/preview.png", markdown: "![](assets/preview.png)" }),
  "secretary.memo.image.read": async () => null,

  // Secretary Agenda
  "secretary.agenda.list": async () => ({ agenda: agendaDoc }),
  "secretary.agenda.upsert": async input => {
    const existing = input?.id ? agendaDoc.items.find(i => i.id === input.id) : null;
    const now = new Date().toISOString();
    const item = {
      id: existing?.id ?? "ag-" + Date.now(),
      title: input?.title ?? existing?.title ?? "未命名待办",
      kind: input?.kind ?? existing?.kind ?? "manual",
      status: input?.status ?? existing?.status ?? "todo",
      bucket: input?.bucket ?? existing?.bucket ?? "today",
      completedAt: input?.status === "done" ? now : null,
      workspaceId: input?.workspaceId ?? existing?.workspaceId ?? null,
      notes: input?.notes ?? existing?.notes ?? "",
      dueLabel: input?.dueLabel ?? existing?.dueLabel ?? "",
      memoRef: input?.memoRef ?? existing?.memoRef ?? null,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    const items = existing ? agendaDoc.items.map(i => (i.id === item.id ? item : i)) : [item, ...agendaDoc.items];
    agendaDoc = { revision: agendaDoc.revision + 1, updatedAt: now, items };
    emitSubscription("secretary.agenda.watch", { agenda: agendaDoc });
    return { agenda: agendaDoc, item };
  },
  "secretary.agenda.delete": async input => {
    agendaDoc = {
      revision: agendaDoc.revision + 1,
      updatedAt: new Date().toISOString(),
      items: agendaDoc.items.filter(i => i.id !== input?.id),
    };
    emitSubscription("secretary.agenda.watch", { agenda: agendaDoc });
    return { agenda: agendaDoc };
  },

  // Secretary Memory
  "secretary.memory.list": async () => ({
    files: Array.from(memoryFiles.values()).map(({ content: _c, ...summary }) => summary),
  }),
  "secretary.memory.read": async input => {
    const name = input?.name || "MEMORY.md";
    const file = memoryFiles.get(name) ?? memoryFiles.get("MEMORY.md");
    return { file };
  },
  "secretary.memory.save": async input => {
    const name = input?.name || "MEMORY.md";
    const content = input?.content ?? "";
    const file = {
      name, title: input?.title || name.replace(/\.md$/, ""), description: "", isIndex: name === "MEMORY.md",
      content, byteSize: content.length, updatedAt: new Date().toISOString(), revision: "mem-" + Date.now(),
    };
    memoryFiles.set(name, file);
    return { file };
  },
  "secretary.memory.delete": async input => {
    memoryFiles.delete(input?.name);
    return { ok: true };
  },
  "secretary.memory.dream": async () => ({ ok: true, status: "completed", summary: "已完成记忆整理（预览模式）" }),
  "secretary.memory.dream-config.get": async () => ({ schedule: { ...dreamSchedule } }),
  "secretary.memory.dream-config.set": async input => {
    dreamSchedule = { ...dreamSchedule, ...input };
    return { schedule: { ...dreamSchedule } };
  },

  // Overview (pending acceptance & invitations)
  "overview.get": async () => buildOverviewSnapshot(),

  // Secretary Inbox / Feed / Task States / Acceptance
  "secretary.inbox.list": async () => ({
    items: inboxItemsState.map(item => ({ ...item })),
    runningCount: teams.filter(t => t.active).length,
  }),
  "secretary.feed.get": async () => buildFeedSnapshot(),
  "secretary.task_states.get": async () => ({
    states: buildFeedSnapshot().leaderRoster.map(({ workspaceId, liveState, runningAgentCount, runningWorkerCount }) => ({
      workspaceId, liveState, runningAgentCount, runningWorkerCount,
    })),
  }),
  "secretary.inbox.mark_read": async input => {
    const item = inboxItemsState.find(i => i.workspaceId === input?.workspaceId);
    if (item) item.unread = !(input?.read ?? true);
    return { ok: true };
  },
  "secretary.inbox.clear_read": async () => ({ clearedCount: 0 }),
  "secretary.inbox.reply": async () => ({ ok: true }),
  "secretary.inbox.respond_question": async () => ({ ok: true }),
  "secretary.message.send": async input => ({
    routedTo: input?.explicitTarget ? "leader" : "secretary",
    via: input?.explicitTarget ? "quote" : "fallback",
    targetWorkspaceId: input?.explicitTarget?.workspaceId ?? null,
    targetTitle: input?.explicitTarget?.workspaceTitle ?? null,
    secretaryAgentId: "secretary-preview",
    confidence: 1,
    latencyMs: 12,
    jevError: null,
  }),
};

const rpcInvokerCache = new Map();
export function useRpc(rpc) {
  const name = rpc?.name ?? "";
  return useMemo(() => {
    if (!rpcInvokerCache.has(name)) {
      rpcInvokerCache.set(name, async input => {
        const handler = rpcHandlers[name];
        if (handler) return handler(input ?? {});
        throw new Error(`只读预览，未连接宿主 (${name || "unknown"})`);
      });
    }
    return rpcInvokerCache.get(name);
  }, [name]);
}
