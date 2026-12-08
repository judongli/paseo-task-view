import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { AgendaStore } from "../server/agenda-store.ts";
import { createSecretaryAgentTools } from "../server/secretary-agent.ts";
import { SECRETARY_ROLE_LABEL, SECRETARY_ROLE_VALUE } from "../shared/secretary-contracts.ts";

const at = (minute) => `2026-01-10T12:${String(minute).padStart(2, "0")}:00.000Z`;
const workspace = (id, fields = {}) => ({
  id,
  name: id,
  title: `Task: ${id}`,
  projectDisplayName: "Example project",
  status: "idle",
  ...fields,
});
const agent = (id, workspaceId, fields = {}) => ({
  id,
  workspaceId,
  status: "idle",
  updatedAt: at(15),
  ...fields,
});
const timelineEntry = (type, text, timestamp) => ({ item: { type, text }, timestamp });
const page = (entries) => ({ entries, pageInfo: { hasMore: false, nextCursor: null } });

function harness({ workspaces, agents, timelines, savedFeed = {}, readMarkers = {}, plans = [] }) {
  const reads = [];
  const agenda = {
    getReadMarkers: async () => readMarkers,
    getSavedFeedItems: async () => savedFeed,
  };
  const tools = createSecretaryAgentTools(agenda, { listPlanSummaries: async () => plans }, {});
  const context = {
    signal: new AbortController().signal,
    paseo: {
      workspaces: { list: async () => page(workspaces) },
      agents: {
        list: async () => page(agents.map((entry) => ({ agent: entry }))),
        ref(id) {
          return {
            timeline: {
              async refetch(options) {
                reads.push({ id, options });
                const stored = timelines[id];
                const result = typeof stored === "function" ? await stored(options) : stored;
                if (result instanceof Error) throw result;
                if (result && !Array.isArray(result)) return result;
                return { ...page(result ?? []), hasOlder: false, startCursor: null };
              },
            },
          };
        },
      },
    },
  };
  async function call(name, input = {}) {
    const tool = tools.find((candidate) => candidate.name === name);
    assert.ok(tool, `Missing registered tool: ${name}`);
    return tool.execute(tool.input.parse(input), context);
  }
  return { call, reads, tools };
}

const overview = "secretary_tasks_overview";
const readConversation = "secretary_read_leader_messages";

test("overview preserves task fields and selects the current root Leader's latest readable conversation", async () => {
  const user = "u".repeat(300);
  const assistant = "a".repeat(700);
  const { call, reads } = harness({
    workspaces: [
      workspace("primary", { title: " Primary task " }),
      workspace("child", { parentWorkspaceId: "primary" }),
      workspace("linked", { metadata: { "paseo.taskParentWorkspaceId": "primary" } }),
      workspace("background", { background: true }),
      workspace("paused", { metadata: { "paseo.taskBucket": "paused" } }),
      workspace("completed", { metadata: { "paseo.taskBucket": "completed" } }),
    ],
    agents: [
      agent("leader", "primary"),
      agent("old-leader", "primary", { updatedAt: at(10) }),
      agent("helper", "primary", { updatedAt: at(20), labels: { "paseo.parent-agent-id": "leader" } }),
      agent("secretary", "primary", { updatedAt: at(25), labels: { [SECRETARY_ROLE_LABEL]: SECRETARY_ROLE_VALUE } }),
      agent("internal-worker", "primary", { updatedAt: at(26), internal: true }),
      agent("child-leader", "child"),
      agent("linked-leader", "linked"),
      agent("background-leader", "background"),
      agent("paused-leader", "paused"),
      agent("completed-leader", "completed"),
    ],
    timelines: {
      leader: [
        timelineEntry("assistant", "Previous assistant message", at(2)),
        { item: { type: "user", parts: [{ text: user }] }, timestamp: at(4) },
        { item: { type: "assistant_message", content: assistant, timestamp: at(5) }, timestamp: at(6) },
        timelineEntry("tool_call", "Ignore unrelated tool text", at(7)),
        timelineEntry("assistant_message", "  ", at(8)),
      ],
    },
    plans: [{ taskRootWorkspaceId: "primary", done: 2, total: 3, goalStatus: "pending_review", goalTitle: "Review" }],
    readMarkers: { primary: at(3) },
  });
  const { count, tasks } = JSON.parse((await call(overview, { includeCompleted: false })).text);
  assert.equal(count, 1);
  assert.equal(tasks.length, 1);
  const [task] = tasks;
  assert.equal(task.workspaceId, "primary");
  assert.equal(task.title, "Primary task");
  assert.equal(task.project, "Example project");
  assert.equal(task.status, "idle");
  assert.equal(task.leaderAgentId, "leader");
  assert.equal(task.planProgress, "2/3");
  assert.equal(task.goalStatus, "pending_review");
  assert.equal(task.goalTitle, "Review");
  assert.ok(/^a{599,600}…$/.test(task.lastLeaderMessage), "overview bounds the assistant excerpt");
  assert.ok(/^u{259,260}…$/.test(task.lastUserMessage), "overview bounds the user excerpt");
  assert.equal(task.lastLeaderMessageAt, at(5));
  assert.equal(task.unread, true);
  assert.deepEqual(reads.map(({ id }) => id), ["leader"]);
});

