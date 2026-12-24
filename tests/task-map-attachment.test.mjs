import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildTaskMapDigest,
  sameAsLastLine,
  sameAsLastText,
  summarizeThing,
  TASK_MAP_DIGEST_MAX_LINES,
} from "../server/task-map-digest.ts";
import { isLeaderWorkspace, looksLikeLeader, taskMapMetadataPatch } from "../server/task-map-leader.ts";
import { readTaskMapMetadata, TASK_MAP_META_KEY } from "../shared/task-map-contracts.ts";

const leader = { agentId: "a1", workspaceId: "w1" };
const agent = (metadata) => ({ id: "a1", workspaceId: "w1", background: false, parentAgentId: null, metadata });
const root = { parentWorkspaceId: null, metadata: {} };

test("stamps a Leader that has no key yet", () => {
  assert.deepEqual(taskMapMetadataPatch(agent({}), root, true), { [TASK_MAP_META_KEY]: leader });
});

test("leaves an already-correct Leader untouched, including its digest hash", () => {
  const withHash = { [TASK_MAP_META_KEY]: { ...leader, lastDigestHash: "h", lastDigestAt: "t" } };
  assert.equal(taskMapMetadataPatch(agent(withHash), root, true), null);
  assert.equal(readTaskMapMetadata(agent(withHash).metadata).lastDigestHash, "h");
});

test("rewrites a stale key for a Leader", () => {
  const stale = { agentId: "a1", workspaceId: "old" };
  assert.deepEqual(taskMapMetadataPatch(agent({ [TASK_MAP_META_KEY]: stale }), root, true), { [TASK_MAP_META_KEY]: leader });
});

test("removes the key from a non-Leader and does not touch one without it", () => {
  assert.deepEqual(taskMapMetadataPatch(agent({ [TASK_MAP_META_KEY]: leader }), root, false), { [TASK_MAP_META_KEY]: null });
  assert.equal(taskMapMetadataPatch(agent({ keep: 1 }), root, false), null);
});

test("an agent in a sub-workspace loses the key even if it looks like a Leader", () => {
  const sub = { parentWorkspaceId: "p", metadata: {} };
  assert.deepEqual(taskMapMetadataPatch(agent({ [TASK_MAP_META_KEY]: leader }), sub, true), { [TASK_MAP_META_KEY]: null });
});

test("only top-level foreground agents look like Leaders", () => {
  assert.equal(looksLikeLeader(agent({})), true);
  assert.equal(looksLikeLeader({ ...agent({}), background: true }), false);
  assert.equal(looksLikeLeader({ ...agent({}), parentAgentId: "p" }), false);
});

test("readTaskMapMetadata rejects malformed values", () => {
  assert.equal(readTaskMapMetadata({ [TASK_MAP_META_KEY]: "x" }), null);
  assert.equal(readTaskMapMetadata({ [TASK_MAP_META_KEY]: { agentId: "a" } }), null);
  assert.equal(readTaskMapMetadata(undefined), null);
});

test("sub-workspaces are not Leader workspaces", () => {
  assert.equal(isLeaderWorkspace({ parentWorkspaceId: "p", metadata: {} }), false);
  assert.equal(isLeaderWorkspace({ parentWorkspaceId: null, metadata: { "paseo.taskParentWorkspaceId": "p" } }), false);
  assert.equal(isLeaderWorkspace({ parentWorkspaceId: null, metadata: {} }), true);
});

const NOW = new Date("2026-12-23T12:00:00.000Z");
const SOURCE_NOTE = "（以下为插件自动附带的进展图待办，不是用户输入）";

const step = (title, status = "todo", extra = {}) => ({
  id: title, title, handoff: "", status, assignments: [], waitingOnUser: null, acceptanceCriteria: [], ...extra,
});
const thing = (title, steps, extra = {}) => ({
  id: title, title, steps, reviewStatus: "none", closedAt: null, closeReason: null, updatedAt: NOW.toISOString(), ...extra,
});
const line = (steps, title = "T", extra = {}) => summarizeThing(thing(title, steps, extra), NOW).line;
const book = (...things) => ({ things });

