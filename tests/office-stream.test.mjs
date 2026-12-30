import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Office } from "../server/office.ts";
import {
  createOfficeStreamHandler,
  extractStreamingReplyText,
  mergeAssistantStreamRaw,
} from "../server/office-stream.ts";
import {
  applyOfficeStreamEvent,
  officeStreamEventSchema,
  resolveVisibleOfficeStreamPreview,
} from "../shared/office-stream.ts";

function createStreamFixture(t) {
  let dir;
  let room;
  const agents = [
    { id: "S", labels: { "paseo.role": "secretary" } },
    { id: "L", workspaceId: "w" },
    { id: "OTHER", workspaceId: "o" },
  ];
  const workspaces = [
    { id: "w", title: "文档目录导航" },
    { id: "o", title: "其他任务" },
  ];
  const sends = [];
  const pages = new Map();
  const subscribers = new Map(); // agentId -> Set<handler>
  let unsubscribeCount = 0;

  const ensurePage = (id) => {
    if (!pages.has(id)) {
      pages.set(id, { agentId: id, entries: [], agent: { status: "idle" } });
    }
    return pages.get(id);
  };

  const emitTimeline = (agentId, eventPayload) => {
    const set = subscribers.get(agentId);
    if (!set) return;
    for (const fn of [...set]) {
      fn({ agentId, ...eventPayload });
    }
  };

  const host = {
    workspaces: { list: async () => ({ entries: workspaces }) },
    agents: {
      list: async () => ({ entries: agents.map((agent) => ({ agent })) }),
      ref: (id) => ({
        send: async (text, options) => {
          sends.push({ id, text, options });
          const turnId = `${options.messageId}-turn`;
          const page = ensurePage(id);
          page.agent = { status: "running", activeTurn: { turnId } };
          const seq = page.entries.length + 1;
          const userItem = { type: "user_message", text, clientMessageId: options.messageId };
          page.entries.push({ seq, turnId, item: userItem });
          emitTimeline(id, {
            seq,
            timestamp: new Date().toISOString(),
            event: { type: "timeline", provider: "codex", turnId, item: userItem },
          });
        },
        timeline: {
          refetch: async () => {
            const p = ensurePage(id);
            return {
              agentId: id,
              agent: p.agent,
              entries: p.entries.map((e) => ({ ...e, item: { ...e.item } })),
            };
          },
          subscribe: (handler) => {
            if (!subscribers.has(id)) subscribers.set(id, new Set());
            subscribers.get(id).add(handler);
            const stop = () => {
              const set = subscribers.get(id);
              if (set && set.delete(handler)) {
                unsubscribeCount++;
              }
            };
            return Object.assign(stop, {
              ready: Promise.resolve(),
              release: async () => stop(),
              subscriptionId: `sub-${id}`,
            });
          },
        },
      }),
    },
  };

  return {
    async init() {
      dir = await mkdtemp(join(tmpdir(), "office-stream-"));
      t.after(() => rm(dir, { recursive: true, force: true }));
      room = new Office(join(dir, "room.json"));
      return this;
    },
    get room() { return room; },
    host,
    sends,
    pages,
    subscribers,
    ensurePage,
    emitTimeline,
    get unsubscribeCount() { return unsubscribeCount; },
    startStream(options = { fallbackPollMs: 0 }) {
      const controller = new AbortController();
      const events = [];
      const handler = createOfficeStreamHandler(room, options);
      const done = handler({}, {
        paseo: host,
        signal: controller.signal,
        push: async (event) => {
          officeStreamEventSchema.parse(event);
          events.push({ ...event, at: Date.now() });
        },
      });
      t.after(async () => {
        controller.abort();
        await done.catch(() => {});
      });
      return {
        events,
        abort: async () => {
          controller.abort();
          await done;
        },
      };
    },
  };
}

const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms));