test("overview isolates timeline failures, falls back to saved messages, and clears unread after a read or reply", async () => {
  let healthyLeaderReadStarted = false;
  const { call, reads } = harness({
    workspaces: ["failed", "empty", "answered", "read", "silent"].map((id) => workspace(id)),
    agents: ["failed", "empty", "answered", "read", "silent"].map((id) => agent(`leader-${id}`, id)),
    timelines: {
      async "leader-failed"() {
        await Promise.resolve();
        healthyLeaderReadStarted = reads.some(({ id }) => id === "leader-answered");
        throw new Error("Timeline temporarily unavailable");
      },
      "leader-empty": [],
      "leader-answered": [
        timelineEntry("assistant_message", "Which approach should I take?", at(6)),
        timelineEntry("user_message", "Use the first approach.", at(9)),
      ],
      "leader-read": [timelineEntry("assistant_message", "Review ready", at(7))],
    },
    savedFeed: {
      failed: { lastLeaderMessage: "Saved draft is ready", updatedAt: at(7) },
      empty: { summary: "Saved fallback summary", updatedAt: at(8) },
    },
    readMarkers: { failed: at(3), read: at(7) },
  });
  const { tasks } = JSON.parse((await call(overview)).text);
  assert.equal(healthyLeaderReadStarted, true, "other timeline reads start before the failing one finishes");
  const byId = Object.fromEntries(tasks.map((task) => [task.workspaceId, task]));
  assert.equal(byId.failed.lastLeaderMessage, "Saved draft is ready");
  assert.equal(byId.failed.lastLeaderMessageAt, at(7));
  assert.equal(byId.failed.unread, true);
  assert.equal(byId.empty.lastLeaderMessage, "Saved fallback summary");
  assert.equal(byId.empty.lastLeaderMessageAt, at(8));
  assert.equal(byId.answered.lastUserMessage, "Use the first approach.");
  assert.equal(byId.answered.unread, false);
  assert.equal(byId.read.lastLeaderMessage, "Review ready");
  assert.equal(byId.read.unread, false);
  assert.equal(byId.silent.lastLeaderMessage, null);
  assert.equal(byId.silent.lastLeaderMessageAt, null);
  assert.equal(byId.silent.unread, false);
});

test("AgendaStore preserves summary text from an existing archived Secretary feed", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "secretary-leader-feed-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(path.join(directory, "secretary-feed.json"), JSON.stringify({
    primary: {
      workspaceId: "primary",
      workspaceTitle: "Primary task",
      projectDisplayName: "Example project",
      kind: "attention",
      summary: "Saved fallback summary",
      updatedAt: at(8),
    },
  }));
  const store = new AgendaStore(path.join(directory, "agenda.json"));
  const { primary } = await store.getSavedFeedItems();
  await store.saveFeedItems([{ ...primary, summary: undefined, updatedAt: at(12) }]);
  const savedFeed = await new AgendaStore(path.join(directory, "agenda.json")).getSavedFeedItems();
  const { call } = harness({
    workspaces: [workspace("primary")],
    agents: [agent("leader", "primary")],
    timelines: { leader: [] },
    savedFeed,
  });
  const [task] = JSON.parse((await call(overview)).text).tasks;
  assert.equal(task.lastLeaderMessage, "Saved fallback summary");
  assert.equal(task.lastLeaderMessageAt, at(8));
});

