import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

// Run the real registration in a fresh process so module-level stores and
// scheduled work cannot use the developer's task data or daemon.
async function exerciseRegistration() {
  const { default: assert } = await import("node:assert/strict");
  const { readFile } = await import("node:fs/promises");
  const { RouteStore } = await import("./server/route-store.ts");
  const { reviewThingRpc, toggleStepCriterionRpc } = await import("./shared/route-contracts.ts");
  const { officeAcceptanceListRpc, officeAcceptancePreviewRpc, officeAcceptanceCommitRpc } =
    await import("./shared/office-acceptance.ts");
  const { default: contribute } = await import("./index.server.ts");
  const handlers = new Map();
  const cleanup = contribute({
    handle(rpc, fn) { handlers.set(rpc.name, fn); },
    addHook() { return () => {}; },
  });
  const png = { mimeType: "image/png", data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR42mNgAAAAAgAB5Sfe/AAAAABJRU5ErkJggg==" };
  let sequence = 0;
  async function fixture(legacy = false) {
    const workspaceId = "review-" + ++sequence;
    const store = new RouteStore();
    await store.createThing(workspaceId, {
      title: "布局", goal: "调整间距", acceptanceCriteria: [{ id: "a", kind: "manual", text: "检查" }],
      steps: [{ id: "s", title: "调整", handoff: "预览" }],
    });
    await store.stepAction(workspaceId, { stepId: "s", action: "complete", summary: "完成" });
    const { thing } = await store.submitReview(workspaceId, {
      criteriaResults: [{ id: "a", passed: true, evidence: "预览" }], report: { summary: "待检查" },
    }, legacy ? undefined : "author");
    const calls = [];
    const author = { workspaceId, id: "author", status: "running" };
    const other = { workspaceId, id: "other", updatedAt: "2030-01-01" };
    const state = { agents: [other, author], fresh: author, calls, author, other, thing, refreshes: 0 };
    const paseo = {
      workspaces: {
        list: async () => ({ entries: [{ id: workspaceId }] }),
        ref: id => ({ refresh: async () => ({ id }) }),
      },
      agents: {
        list: async ({ page }) => {
          const index = Number(page.cursor ?? 0);
          return {
            entries: state.agents.slice(index, index + 1).map(agent => ({ agent })),
            pageInfo: { hasMore: index + 1 < state.agents.length, nextCursor: String(index + 1) },
          };
        },
        ref: id => ({
          refresh: async () => {
            state.refreshes++;
            await state.onRefresh?.();
            return { agent: state.fresh };
          },
          timeline: { refetch: async () => ({ entries: [] }) },
          send: async (text, options) => {
            calls.push({ id, text, options });
            if (state.fail) throw Error("lost acknowledgement");
          },
        }),
      },
    };
    state.close = () => handlers.get("route.close_thing")({
      workspaceId, thingId: thing.id, reason: "paused",
    }, { paseo });
    state.read = async () => (await new RouteStore().getBook(workspaceId)).things[0];
    const invoke = async (rpc, data) => rpc.output.parse(await handlers.get(rpc.name)(rpc.input.parse(data), { paseo }));
    const target = { workspaceId, thingId: thing.id, reviewId: thing.reviewId };
    await assert.rejects(invoke(reviewThingRpc, { ...target, approved: false, comment: "左移" }), /办公室/);
    await assert.rejects(invoke(reviewThingRpc, { ...target, approved: true }), /办公室/);
    await assert.rejects(invoke(toggleStepCriterionRpc, { ...target, nodeId: "goal", criterionId: "a", passed: true }), /办公室/);
    assert.deepEqual(calls, []);
    assert.equal((await state.read()).reviewStatus, "pending");
    const loadRef = async () => {
      const { items } = await invoke(officeAcceptanceListRpc, {});
      return items.find(item => item.ref.thingId === thing.id)?.ref;
    };
    let ref = await loadRef();
    async function apply(action) {
      const { previewId } = await invoke(officeAcceptancePreviewRpc, { actions: [action] });
      const { receipts: [receipt] } = await invoke(officeAcceptanceCommitRpc, { previewId, confirmed: true });
      if (receipt.status !== "applied") throw Error(receipt.message);
      return receipt;
    }
    state.refreshRef = async () => { ref = await loadRef(); };
    state.confirmManual = async () => {
      await apply({ ref, action: "manual", nodeId: "goal", criterionId: "a", passed: true });
      ref = await loadRef();
    };
    state.review = ({ approved, reviewId = ref.reviewId, images, comment = "  左移  " } = {}) =>
      apply({ ref: { ...ref, reviewId }, action: approved ? "approve" : "reject",
        ...(!approved && { comment }), ...(images && { images }) });
    return state;
  }
  try {
    for (const images of [undefined, [png]]) {
      const f = await fixture();
      const results = await Promise.allSettled([f.review({ images }), f.review({ images })]);
      const successes = results.filter(r => r.status === "fulfilled");
      assert.equal(successes.length, 1, String(results[0].reason));
      assert.equal(successes[0].value.warning, undefined);
      assert.equal(f.calls.length, 1);
      const [{ id, text, options }] = f.calls;
      assert.equal(id, "author");
      assert.deepEqual(options, { activeTurnBehavior: "queue", messageId: f.thing.reviewId, ...(images ? { images } : {}) });
      assert.ok(text.includes(f.thing.id) && text.includes("布局") && text.includes("左移"));
      assert.equal(text.includes("附图"), Boolean(images));
      assert.ok(!text.includes(png.data));
      const saved = await f.read();
      assert.equal(saved.reviewStatus, "rejected");
      assert.ok(text.endsWith(saved.failureReason));
      await assert.rejects(f.review({ images }), /过期/);
      assert.equal(f.calls.length, 1);

      const lost = await fixture();
      lost.fail = true;
      const { warning } = await lost.review({ images });
      assert.match(warning, /未能确认/);
      assert.match(warning, /已打回/);
      const rejected = await lost.read();
      assert.equal(rejected.reviewStatus, "rejected");
      assert.equal(rejected.failureReason.split("\n")[0], "左移");
      if (images) assert.equal(await readFile(rejected.rejectionImagePaths[0], "base64"), png.data);
      await assert.rejects(lost.review({ images }), /过期/);
      assert.equal(lost.calls.length, 1);
    }

    const approval = await fixture();
    await assert.rejects(approval.review({ reviewId: "stale" }), /过期/);
    await assert.rejects(approval.review({ approved: true, reviewId: "stale" }), /过期/);
    await assert.rejects(approval.review({ approved: true }), /人工项未确认/);
    await approval.confirmManual();
    await assert.rejects(approval.review({ approved: true, images: [png] }));
    await approval.review({ approved: true, comment: "同意" });
    assert.equal((await approval.read()).reviewStatus, "accepted");
    assert.equal(approval.refreshes, 0);
    assert.deepEqual(approval.calls, []);

    const old = await fixture(true);
    await assert.rejects(old.review(), /唯一/);
    assert.equal((await old.read()).reviewStatus, "pending");
    old.agents = [old.author, { ...old.other, background: true }];
    await assert.rejects(old.review(), /变化/);
    await old.refreshRef();
    await old.review({ comment: "检查间距" });
    assert.equal(old.calls.length, 1);
    assert.match(old.calls[0].text, /检查间距/);

    const invalid = await fixture();
    for (const patch of [null, { workspaceId: "another" }, { internal: true }, { background: true },
      { labels: { "paseo.parent-agent-id": "x" } }, { parentAgentId: "x" },
      { labels: { "paseo.role": "secretary" } }, { archivedAt: "yesterday" }, { status: "closed" }]) {
      invalid.agents = patch ? [invalid.other, { ...invalid.author, ...patch }] : [invalid.other];
      await assert.rejects(invalid.review(), /变化/);
    }
    assert.equal((await invalid.read()).reviewStatus, "pending");
    assert.deepEqual(invalid.calls, []);

    const ambiguous = await fixture(true);
    ambiguous.agents = [ambiguous.author];
    await ambiguous.refreshRef();
    ambiguous.onRefresh = () => ambiguous.agents.push(ambiguous.other);
    assert.match((await ambiguous.review()).warning, /未能确认/);
    assert.deepEqual(ambiguous.calls, []);

    const paused = await fixture();
    paused.onRefresh = paused.close;
    await assert.rejects(paused.review(), /回读时事项已变化/);
    assert.ok((await paused.read()).closedAt);
    assert.deepEqual(paused.calls, []);

    const moved = await fixture();
    moved.fresh = { ...moved.author, workspaceId: "another" };
    assert.match((await moved.review()).warning, /未能确认/);
    assert.equal((await moved.read()).failureReason, "左移");
    assert.deepEqual(moved.calls, []);
  } finally {
    await cleanup();
  }
}

test("legacy map actions are refused and office feedback queues once without dispatching approval", async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "review-delivery-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const child = spawnSync(process.execPath, ["-e", "await (" + exerciseRegistration.toString() + ")()"], {
    env: { ...process.env, HOME: dir, USERPROFILE: dir, PASEO_HOME: path.join(dir, ".paseo") },
    encoding: "utf8", timeout: 15000,
  });
  assert.ifError(child.error);
  assert.equal(child.status, 0, child.stderr);
});