test("extractStreamingReplyText handles round-first streaming, escapes, surrogates, wrappers, and nested text isolation", () => {
  const r = "round-1";

  // Before round is matched -> nothing leaks
  assert.equal(extractStreamingReplyText('{"ro', r).status, "pending");
  assert.equal(extractStreamingReplyText('{"round":"ro', r).status, "pending");
  assert.equal(extractStreamingReplyText('{"text":"不应提前露出"', r).status, "pending");

  // Mismatched round -> rejected immediately
  assert.equal(extractStreamingReplyText('{"round":"other","text":"串话"}', r).status, "mismatch");
  assert.equal(extractStreamingReplyText('{"round":"other', r).status, "mismatch");

  // Streaming top-level text with escapes split across chunks
  assert.deepEqual(
    extractStreamingReplyText('{"round":"round-1","text":"第一行\\', r),
    { status: "streaming", text: "第一行", complete: false },
  );
  assert.deepEqual(
    extractStreamingReplyText('{"round":"round-1","text":"第一行\\n\\"引用\\" \\u4F60\\u597D \\uD83D', r),
    { status: "streaming", text: '第一行\n"引用" 你好 ', complete: false },
  );
  assert.deepEqual(
    extractStreamingReplyText('{"round":"round-1","text":"第一行\\n\\"引用\\" \\u4F60\\u597D \\uD83D\\uDE00"}', r),
    { status: "complete", text: '第一行\n"引用" 你好 😀', complete: true },
  );

  // Nested action.steps[].text MUST NOT leak or overwrite top-level text
  assert.deepEqual(
    extractStreamingReplyText(
      '---\n```json\n{"round":"round-1","text":"主回复","action":{"kind":"show","markdown":"# 文档","steps":[{"text":"嵌套讲稿不应露出"}]}}\n```',
      r,
    ),
    { status: "complete", text: "主回复", complete: true },
  );

  // Nested text before round is ignored, top-level text after round is extracted
  assert.deepEqual(
    extractStreamingReplyText(
      '{"action":{"text":"nested"},"round":"round-1","text":"正确正文"}',
      r,
    ),
    { status: "complete", text: "正确正文", complete: true },
  );

  // Non-JSON prose / thinking text never leaks
  assert.equal(extractStreamingReplyText("让我先思考一下...", r).status, "invalid");
});

test("mergeAssistantStreamRaw supports both incremental deltas and cumulative snapshots", () => {
  let buf = "";
  buf = mergeAssistantStreamRaw(buf, '{"round":"r1",');
  buf = mergeAssistantStreamRaw(buf, '"text":"你好');
  buf = mergeAssistantStreamRaw(buf, '世界"}');
  assert.equal(buf, '{"round":"r1","text":"你好世界"}');

  // Cumulative snapshot replaces cleanly without duplicating prefix
  let snap = "";
  snap = mergeAssistantStreamRaw(snap, '{"round":"r1","text":"你好');
  snap = mergeAssistantStreamRaw(snap, '{"round":"r1","text":"你好世界');
  snap = mergeAssistantStreamRaw(snap, '{"round":"r1","text":"你好世界"}');
  assert.equal(snap, '{"round":"r1","text":"你好世界"}');
});