test("a partial feed refresh retains the archived conversation and its true timestamp", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "secretary-leader-feed-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const agendaFile = path.join(directory, "agenda.json");
  const store = new AgendaStore(agendaFile);
  const item = {
    workspaceId: "primary",
    workspaceTitle: "Primary task",
    projectDisplayName: "Example project",
    kind: "attention",
    lastLeaderMessage: "Which option should I use?",
    lastLeaderMessageAt: at(8),
    lastUserMessage: "Please propose an option.",
    updatedAt: at(9),
  };
  await store.saveFeedItems([item]);
  await store.saveFeedItems([{
    ...item,
    lastLeaderMessage: null,
    lastLeaderMessageAt: null,
    lastUserMessage: null,
    updatedAt: at(12),
  }]);
  const { primary } = await new AgendaStore(agendaFile).getSavedFeedItems();
  assert.equal(primary.lastLeaderMessage, item.lastLeaderMessage);
  assert.equal(primary.lastUserMessage, item.lastUserMessage);
  assert.equal(primary.lastLeaderMessageAt, at(8));
  assert.equal(primary.updatedAt, at(12));
});

test("overview looks behind the active turn and keeps readable user text if fetching older entries fails", async () => {
  const cursor = { epoch: "example-epoch", seq: 50 };
  const tail = {
    entries: [
      timelineEntry("user_message", "Go with the alternate approach.", at(8)),
      timelineEntry("tool_call", "In progress", at(9)),
    ],
    hasOlder: true,
    startCursor: cursor,
  };
  const { call, reads } = harness({
    workspaces: [workspace("live"), workspace("partial")],
    agents: [agent("live-leader", "live"), agent("partial-leader", "partial")],
    timelines: {
      "live-leader": (options) => options.direction === "tail" ? tail : ({
        entries: [timelineEntry("assistant_message", "Which approach should I take?", at(7))],
        hasOlder: false,
        startCursor: null,
      }),
      "partial-leader": (options) => options.direction === "tail" ? tail : new Error("Earlier page unavailable"),
    },
    savedFeed: { partial: { lastLeaderMessage: "Earlier archived question", updatedAt: at(6) } },
  });
  const { tasks } = JSON.parse((await call(overview)).text);
  const byId = Object.fromEntries(tasks.map((task) => [task.workspaceId, task]));
  assert.equal(byId.live.lastLeaderMessage, "Which approach should I take?");
  assert.equal(byId.live.lastLeaderMessageAt, at(7));
  assert.equal(byId.partial.lastLeaderMessage, "Earlier archived question");
  assert.equal(byId.partial.lastLeaderMessageAt, at(6));
  for (const task of tasks) {
    assert.equal(task.lastUserMessage, "Go with the alternate approach.");
    assert.equal(task.unread, false);
  }
  for (const id of ["live-leader", "partial-leader"]) {
    const pages = reads.filter((read) => read.id === id).map(({ options }) => options);
    assert.deepEqual(pages.map(({ direction }) => direction), ["tail", "before"]);
    assert.deepEqual(pages[1].cursor, cursor);
  }
});

test("read messages resolves a Leader by agent ID or workspace ID and returns recent user and assistant text in order", async () => {
  const long = "x".repeat(5000);
  const { call, reads } = harness({
    workspaces: [workspace("primary")],
    agents: [
      agent("leader", "primary"),
      agent("older", "primary", { updatedAt: at(9) }),
    ],
    timelines: {
      leader: [
        timelineEntry("user_message", "Old request", at(1)),
        timelineEntry("assistant_message", "First response", at(2)),
        { item: { type: "user", message: "Follow-up", timestamp: at(3) } },
        timelineEntry("tool_call", "Not a conversation turn", at(4)),
        { item: { type: "assistant", parts: [{ text: "  " }, { text: long }] }, timestamp: at(5) },
        timelineEntry("assistant_message", "Final note"),
      ],
    },
  });
  const byAgent = JSON.parse((await call(readConversation, { agentId: "leader", limit: 3 })).text);
  const byWorkspace = JSON.parse((await call(readConversation, { workspaceId: "primary", limit: 3 })).text);
  assert.deepEqual(byWorkspace, byAgent);
  assert.equal(byAgent.ok, true);
  assert.equal(byAgent.workspaceId, "primary");
  assert.equal(byAgent.workspaceTitle, "Task: primary");
  assert.equal(byAgent.agentId, "leader");
  assert.equal(byAgent.messageCount, 3);
  assert.deepEqual(byAgent.messages.map(({ role, timestamp }) => [role, timestamp]), [
    ["user", at(3)],
    ["assistant", at(5)],
    ["assistant", null],
  ]);
  assert.equal(byAgent.messages[0].text, "Follow-up");
  assert.match(byAgent.messages[1].text, /^x{3999,4000}…?$/);
  assert.ok(byAgent.messages[1].text.length <= 4000);
  assert.equal(byAgent.messages[2].text, "Final note");
  assert.deepEqual(reads.map(({ id }) => id), ["leader", "leader"]);
  assert.ok(reads.every(({ options }) => options.direction === "tail"));
});

