import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

async function checkPanelUi() {
  const { mock } = await import("bun:test");
  const assert = (await import("node:assert/strict")).default;
  const React = require("react");
  let state = {};
  let cursor = 0;
  const hooks = {
    ...React,
    useState(initial) {
      const i = cursor++;
      if (!(i in state)) state[i] = typeof initial === "function" ? initial() : initial;
      return [state[i], next => { state[i] = typeof next === "function" ? next(state[i]) : next; }];
    },
    useRef: current => hooks.useState({ current })[0],
    useMemo: create => create(),
    useCallback: fn => fn,
    useEffect() {},
  };
  mock.module("react", () => ({ ...hooks, default: hooks }));
  mock.module("react-native", () => ({
    ActivityIndicator: "ActivityIndicator",
    AppState: { currentState: "active", addEventListener: () => ({ remove() {} }) },
    Platform: { OS: "web" },
    Pressable: "Pressable",
    ScrollView: "ScrollView",
    StyleSheet: { create: x => x },
    Text: "Text",
    View: "View",
    useWindowDimensions: () => ({ width: 390, height: 844 }),
  }));
  mock.module("@getpaseo/plugin/client", () => ({
    useRpc: () => async () => ({ now: new Date().toISOString(), plans: [] }),
  }));

  const { planTimeline } = await import("./client/secretary-plan-timeline.ts");
  const { SecretaryPlansBody } = await import("./client/secretary-plans-panel.tsx");

  const theme = {
    colors: {
      surface0: "#fff8e6",
      surface1: "#fffdf6",
      surface2: "#efe0be",
      foreground: "#473625",
      foregroundMuted: "#7d6449",
      border: "#dec897",
      accent: "#346448",
      accentForeground: "#fffde9",
    },
  };
  const now = new Date(2026, 11, 29, 14, 0).toISOString();
  const nodes = node => Array.isArray(node) ? node.flatMap(nodes) : node?.props ? [node, ...nodes(node.props.children)] : [];
  const textOf = node => {
    if (typeof node === "string" || typeof node === "number") return String(node);
    if (Array.isArray(node)) return node.map(textOf).join("");
    if (node?.props?.children !== undefined) return textOf(node.props.children);
    return "";
  };
  const render = timeline => {
    cursor = 0;
    return SecretaryPlansBody({ theme, timeline });
  };

  const at = min => new Date(Date.parse(now) + min * 60_000).toISOString();
  const pend = (key, kind, title, summary, min) => ({ key, kind, title, summary, reportedAt: at(min) });
  const byId = (tree, id) => nodes(tree).find(n => n.props.testID === id);

  // 1. Follow-ups above, pending below; plain text, newest report first
  state = {};
  const payload = "<script>window.__xss = 1</script>\n```js\nalert(1)\n```";
  const full = planTimeline({
    now,
    plans: [{ key: "p-1", at: at(90), reason: "同步 Win7 准备影响", targetTitle: "Win7 准备" }],
    pending: [
      pend("old", "acceptance", "输入框验收", "请体验输入框改动", -120),
      pend("new", "decision", "是否发版", payload, -10),
    ],
  });
  let tree = render(full);
  assert.ok(byId(tree, "secretary-plan-timeline"));
  const followups = textOf(byId(tree, "secretary-followups"));
  assert.ok(followups.includes("定时跟进") && followups.includes("15:30") && followups.includes("同步 Win7 准备影响"));
  assert.ok(followups.includes("关联任务 · Win7 准备"));
  const pendingText = textOf(byId(tree, "secretary-pending"));
  assert.ok(pendingText.includes("等你处理 · 2"));
  assert.ok(pendingText.includes("待决策") && pendingText.includes("待验收"));
  assert.ok(pendingText.indexOf("是否发版") < pendingText.indexOf("输入框验收"), "newest report first");
  assert.ok(pendingText.includes("汇报于 今天 13:50"));
  assert.ok(pendingText.includes("请体验输入框改动"));
  const items = nodes(tree).filter(n => n.props.testID === "secretary-pending-item");
  assert.equal(items.length, 2);
  const bodyNode = nodes(items[0]).find(n => n.props.children === payload);
  assert.equal(bodyNode?.type, "Text", "summary renders as literal plain Text");
  assert.equal(textOf(tree).includes("工作手册") || textOf(tree).includes("自主"), false);

  // 2. Pending-only still usable
  state = {};
  const onlyPending = planTimeline({ now, plans: [], pending: [pend("a", "decision", "T", "S", -5)] });
  assert.equal(onlyPending.hasContent, true);
  tree = render(onlyPending);
  assert.ok(byId(tree, "secretary-pending"));
  assert.ok(textOf(byId(tree, "secretary-followups")).includes("暂无定时跟进"));

  // 3. Legacy response (no pending, handbook, autonomous key) keeps the row, drops cards
  state = {};
  const legacy = planTimeline({
    now,
    handbook: "# 旧手册",
    plans: [{ key: "__secretary_next_work__", at: at(30), reason: "旧自主巡检" }],
  });
  tree = render(legacy);
  assert.ok(textOf(byId(tree, "secretary-followups")).includes("旧自主巡检"));
  assert.equal(byId(tree, "secretary-pending"), undefined);
  assert.equal(textOf(tree).includes("旧手册"), false);
}

test("SecretaryPlansBody renders follow-ups above and pending reports below as plain text", () => {
  const run = spawnSync("bun", ["-e", `(${checkPanelUi})()`], {
    cwd: process.cwd(),
    encoding: "utf8",
  });
  assert.equal(run.status, 0, run.stderr || run.stdout);
});

test("SecretaryPlansPanel never evaluates or renders report text as HTML/Markdown code", () => {
  const source = readFileSync(resolve(process.cwd(), "client/secretary-plans-panel.tsx"), "utf8");
  assert.equal(source.includes("dangerouslySetInnerHTML"), false);
  assert.equal(source.includes("innerHTML"), false);
  assert.equal(source.includes("eval("), false);
  assert.equal(source.includes("Markdown"), false);
  assert.equal(source.includes("handbook"), false);
});