test("a route in progress is labelled with the step position and shows the current step", () => {
  assert.equal(
    line([step("a", "done"), step("b", "doing"), step("c")], "spike"),
    "- [第 2/3 步] spike · 当前：b",
  );
  // Started but nothing finished yet still counts as walking the route.
  assert.equal(line([step("a", "doing"), step("b")]), "- [第 1/2 步] T · 当前：a");
  // A failed step is the current one until it is redone.
  assert.equal(line([step("a", "done"), step("b", "failed")]), "- [第 2/2 步] T · 当前：b");
});

test("the current step's handoff is shown and clipped", () => {
  assert.equal(
    line([step("a", "done"), step("b", "doing", { handoff: "可用的接口" })]),
    "- [第 2/2 步] T · 当前：b · 交出 → 可用的接口",
  );
  const long = "长".repeat(80);
  assert.equal(
    line([step("a", "doing", { handoff: long })]),
    `- [第 1/1 步] T · 当前：a · 交出 → ${"长".repeat(60)}…`,
  );
});

test("pending review wins over route state and hides the current step", () => {
  assert.equal(line([step("a", "done")], "T", { reviewStatus: "pending" }), "- [待验收] T");
  assert.equal(line([step("a", "doing")], "T", { reviewStatus: "pending" }), "- [待验收] T");
});

test("an unstarted route is 待开始, even with no steps", () => {
  assert.equal(line([step("a"), step("b")]), "- [待开始] T · 当前：a");
  assert.equal(line([]), "- [待开始] T");
});

test("rejected is named, accepted is dropped", () => {
  assert.equal(line([step("a", "done")], "T", { reviewStatus: "rejected" }), "- [验收未通过] T");
  assert.equal(
    line([step("a", "done"), step("b", "doing")], "T", { reviewStatus: "rejected" }),
    "- [验收未通过] T · 当前：b",
  );
  assert.equal(summarizeThing(thing("T", [step("a", "done")], { reviewStatus: "accepted" }), NOW), null);
});

test("all steps done without a submission means 该提审了 N/M", () => {
  assert.equal(line([step("a", "done"), step("b", "done")]), "- [该提审了 2/2] T");
  assert.equal(line([step("a", "done")], "T", { reviewStatus: "pending" }), "- [待验收] T");
  assert.equal(line([step("a", "done")], "T", { reviewStatus: "rejected" }), "- [验收未通过] T");
});

test("a thing untouched for days is flagged, counted from updatedAt", () => {
  const old = { updatedAt: "2026-12-18T12:00:00.000Z" };
  assert.equal(line([step("a", "doing")], "T", old).endsWith("· 5 天未动"), true);
  const fresh = { updatedAt: "2026-12-22T12:00:00.000Z" };
  assert.equal(line([step("a", "doing")], "T", fresh).includes("天未动"), false);
  const borderline = { updatedAt: "2026-12-20T12:00:00.000Z" };
  assert.equal(line([step("a", "doing")], "T", borderline).endsWith("· 3 天未动"), true);
  assert.equal(summarizeThing({ ...thing("T", [step("a", "doing")]), updatedAt: undefined }, NOW).line.includes("天未动"), false);
});

test("waitingOnUser notes on steps surface as 等你 and are collected on the summary", () => {
  const summary = summarizeThing(
    thing("闭环", [
      step("a", "doing", { handoff: "成品", waitingOnUser: "确认用方案 A" }),
      step("b", "todo", { waitingOnUser: "选数据库" }),
    ], { updatedAt: "2026-12-20T12:00:00.000Z" }),
    NOW,
  );
  assert.deepEqual(summary.waiting, ["确认用方案 A", "选数据库"]);
  assert.equal(
    summary.line,
    "- [第 1/2 步] 闭环 · 当前：a · 交出 → 成品 · 等你：确认用方案 A；选数据库 · 3 天未动",
  );
});