test("E2E: real Paseo 0.20.2 streaming delivers first chunk before turn completion, executes action once, and isolates cross-talk", async (t) => {
  const f = await createStreamFixture(t).init();
  const stream = f.startStream();
  await tick();

  // Initial state is idle
  assert.equal(stream.events[0]?.kind, "idle");

  // User sends a message that triggers secretary direct invite to Leader L
  const sendState = await f.room.send(f.host, {
    text: "请文档目录导航负责人来讲方案",
    target: "secretary",
  });
  assert.equal(sendState.busy, true);
  assert.ok(sendState.pendingRound);

  // Verify prompt explicitly instructs round before text
  const round1 = f.sends[0].options.messageId;
  const turn1 = `${round1}-turn`;
  assert.match(f.sends[0].text, /键顺序必须先写 round.*紧接着写 text/);

  const pageS = f.ensurePage("S");
  let seqS = pageS.entries.length;

  // Cross-talk injection 1: another agent streams matching-looking JSON -> MUST BE IGNORED
  f.emitTimeline("OTHER", {
    seq: 1,
    timestamp: new Date().toISOString(),
    event: {
      type: "timeline",
      provider: "codex",
      turnId: turn1,
      item: { type: "assistant_message", text: `{"round":"${round1}","text":"其他会话串话"}` },
    },
  });

  // Cross-talk injection 2: same agent, different turnId -> MUST BE IGNORED
  f.emitTimeline("S", {
    seq: ++seqS,
    timestamp: new Date().toISOString(),
    event: {
      type: "timeline",
      provider: "codex",
      turnId: "foreign-turn",
      item: { type: "assistant_message", text: `{"round":"${round1}","text":"别的回合串话"}` },
    },
  });

  // Noise injection 3: reasoning & tool_call in same turn -> MUST NOT LEAK
  f.emitTimeline("S", {
    seq: ++seqS,
    timestamp: new Date().toISOString(),
    event: {
      type: "timeline",
      provider: "codex",
      turnId: turn1,
      item: { type: "reasoning", text: "内部思维链不应露出" },
    },
  });
  f.emitTimeline("S", {
    seq: ++seqS,
    timestamp: new Date().toISOString(),
    event: {
      type: "timeline",
      provider: "codex",
      turnId: turn1,
      item: { type: "tool_call", callId: "c1", name: "read_file", status: "completed" },
    },
  });

  await tick();
  assert.deepEqual(stream.events.filter(e => e.toolStatus).map(e => e.toolStatus), ["completed"]);
  assert.equal(stream.events.filter(e => e.text || e.delta).length, 0);
  assert.doesNotMatch(JSON.stringify(stream.events), /read_file|内部思维链|别的回合串话/);

  // Real Paseo 0.20.2 incremental assistant_message chunks (before turn completion!)
  const chunk1 = `{"round":"${round1}","text":"好的，我马上`;
  const chunk2 = `请负责人来讲解方案。"`;
  const chunk3 = `,"invite":{"id":"L","consent":"请文档目录导航负责人来讲方案","invitation":"请开讲","background":"评审新方案"}}`;

  f.emitTimeline("S", {
    seq: ++seqS,
    timestamp: new Date().toISOString(),
    event: {
      type: "timeline",
      provider: "codex",
      turnId: turn1,
      item: { type: "assistant_message", text: chunk1, messageId: "m1" },
    },
  });
  await tick();

  // First streamed segment arrives BEFORE turn_completed!
  const textEventsBeforeDone = stream.events.filter(e => e.text || e.delta);
  assert.equal(textEventsBeforeDone.length, 1);
  assert.equal(textEventsBeforeDone[0].text, "好的，我马上");
  assert.equal(textEventsBeforeDone[0].role, "secretary");
  assert.equal(textEventsBeforeDone[0].name, "秘书");
  assert.equal(textEventsBeforeDone[0].round, round1);

  // CRITICAL: While turn is still running, NO action (invite) has been executed!
  const midState = await f.room.get(f.host);
  assert.equal(midState.busy, true);
  assert.equal(midState.leader, null);
  assert.equal(f.sends.length, 1); // Leader L has NOT been invited yet!

  // Second incremental chunk
  f.emitTimeline("S", {
    seq: ++seqS,
    timestamp: new Date().toISOString(),
    event: {
      type: "timeline",
      provider: "codex",
      turnId: turn1,
      item: { type: "assistant_message", text: chunk2, messageId: "m1" },
    },
  });
  // Third chunk contains invite JSON — MUST NOT leak into text preview!
  f.emitTimeline("S", {
    seq: ++seqS,
    timestamp: new Date().toISOString(),
    event: {
      type: "timeline",
      provider: "codex",
      turnId: turn1,
      item: { type: "assistant_message", text: chunk3, messageId: "m1" },
    },
  });
  await tick();

  const textEvents = stream.events.filter((e) => e.kind === "snapshot" || e.kind === "delta");
  assert.equal(textEvents.at(-1).text, "好的，我马上请负责人来讲解方案。");
  assert.equal(textEvents.at(-1).delta, "请负责人来讲解方案。");

  // Turn completes on host -> commit final reply in page and emit turn_completed
  const fullReply = chunk1 + chunk2 + chunk3;
  pageS.entries.push({ seq: seqS, turnId: turn1, item: { type: "assistant_message", text: fullReply, messageId: "m1" } });
  pageS.agent = { status: "idle" };
  f.emitTimeline("S", {
    timestamp: new Date().toISOString(),
    event: { type: "turn_completed", provider: "codex", turnId: turn1 },
  });
  await tick();

  const doneEvent = stream.events.find((e) => e.kind === "done" && e.round === round1);
  assert.ok(doneEvent, "done event emitted on turn_completed");
  assert.ok(textEventsBeforeDone[0].seq < doneEvent.seq, "first preview chunk strictly precedes done");

  // Now office.get validates, persists, and executes invite ONCE (opening round for Leader L)
  const afterInvite = await f.room.get(f.host);
  assert.equal(afterInvite.leader?.id, "L");
  assert.equal(afterInvite.leader?.name, "文档目录导航");
  assert.equal(afterInvite.busy, true);
  assert.equal(f.sends.length, 2); // Secretary + Leader opening, invite executed exactly once!
  assert.equal(f.sends[1].id, "L");

  // Leader streams with action:{kind:"show", markdown, steps} — action never executes before completion
  const round2 = f.sends[1].options.messageId;
  const turn2 = `${round2}-turn`;
  const pageL = f.ensurePage("L");
  let seqL = pageL.entries.length;
  const leaderChunk1 = `{"round":"${round2}","text":"大家好，先看目录结构`;
  const leaderChunk2 = `的整体方案。","action":{"kind":"show","markdown":"# 方案\\n正文","title":"目录方案","steps":[{"text":"步骤一"}]}}`;

  f.emitTimeline("L", {
    seq: ++seqL,
    timestamp: new Date().toISOString(),
    event: {
      type: "timeline",
      provider: "codex",
      turnId: turn2,
      item: { type: "assistant_message", text: leaderChunk1, messageId: "lm1" },
    },
  });
  await tick();

  const leaderPreviewEvents = stream.events.filter((e) => e.round === round2 && (e.kind === "snapshot" || e.kind === "delta"));
  assert.equal(leaderPreviewEvents.length, 1);
  assert.equal(leaderPreviewEvents[0].role, "leader");
  assert.equal(leaderPreviewEvents[0].name, "文档目录导航");
  assert.equal(leaderPreviewEvents[0].text, "大家好，先看目录结构");

  // Action not persisted while running
  const leaderMid = await f.room.get(f.host);
  assert.equal(leaderMid.entries.some((e) => e.action?.kind === "show"), false);

  f.emitTimeline("L", {
    seq: ++seqL,
    timestamp: new Date().toISOString(),
    event: {
      type: "timeline",
      provider: "codex",
      turnId: turn2,
      item: { type: "assistant_message", text: leaderChunk2, messageId: "lm1" },
    },
  });
  pageL.entries.push({
    seq: seqL,
    turnId: turn2,
    item: { type: "assistant_message", text: leaderChunk1 + leaderChunk2, messageId: "lm1" },
  });
  pageL.agent = { status: "idle" };
  f.emitTimeline("L", {
    timestamp: new Date().toISOString(),
    event: { type: "turn_completed", provider: "codex", turnId: turn2 },
  });
  await tick();

  // Final commit via office.get executes show action ONCE
  const committed = await f.room.get(f.host);
  const committedAgain = await f.room.get(f.host);
  assert.equal(committed.busy, false);
  assert.equal(committed.entries.filter((e) => e.action?.kind === "show").length, 1);
  assert.equal(committedAgain.entries.length, committed.entries.length);

  // Verify client reducer shows preview once while busy (up to done), then clears on commit/clear
  let previewBeforeCommit = null;
  for (const ev of stream.events.filter((e) => e.round === round2 && e.kind !== "clear")) {
    previewBeforeCommit = applyOfficeStreamEvent(previewBeforeCommit, ev);
  }
  assert.equal(
    resolveVisibleOfficeStreamPreview(previewBeforeCommit, { busy: true, pendingRound: round2 })?.text,
    "大家好，先看目录结构的整体方案。",
  );
  assert.equal(
    resolveVisibleOfficeStreamPreview(previewBeforeCommit, { busy: false }),
    null,
  );
  let previewAfterCommit = null;
  for (const ev of stream.events.filter((e) => e.round === round2)) {
    previewAfterCommit = applyOfficeStreamEvent(previewAfterCommit, ev);
  }
  assert.equal(previewAfterCommit, null);

  // Cleanup: aborting subscription releases timeline subscription
  await stream.abort();
  assert.ok(f.unsubscribeCount >= 2, "timeline subscriptions were cleaned up");
  assert.equal(f.subscribers.get("S")?.size ?? 0, 0);
  assert.equal(f.subscribers.get("L")?.size ?? 0, 0);
});