async function exercisePanel() {
  const { default: assert } = await import("node:assert/strict");
  const { mock } = await import("bun:test");
  const React = require("react");
  // Key hook state by component path so opening a step cannot move the goal's selection.
  const slots = new Map();
  let path, cursor, book, pushRoute;
  const calls = [];
  function useState(initial) {
    const key = path + ":" + cursor++;
    if (!slots.has(key)) slots.set(key, typeof initial === "function" ? initial() : initial);
    return [slots.get(key), next => slots.set(key, typeof next === "function" ? next(slots.get(key)) : next)];
  }
  const host = {
    ...React, useState, useMemo: fn => fn(), useCallback: fn => fn,
    useEffect(fn) {
      const [mounted, setMounted] = useState(false);
      if (!mounted) { setMounted(true); fn(); }
    },
  };
  mock.module("react", () => ({ ...host, default: host }));
  mock.module("react-native", () => ({
    Platform: { OS: "web" }, StyleSheet: { create: styles => styles }, View: "View", Pressable: "Pressable",
    Text: "Text", TextInput: "TextInput", ScrollView: "ScrollView", Modal: "Modal", ActivityIndicator: "ActivityIndicator",
    Image: { getSize: (_, done) => done(640, 480) }, Animated: {},
  }));
  mock.module("@getpaseo/plugin/client", () => ({
    useRpc(spec) {
      assert.ok(["route.get", "plan.read_image"].includes(spec.name), spec.name);
      return input => {
        calls.push([spec.name, input]);
        return spec.name === "route.get" ? { book } : { dataUrl: "data:image/png;base64,fixture" };
      };
    },
    useSubscription(spec, input, callback) {
      assert.equal(spec.name, "route.watch");
      assert.deepEqual(input, { workspaceId: "root" });
      pushRoute = callback;
    },
    usePaseo: () => ({}), useWorkspace: () => "idle", useAgents: () => [], useWorkspaces: () => [],
  }));
  mock.module("@tanstack/react-query", () => ({
    useQuery: options => options.enabled === false ? {} : { data: options.queryFn() },
  }));
  const { ProgressMapPanel } = await import("./client/progress-map-panel.tsx");
  const { TaskRouteView } = await import("./client/task-route-view.tsx");
  for (const embedded of [true, false]) {
    slots.clear();
    calls.length = 0;
    const manual = { id: "m", kind: "manual", passed: false, text: "布局", evidence: "对比证据", howToVerify: ["核对边距"] };
    const thing = {
      id: "item", title: "任务", goal: "目标内容", method: "方案内容", summary: "进度内容",
      steps: [{ id: "s", status: "done", title: "第一步", handoff: "样稿", assignments: [],
        acceptanceCriteria: [manual], verification: { summary: "步骤结果", screenshots: [] } }],
      acceptanceCriteria: [manual, { ...manual, id: "p", passed: true, howToVerify: ["已验步骤"] }],
      decisions: [{ text: "保留间距", at: "2026-01-01", stepId: "s" }],
      reviewStatus: "pending", reviewId: "version", report: {
        summary: "报告内容", leftovers: ["兼容性遗留"],
        screenshots: ["A", "B"].map(path => ({ path, caption: path, criterionIds: ["m"] })),
      },
    };
    book = { revision: 1, taskRootWorkspaceId: "root", focusThingId: "item", things: [
      thing, { ...thing, id: "past", reviewStatus: "accepted", goal: "历史目标" },
      { ...thing, id: "pause", closedAt: "2026-01-01", closeReason: "paused", reviewStatus: "none", report: null },
    ] };
    const before = structuredClone(book);
    const props = { workspaceId: "root", theme: { colors: {} }, ...(embedded ? { embedded } : { host: { id: "fixture" } }) };
    function render() {
      const nodes = new Map(), text = [];
      function walk(el, location) {
        if (Array.isArray(el)) return el.forEach((child, i) => walk(child, location + "/" + i));
        if (typeof el === "string") text.push(el);
        if (!React.isValidElement(el)) return;
        if (typeof el.type === "function") {
          path = location + "/" + el.type.name + "/" + el.key;
          cursor = 0;
          return walk(el.type(el.props), path);
        }
        const p = el.props;
        assert.equal(p.onContextMenu, undefined);
        assert.equal(p.onLongPress, undefined);
        assert.notEqual(el.type, "TextInput");
        if (p.children === "在办公室验收会核对") {
          assert.equal(el.type, "Text");
          assert.equal(p.onPress, undefined);
        }
        if (p.testID) nodes.set(p.testID, p);
        if (p.accessibilityLabel) nodes.set(p.accessibilityLabel, p);
        walk(p.children, location + "/children");
      }
      walk(React.createElement(embedded ? TaskRouteView : ProgressMapPanel, props), "root");
      const content = text.join(" ");
      assert.doesNotMatch(content, /打回|撤销确认|没问题|验收通过|发给 Leader|和 Leader 立下目标|更多操作|分屏/);
      for (const id of ["route-menu-button", "route-context-menu", "task-progress-map-review", "task-progress-map-approve",
        "task-progress-map-reject", "report-criterion-ok", "report-criterion-bad"]) assert.ok(!nodes.has(id), id);
      return { nodes, content };
    }
    function press(id) {
      const p = render().nodes.get(id);
      assert.ok(p?.onPress && !p.disabled, id);
      p.onPress({ stopPropagation() {} });
    }
    render();
    await Promise.resolve();
    render();
    const initial = render();
    for (const label of ["目标内容", "第一步", "进度内容", "报告内容", "对比证据", "核对边距", "在办公室验收会核对"]) {
      assert.ok(initial.content.includes(label), label);
    }
    press("route-method-toggle");
    assert.match(render().content, /方案内容/);
    press("report-details-toggle");
    assert.match(render().content, /兼容性遗留.*保留间距/);
    press("report-figure-1");
    render();
    press("放大截图：B");
    assert.ok(render().nodes.has("task-progress-map-lightbox"));
    press("lightbox-prev");
    assert.equal(render().nodes.get("lightbox-prev").disabled, true);
    press("关闭截图");
    assert.ok(!render().nodes.has("task-progress-map-lightbox"));
    render().nodes.get("report-criterion-1").children[0].props.onPress();
    assert.match(render().content, /已验步骤/);
    press("route-step-toggle-s");
    assert.match(render().content, /步骤结果.*核对边距/);
    press("route-shelf-结束");
    press("route-ledger-row-past");
    assert.match(render().content, /历史目标/);
    assert.doesNotMatch(render().content, /在办公室验收会核对/);
    press("route-shelf-暂缓");
    press("route-ledger-row-pause");
    assert.ok(render().nodes.has("route-of-pause"));
    assert.match(render().content, /核对边距/);
    assert.deepEqual(book, before);
    assert.deepEqual(calls.filter(([name]) => name !== "plan.read_image"), [["route.get", { workspaceId: "root" }]]);
    assert.ok(calls.some(([name, input]) => name === "plan.read_image" && input.path === "B"));
    pushRoute({ book: { ...book, revision: 2, things: [] } });
    assert.match(render().content, /暂无进展记录/);
  }
}

test("embedded and workspace maps browse reports, images and history using only reads", () => {
  const child = spawnSync(process.execPath, ["-e", "await (" + exercisePanel.toString() + ")()"], {
    encoding: "utf8", timeout: 15000,
  });
  assert.ifError(child.error);
  assert.equal(child.status, 0, child.stderr);
});