test("digest opens on its own lines with a source note and counts only open things", () => {
  const { text, body, count } = buildTaskMapDigest(book(
    thing("A", [step("x", "doing")]),
    thing("B", [step("x", "done")], { reviewStatus: "accepted" }),
    thing("C", [step("x")], { closedAt: "2026-01-01", closeReason: "dropped" }),
    thing("D", [step("x")], { closedAt: "2026-01-01", closeReason: "superseded" }),
  ), NOW);
  assert.equal(count, 1);
  assert.equal(text, `\n\n${SOURCE_NOTE}\n${body}`);
  assert.equal(body, "📋 进展图待办\n事\n- [第 1/1 步] A · 当前：x");
  assert.doesNotMatch(body, /- \[.*\] [BCD]/);
});

test("empty digest still carries the source note", () => {
  const { text, count, body } = buildTaskMapDigest({ things: [] }, NOW);
  assert.equal(count, 0);
  assert.equal(body, "📋 进展图待办：当前没有未完成的事");
  assert.match(text, /^\n\n（以下为插件自动附带[^\n]*\n📋 进展图待办：当前没有未完成的事$/);
  // Only accepted/dropped things also read as empty.
  assert.equal(
    buildTaskMapDigest(book(thing("B", [], { reviewStatus: "accepted" })), NOW).body,
    "📋 进展图待办：当前没有未完成的事",
  );
});

test("paused things take exactly one line; superseded and dropped ones disappear", () => {
  const closed = (title, closeReason) => thing(title, [step("x")], { closedAt: "2026-12-22T12:00:00.000Z", closeReason });
  const { body, pausedCount, count } = buildTaskMapDigest(book(
    thing("在推进", [step("x", "doing")]),
    closed("旧A", "paused"),
    closed("旧B", "paused"),
    closed("被取代", "superseded"),
    closed("不做了", "dropped"),
  ), NOW);
  assert.equal(pausedCount, 2);
  assert.equal(count, 1);
  const lines = body.split("\n");
  assert.equal(lines.filter((l) => l.startsWith("暂缓")).length, 1);
  assert.equal(lines.at(-1), "暂缓 2：旧A、旧B");
  assert.doesNotMatch(body, /被取代|不做了/);
});

test("only paused things still print the header and the 暂缓 line", () => {
  const { body, count } = buildTaskMapDigest(book(
    thing("先放着", [step("x")], { closedAt: "2026-12-22T12:00:00.000Z", closeReason: "paused" }),
  ), NOW);
  assert.equal(count, 0);
  assert.equal(body, "📋 进展图待办\n事\n暂缓 1：先放着");
});

test("a pause older than a week gets its own ask-the-user line, newer pauses keep the count", () => {
  const paused = (title, closedAt) => thing(title, [step("x")], { closedAt, closeReason: "paused" });
  const { body, pausedCount } = buildTaskMapDigest(book(
    thing("在推进", [step("x", "doing")]),
    paused("老暂停", "2026-12-01T12:00:00.000Z"),
    paused("新暂停", "2026-12-22T12:00:00.000Z"),
  ), NOW);
  assert.equal(pausedCount, 2);
  const lines = body.split("\n");
  assert.equal(lines.at(-2), "暂缓满一周：老暂停——问一次用户还要不要");
  assert.equal(lines.at(-1), "暂缓 1：新暂停");
});

test("many paused titles are capped to one line", () => {
  const things = [1, 2, 3, 4, 5, 6, 7].map((n) =>
    thing(`暂${n}`, [step("x")], { closedAt: "2026-12-22T12:00:00.000Z", closeReason: "paused" }));
  const { body } = buildTaskMapDigest({ things }, NOW);
  assert.equal(body.split("\n").at(-1), "暂缓 7：暂1、暂2、暂3、暂4、暂5等");
});