test("E2E: in-flight snapshot fallback works when no live events arrive and rejects forged request digest", async (t) => {
  const f = await createStreamFixture(t).init();

  // Send BEFORE subscribing to office.stream (late join / no live events scenario)
  const sent = await f.room.send(f.host, { text: "帮我总结进度", target: "secretary" });
  const round = sent.pendingRound;
  const turn = `${round}-turn`;
  const pageS = f.ensurePage("S");

  // Put partial assistant_message directly in timeline page (no live event pushed)
  pageS.entries.push({
    seq: 2,
    turnId: turn,
    item: { type: "assistant_message", text: `{"round":"${round}","text":"在途快照第一段` },
  });

  // Late subscriber attaches -> reads in-flight snapshot immediately
  const stream = f.startStream({ fallbackPollMs: 0 });
  await tick(25);

  const snaps = stream.events.filter((e) => e.kind === "snapshot" && e.round === round);
  assert.equal(snaps.length, 1);
  assert.equal(snaps[0].text, "在途快照第一段");

  // Forged request digest test: tamper with user_message text so digest no longer matches
  pageS.entries[0].item.text = `[office:${round}] 伪造的提示词`;
  const streamForged = f.startStream({ fallbackPollMs: 0 });
  await tick(25);
  assert.equal(
    streamForged.events.filter((e) => e.kind === "snapshot" || e.kind === "delta").length,
    0,
    "forged prompt digest must never stream preview text",
  );
});