test("read messages defaults to six results and handles an explicit limit of one", async () => {
  const { call, tools } = harness({
    workspaces: [workspace("primary")],
    agents: [agent("leader", "primary")],
    timelines: {
      leader: Array.from({ length: 24 }, (_, i) =>
        timelineEntry(i % 2 ? "assistant_message" : "user_message", `Message ${i}`, at(i)),
      ),
    },
  });
  const result = async (limit) => JSON.parse((await call(
    readConversation,
    { workspaceId: "primary", ...(limit === undefined ? {} : { limit }) },
  )).text);
  const recent = await result();
  assert.equal(recent.messageCount, 6);
  assert.equal(recent.messages[0].text, "Message 18");
  assert.equal(recent.messages[5].text, "Message 23");
  assert.equal((await result(20)).messageCount, 20);
  assert.deepEqual((await result(1)).messages, [
    { role: "assistant", text: "Message 23", timestamp: at(23) },
  ]);
  const { input } = tools.find(({ name }) => name === readConversation);
  assert.equal(input.safeParse({ agentId: "leader", limit: 0 }).success, false);
  assert.equal(input.safeParse({ agentId: "leader", limit: 21 }).success, false);
});

test("read messages uses earlier timeline pages when tool activity fills the tail", async () => {
  const cursor = { epoch: "example-epoch", seq: 50 };
  const { call, reads } = harness({
    workspaces: [workspace("primary")],
    agents: [agent("leader", "primary")],
    timelines: {
      leader(options) {
        if (options.direction === "tail") {
          return {
            entries: [
              timelineEntry("tool_call", "Ignored tool activity", at(5)),
              timelineEntry("assistant_message", "Review ready", at(6)),
            ],
            hasOlder: true,
            startCursor: cursor,
          };
        }
        assert.equal(options.direction, "before");
        assert.deepEqual(options.cursor, cursor);
        return {
          entries: [
            timelineEntry("user_message", "Older request", at(2)),
            timelineEntry("user_message", "Please review", at(4)),
          ],
          hasOlder: false,
          startCursor: null,
        };
      },
    },
  });
  const result = JSON.parse((await call(readConversation, { agentId: "leader", limit: 2 })).text);
  assert.equal(result.messageCount, 2);
  assert.deepEqual(result.messages, [
    { role: "user", text: "Please review", timestamp: at(4) },
    { role: "assistant", text: "Review ready", timestamp: at(6) },
  ]);
  assert.deepEqual(reads.map(({ options }) => options.direction), ["tail", "before"]);
});

test("read messages returns explicit errors for missing or mismatched IDs and does not read non-Leaders", async () => {
  const { call, reads } = harness({
    workspaces: [workspace("one"), workspace("two"), workspace("child", { parentWorkspaceId: "one" })],
    agents: [
      agent("leader", "one"),
      agent("child-agent", "child"),
      agent("helper", "one", { labels: { "paseo.parent-agent-id": "leader" } }),
      agent("secretary", "one", { labels: { [SECRETARY_ROLE_LABEL]: SECRETARY_ROLE_VALUE } }),
      agent("internal-worker", "one", { updatedAt: at(26), internal: true }),
    ],
    timelines: {},
  });
  for (const input of [
    {},
    { workspaceId: "missing" },
    { workspaceId: "two" },
    { workspaceId: "two", agentId: "leader" },
    { agentId: "missing" },
    { agentId: "helper" },
    { agentId: "secretary" },
    { agentId: "internal-worker" },
    { agentId: "child-agent" },
  ]) {
    const result = await call(readConversation, input);
    assert.equal(result.isError, true, JSON.stringify(input));
    assert.ok(result.text?.trim(), JSON.stringify(input));
  }
  assert.deepEqual(reads, []);
});