test("a doing step whose Worker ended is flagged, live and unbound ones are not", () => {
  const worker = (title, workerAgentId, status = "doing") => ({ title, workerAgentId, status });
  const inactive = new Set(["w-done"]);
  const summarize = (assignments, stepStatus = "doing", ids = inactive) =>
    summarizeThing(thing("T", [step("s", stepStatus, { assignments })]), NOW, ids)?.line;

  assert.equal(
    summarize([worker("写代码", "w-done")]),
    "- [第 1/1 步] T · 当前：s · 执行中？Worker 已结束：写代码",
  );
  assert.equal(summarize([worker("写代码", "w-live")]), "- [第 1/1 步] T · 当前：s");
  assert.equal(
    summarize([worker("活", "w-live"), worker("死", "w-done"), worker("也死", "w-done")]),
    "- [第 1/1 步] T · 当前：s · 执行中？Worker 已结束：死、也死",
  );
  // Unbound, finished, not-doing steps, or no status passed at all: never flagged.
  assert.doesNotMatch(summarize([worker("裸", null)]), /Worker/);
  assert.doesNotMatch(summarize([worker("完", "w-done", "done")]), /Worker/);
  assert.doesNotMatch(summarize([worker("还没开始", "w-done", "todo")], "todo"), /Worker/);
  assert.doesNotMatch(summarize([worker("写代码", "w-done")], "doing", null), /Worker/);
  // Long lists are truncated.
  const many = ["1", "2", "3", "4"].map((n) => worker(n, "w-done"));
  assert.match(summarize(many), /Worker 已结束：1、2、3等$/);
});

test("the body folds to the line budget and waiting-on-user things sort ahead of plain ones", () => {
  const things = [];
  for (let i = 1; i <= 14; i++) {
    things.push(thing(`事${i}`, [step("x", "doing", i % 5 === 0 ? { waitingOnUser: `等${i}` } : {})]));
  }
  const { body, count, folded } = buildTaskMapDigest({ things }, NOW);
  const lines = body.split("\n");
  assert.equal(count, 14);
  assert.ok(folded > 0);
  assert.ok(lines.length <= TASK_MAP_DIGEST_MAX_LINES, `body has ${lines.length} lines`);
  assert.equal(lines.at(-1), `另有 ${folded} 项，task_map_get 查看`);
  // Waiting things (5, 10) lead the list even though they are not first in the book.
  assert.match(lines[2], /事5 /);
  assert.match(lines[3], /事10 /);
  assert.match(lines[4], /事1 /);
  // Nothing waiting on the user is ever folded away.
  assert.match(body, /等你：等5/);
  assert.match(body, /等你：等10/);
});

test("ordering: 待验收, 验收未通过, then waiting, 该提审了, plain in progress, 待开始", () => {
  const { body } = buildTaskMapDigest(book(
    thing("待开始的", [step("x")]),
    thing("普通推进", [step("x", "doing")]),
    thing("该提审的", [step("x", "done")]),
    thing("等你的", [step("x", "doing", { waitingOnUser: "选" })]),
    thing("被打回的", [step("x", "done")], { reviewStatus: "rejected" }),
    thing("等验收的", [step("x", "done")], { reviewStatus: "pending" }),
  ), NOW);
  const order = body.split("\n").filter((l) => l.startsWith("- ")).map((l) => l.match(/\] (\S+)/)[1]);
  assert.deepEqual(order, ["等验收的", "被打回的", "等你的", "该提审的", "普通推进", "待开始的"]);
});

test("the hash tracks content: identical books hash equal, changed books differ", () => {
  const things = [thing("A", [step("x", "doing")])];
  const first = buildTaskMapDigest({ things }, NOW);
  const again = buildTaskMapDigest({ things: structuredClone(things) }, NOW);
  assert.equal(first.hash, again.hash);
  const changed = buildTaskMapDigest({ things: [{ ...things[0], title: "A2" }] }, NOW);
  assert.notEqual(first.hash, changed.hash);
  const progressed = buildTaskMapDigest({ things: [thing("A", [step("x", "done")])] }, NOW);
  assert.notEqual(first.hash, progressed.hash);
});

test("the unchanged notice is a single attachment-shaped line with thing and waiting counts", () => {
  const digest = buildTaskMapDigest(book(
    thing("A", [step("x", "doing", { waitingOnUser: "选 A" })]),
    thing("B", [step("y", "doing")]),
  ), NOW);
  assert.equal(digest.count, 2);
  assert.equal(digest.waitingCount, 1);
  assert.equal(sameAsLastLine(digest), "进展图待办与上一条相同（事 2 · 等你 1）");
  assert.equal(sameAsLastText(digest), `\n\n${SOURCE_NOTE}\n${sameAsLastLine(digest)}`);
});