test("E2E: turn_canceled / turn_failed clears preview and office.get reconciles failure cleanly", async (t) => {
  const f = await createStreamFixture(t).init();
  const stream = f.startStream();
  await tick();

  const sent = await f.room.send(f.host, { text: "查一下状态", target: "secretary" });
  const round = sent.pendingRound;
  const turn = `${round}-turn`;
  const pageS = f.ensurePage("S");

  f.emitTimeline("S", {
    seq: 2,
    timestamp: new Date().toISOString(),
    event: {
      type: "timeline",
      provider: "codex",
      turnId: turn,
      item: { type: "assistant_message", text: `{"round":"${round}","text":"半截回复` },
    },
  });
  await tick();

  assert.equal(stream.events.at(-1)?.text, "半截回复");

  // Turn is canceled
  pageS.agent = { status: "error" };
  f.emitTimeline("S", {
    timestamp: new Date().toISOString(),
    event: { type: "turn_canceled", provider: "codex", turnId: turn, reason: "user_canceled" },
  });
  await tick();

  const errEvent = stream.events.find((e) => e.kind === "error" && e.round === round);
  assert.ok(errEvent);
  assert.equal(errEvent.reason, "turn_canceled");

  // Client reducer clears preview on error
  let preview = null;
  for (const ev of stream.events) preview = applyOfficeStreamEvent(preview, ev);
  assert.equal(preview, null);

  // office.get reconciles error and releases busy
  const failedState = await f.room.get(f.host);
  assert.equal(failedState.busy, false);
  assert.ok(failedState.error);
});

test("regression: delayed stale syncSnapshot (seq 10 after live seq 12) never overwrites newer stream chunks", async (t) => {
  const f = await createStreamFixture(t).init();

  let releaseStaleRefetch;
  let refetchCount = 0;
  const origRef = f.host.agents.ref;
  f.host.agents.ref = (id) => {
    const base = origRef(id);
    return {
      ...base,
      timeline: {
        ...base.timeline,
        refetch: async () => {
          refetchCount++;
          const snapshot = await base.timeline.refetch();
          if (refetchCount === 1) {
            // Freeze the first snapshot at seq 10 until live seq 12 has arrived.
            const frozen = {
              ...snapshot,
              entries: snapshot.entries.map((e) => ({ ...e, item: { ...e.item } })),
            };
            await new Promise((resolve) => { releaseStaleRefetch = resolve; });
            return frozen;
          }
          return snapshot;
        },
      },
    };
  };

  const sent = await f.room.send(f.host, { text: "核对顺序", target: "secretary" });
  const round = sent.pendingRound;
  const turn = `${round}-turn`;
  const pageS = f.ensurePage("S");
  pageS.entries.push({
    seqStart: 10,
    seqEnd: 10,
    turnId: turn,
    item: { type: "assistant_message", text: `{"round":"${round}","text":"第一段`, messageId: "m1" },
  });

  // Subscribe -> triggers initial syncSnapshot() which freezes at seqEnd=10.
  const stream = f.startStream({ fallbackPollMs: 50 });
  await tick(20);
  assert.equal(refetchCount, 1);

  // Live events arrive up to seq 12 BEFORE the stale seq 10 refetch resolves.
  const userText = f.sends[0].text;
  f.emitTimeline("S", {
    seq: 1,
    timestamp: new Date().toISOString(),
    event: { type: "timeline", provider: "codex", turnId: turn, item: { type: "user_message", text: userText } },
  });
  f.emitTimeline("S", {
    seq: 10,
    timestamp: new Date().toISOString(),
    event: { type: "timeline", provider: "codex", turnId: turn, item: { type: "assistant_message", text: `{"round":"${round}","text":"第一段`, messageId: "m1" } },
  });
  f.emitTimeline("S", {
    seq: 11,
    timestamp: new Date().toISOString(),
    event: { type: "timeline", provider: "codex", turnId: turn, item: { type: "assistant_message", text: "，第二段", messageId: "m1" } },
  });
  f.emitTimeline("S", {
    seq: 12,
    timestamp: new Date().toISOString(),
    event: { type: "timeline", provider: "codex", turnId: turn, item: { type: "assistant_message", text: "，第三段", messageId: "m1" } },
  });
  await tick(15);

  const beforeStale = stream.events.filter((e) => e.kind === "snapshot" || e.kind === "delta");
  assert.equal(beforeStale.at(-1)?.text, "第一段，第二段，第三段");

  // Now release the stale seq 10 snapshot!
  releaseStaleRefetch();
  await tick(80);

  // Must NOT regress to "第一段", and must NOT run redundant polling while timeline.subscribe is healthy.
  const afterStale = stream.events.filter((e) => e.kind === "snapshot" || e.kind === "delta");
  assert.equal(afterStale.at(-1)?.text, "第一段，第二段，第三段");
  assert.equal(afterStale.length, beforeStale.length);
  assert.equal(refetchCount, 1, "no redundant polling when timeline.subscribe is active");
});

test("regression: without seq, delayed snapshot never regresses in-flight live text", async (t) => {
  const f = await createStreamFixture(t).init();

  let releaseStaleRefetch;
  let refetchCount = 0;
  const origRef = f.host.agents.ref;
  f.host.agents.ref = (id) => {
    const base = origRef(id);
    return {
      ...base,
      timeline: {
        ...base.timeline,
        refetch: async () => {
          refetchCount++;
          const snapshot = await base.timeline.refetch();
          // Strip seq/seqEnd to simulate a provider/host without sequence numbers
          const noSeq = {
            ...snapshot,
            entries: snapshot.entries.map(({ seq: _s, seqStart: _ss, seqEnd: _se, ...rest }) => ({
              ...rest,
              item: { ...rest.item },
            })),
          };
          if (refetchCount === 1) {
            await new Promise((resolve) => { releaseStaleRefetch = resolve; });
          }
          return noSeq;
        },
      },
    };
  };

  const sent = await f.room.send(f.host, { text: "无seq防回退", target: "secretary" });
  const round = sent.pendingRound;
  const turn = `${round}-turn`;
  const pageS = f.ensurePage("S");
  pageS.entries.push({
    turnId: turn,
    item: { type: "assistant_message", text: `{"round":"${round}","text":"前半句` },
  });

  const stream = f.startStream({ fallbackPollMs: 0 });
  await tick(20);

  // Live chunks without seq advance past the frozen snapshot
  f.emitTimeline("S", {
    timestamp: new Date().toISOString(),
    event: { type: "timeline", provider: "codex", turnId: turn, item: { type: "user_message", text: f.sends[0].text } },
  });
  f.emitTimeline("S", {
    timestamp: new Date().toISOString(),
    event: { type: "timeline", provider: "codex", turnId: turn, item: { type: "assistant_message", text: `{"round":"${round}","text":"前半句` } },
  });
  f.emitTimeline("S", {
    timestamp: new Date().toISOString(),
    event: { type: "timeline", provider: "codex", turnId: turn, item: { type: "assistant_message", text: "，后半句完整" } },
  });
  await tick(15);

  assert.equal(stream.events.filter((e) => e.kind === "snapshot" || e.kind === "delta").at(-1)?.text, "前半句，后半句完整");

  // Release delayed no-seq snapshot ("前半句") -> must NOT regress!
  releaseStaleRefetch();
  await tick(25);

  const textEvents = stream.events.filter((e) => e.kind === "snapshot" || e.kind === "delta");
  assert.equal(textEvents.at(-1)?.text, "前半句，后半句完整");
});

test("regression: post-tool_call same-turn assistant_message without messageId starts a clean segment instead of concatenating", async (t) => {
  const f = await createStreamFixture(t).init();
  const stream = f.startStream({ fallbackPollMs: 0 });
  await tick();

  const sent = await f.room.send(f.host, { text: "查完告诉我", target: "secretary" });
  const round = sent.pendingRound;
  const turn = `${round}-turn`;
  let seq = f.ensurePage("S").entries.length;

  // Pre-tool untagged assistant_message (plain prose, no messageId)
  f.emitTimeline("S", {
    seq: ++seq,
    timestamp: new Date().toISOString(),
    event: { type: "timeline", provider: "codex", turnId: turn, item: { type: "assistant_message", text: "我先查一下记录" } },
  });
  // Tool call in same turn
  f.emitTimeline("S", {
    seq: ++seq,
    timestamp: new Date().toISOString(),
    event: { type: "timeline", provider: "codex", turnId: turn, item: { type: "tool_call", callId: "tc1", name: "read_file", status: "completed" } },
  });
  // Post-tool untagged assistant_message (NO messageId) with valid JSON reply
  f.emitTimeline("S", {
    seq: ++seq,
    timestamp: new Date().toISOString(),
    event: { type: "timeline", provider: "codex", turnId: turn, item: { type: "assistant_message", text: `{"round":"${round}","text":"查证完毕` } },
  });
  f.emitTimeline("S", {
    seq: ++seq,
    timestamp: new Date().toISOString(),
    event: { type: "timeline", provider: "codex", turnId: turn, item: { type: "assistant_message", text: `，一切正常"}` } },
  });
  await tick(15);

  const textEvents = stream.events.filter((e) => e.kind === "snapshot" || e.kind === "delta");
  assert.equal(textEvents.at(-1)?.text, "查证完毕，一切正常");

  // Second tool_call even AFTER text was already emitted -> next untagged assistant_message must NOT concat onto previous JSON!
  f.emitTimeline("S", {
    seq: ++seq,
    timestamp: new Date().toISOString(),
    event: { type: "timeline", provider: "codex", turnId: turn, item: { type: "tool_call", callId: "tc2", name: "check", status: "completed" } },
  });
  f.emitTimeline("S", {
    seq: ++seq,
    timestamp: new Date().toISOString(),
    event: { type: "timeline", provider: "codex", turnId: turn, item: { type: "assistant_message", text: `{"round":"${round}","text":"二次复核通过"}` } },
  });
  await tick(15);

  const updatedEvents = stream.events.filter((e) => e.kind === "snapshot" || e.kind === "delta");
  assert.equal(updatedEvents.at(-1)?.text, "二次复核通过");
});

test("regression: subscription_restored recovers missed snapshot and cleanly replays in-flight live chunks after reconnect", async (t) => {
  const f = await createStreamFixture(t).init();

  let releaseRecoveryRefetch;
  let holdNextRefetch = false;
  const origRef = f.host.agents.ref;
  f.host.agents.ref = (id) => {
    const base = origRef(id);
    return {
      ...base,
      timeline: {
        ...base.timeline,
        refetch: async () => {
          const snapshot = await base.timeline.refetch();
          if (holdNextRefetch) {
            holdNextRefetch = false;
            await new Promise((resolve) => { releaseRecoveryRefetch = resolve; });
            // Return latest page at resolution time (includes missed seq 11)
            return base.timeline.refetch();
          }
          return snapshot;
        },
      },
    };
  };

  const stream = f.startStream({ fallbackPollMs: 0 });
  await tick();

  const sent = await f.room.send(f.host, { text: "测试断线重连", target: "secretary" });
  const round = sent.pendingRound;
  const turn = `${round}-turn`;
  const pageS = f.ensurePage("S");

  // Chunk before disconnect (seq 10)
  f.emitTimeline("S", {
    seq: 10,
    timestamp: new Date().toISOString(),
    event: { type: "timeline", provider: "codex", turnId: turn, item: { type: "assistant_message", text: `{"round":"${round}","text":"第一段`, messageId: "m1" } },
  });
  await tick(15);
  assert.equal(stream.events.filter((e) => e.kind === "snapshot" || e.kind === "delta").at(-1)?.text, "第一段");

  // During disconnect, seq 11 ("，第二段") was missed on live stream, but exists in server timeline page
  pageS.entries.push({
    seqStart: 10,
    seqEnd: 11,
    turnId: turn,
    item: { type: "assistant_message", text: `{"round":"${round}","text":"第一段，第二段`, messageId: "m1" },
  });

  // Reconnect emits subscription_restored -> starts recovery refetch
  holdNextRefetch = true;
  f.emitTimeline("S", {
    subscriptionId: "sub-S",
    event: { type: "subscription_restored" },
  });
  await tick(10);

  // While recovery refetch is still in flight, live seq 12 ("，第三段") arrives!
  f.emitTimeline("S", {
    seq: 12,
    timestamp: new Date().toISOString(),
    event: { type: "timeline", provider: "codex", turnId: turn, item: { type: "assistant_message", text: "，第三段", messageId: "m1" } },
  });
  await tick(10);

  // Release recovery refetch -> recovers seq 11 AND replays buffered seq 12 in order without gap!
  releaseRecoveryRefetch();
  await tick(25);

  const textEvents = stream.events.filter((e) => e.kind === "snapshot" || e.kind === "delta");
  assert.equal(textEvents.at(-1)?.text, "第一段，第二段，第三段");
});

test("tool progress requires an exact turn, exposes only status and retains verified reply text", async t => {
  const f = await createStreamFixture(t).init();
  const stream = f.startStream();
  await tick();
  const { pendingRound: round } = await f.room.send(f.host, { text: "查记录", target: "secretary" });
  const turn = round + "-turn";
  const tool = {
    type: "tool_call", callId: "private-id", name: "private-tool",
    detail: { command: "private-command" }, output: "private-output", error: { message: "private-error" },
  };
  const emit = (seq, turnId, item) => f.emitTimeline("S", {
    seq, event: { type: "timeline", provider: "codex", turnId, item },
  });
  emit(2, "foreign", { ...tool, status: "running" });
  emit(3, undefined, { ...tool, status: "running" });
  emit(4, turn, { ...tool, status: "private-unexpected" });
  assert.equal(stream.events.some(e => e.toolStatus), false);
  emit(5, turn, { type: "assistant_message", text: JSON.stringify({ round, text: "已收到" }) });
  emit(6, turn, { ...tool, status: "running" });
  emit(7, turn, { ...tool, status: "failed" });
  emit(6, turn, { ...tool, status: "running" });
  emit(6, turn, { type: "assistant_message", text: JSON.stringify({ round, text: "late reply" }) });
  assert.deepEqual(stream.events.filter(e => e.toolStatus).map(e => e.toolStatus), ["running", "failed"]);
  assert.equal(stream.events.at(-1).text, "已收到");
  assert.doesNotMatch(JSON.stringify(stream.events), /private-/);
  emit(8, turn, { type: "user_message", text: "another prompt" });
  emit(9, turn, { ...tool, status: "completed" });
  assert.equal(stream.events.at(-1).kind, "clear");
});

test("late subscribers recover tool progress only after digest and turn verification", async t => {
  const f = await createStreamFixture(t).init();
  const { pendingRound: round } = await f.room.send(f.host, { text: "查记录", target: "secretary" });
  const page = f.ensurePage("S");
  const tool = { type: "tool_call", status: "running", name: "private", callId: "secret" };
  page.entries.push({ seq: 2, turnId: round + "-turn", item: tool });
  page.entries.push({ seq: 3, turnId: "other", item: { ...tool, status: "completed" } });
  const stream = f.startStream();
  await tick();
  assert.deepEqual(stream.events.map(e => e.toolStatus), ["running"]);
  assert.doesNotMatch(JSON.stringify(stream.events), /private|"secret"/);
  page.entries[0].item.text = "[office:" + round + "] forged";
  const forged = f.startStream();
  await tick();
  assert.equal(forged.events.some(e => e.toolStatus), false);
});
