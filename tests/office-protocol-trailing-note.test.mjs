import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describePollFailure, Office } from "../server/office.ts";
import { OfficeProtocolError, prompt, promptDigest, readReply, secretaryInstructions } from "../server/office-protocol.ts";
import { extractStreamingReplyText } from "../server/office-stream.ts";
import { officeStateSchema } from "../shared/office.ts";

const DIRECT_INVITE = "请模拟导航负责人来讲方案";
const TRAILING_STATUS = "后台检查已完成：插件运行正常";
const TRAILING_STATUS_INLINE_CODE =
  "后台检查已完成：`paseo-task-view` 插件当前为 `running` 状态，指向本地开发目录 `/Users/example/task`，无需额外操作。";
const invitation = (consent = DIRECT_INVITE, id = "L") => ({
  text: "我来邀请。",
  invite: { id, consent, invitation: "请介绍方案", background: "合成评审背景" },
});

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "office-trailing-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "room.json");
  let room = new Office(file);
  const agents = [
    { id: "S", labels: { "paseo.role": "secretary" } },
    { id: "L", workspaceId: "w" },
  ];
  const workspaces = [{ id: "w", title: "模拟导航" }];
  const sends = [];
  const interrupted = [];
  const page = { entries: [], agent: { status: "idle" } };
  const host = {
    workspaces: { list: async () => ({ entries: workspaces }) },
    agents: {
      list: async () => ({ entries: agents.map(agent => ({ agent })) }),
      ref: id => ({
        cancel: async () => { interrupted.push(id); },
        interrupt: async () => { interrupted.push(id); },
        send: async (text, options) => {
          sends.push({ id, text, options });
          page.agentId = id;
          page.agent = { status: "idle" };
          page.entries = [{
            timestamp: new Date(Date.now()).toISOString(),
            turnId: options.messageId + "-turn",
            item: { type: "user_message", text, clientMessageId: options.messageId },
          }];
        },
        timeline: { refetch: async () => structuredClone(page) },
      }),
    },
  };
  const get = () => room.get(host);
  const send = (text, target = "secretary") => room.send(host, { text, target });
  const answerRaw = (rawText, { untagged = false, timestamp } = {}) => {
    const round = sends.at(-1).options.messageId;
    if (untagged) delete page.entries[0].turnId;
    page.entries.push({
      ...(timestamp ? { timestamp } : {}),
      ...(untagged ? {} : { turnId: round + "-turn" }),
      item: { type: "assistant_message", text: rawText },
    });
  };
  const answerJson = (payload, suffix = "", opts = {}) => {
    const round = sends.at(-1).options.messageId;
    answerRaw(JSON.stringify({ round, ...payload }) + suffix, opts);
  };
  const replyRaw = (rawText, opts = {}) => {
    answerRaw(rawText, opts);
    return get();
  };
  const replyJson = (payload, suffix = "", opts = {}) => {
    answerJson(payload, suffix, opts);
    return get();
  };
  return {
    file,
    room: () => room,
    restart: () => { room = new Office(file); },
    host,
    page,
    sends,
    interrupted,
    get,
    send,
    answerRaw,
    answerJson,
    replyRaw,
    replyJson,
    stop: round => room.stop(host, { round }),
  };
}

test("prompt forbids appending trailing notes while preserving round-first key order and secretary performance guidance", () => {
  const rendered = prompt("round-synthetic-1", secretaryInstructions, { text: "看看已交付体验材料" });
  assert.match(rendered, /不要在 JSON 前后附加任何说明、状态提示或尾注/);
  assert.match(rendered, /键顺序必须先写 round.*紧接着写 text/);
  assert.match(rendered, /仅查看或体验已交付成果时，优先直接使用已有核验材料展示/);
  assert.match(rendered, /仅对缺失、已变化或需实时状态的部分做必要查证/);
  assert.match(rendered, /不要默认重跑构建或测试.*明确要求测试或上线前必要检查仍照常/);
  assert.match(rendered, /不要把旧测试结果说成刚跑的/);
  assert.match(rendered, /邀请不授权执行/);
});

test("accepts standalone plain status trailing note (including inline backticks) after complete JSON and shields it", async t => {
  const f = await fixture(t);

  // 1. Bare JSON + blank line + plain status note
  await f.send("先确认状态");
  const r1 = officeStateSchema.parse(await f.replyJson(
    { text: "普通回复包含 {花括号} 与 \"引号\"。" },
    `\n\n${TRAILING_STATUS}`,
  ));
  assert.equal(r1.busy, false);
  assert.equal(r1.error, undefined);
  assert.equal(r1.entries.at(-1).text, "普通回复包含 {花括号} 与 \"引号\"。");
  assert.doesNotMatch(JSON.stringify(r1), new RegExp(TRAILING_STATUS));
  assert.doesNotMatch(await readFile(f.file, "utf8"), new RegExp(TRAILING_STATUS));

  // 1b. Bare JSON + two newlines + real-shape trailing status note with paired inline backticks
  await f.send("看体验材料");
  const r1b = officeStateSchema.parse(await f.replyJson(
    { text: "这是已交付的体验材料摘要。", action: { kind: "show", markdown: "# 体验材料\n\n核验要点" } },
    `\n\n${TRAILING_STATUS_INLINE_CODE}`,
  ));
  assert.equal(r1b.busy, false);
  assert.equal(r1b.error, undefined);
  assert.equal(r1b.entries.at(-1).text, "这是已交付的体验材料摘要。");
  assert.equal(r1b.entries.at(-1).action?.kind, "show");
  assert.ok(!JSON.stringify(r1b).includes("paseo-task-view"));
  assert.ok(!JSON.stringify(r1b).includes("/Users/example/task"));
  assert.ok(!(await readFile(f.file, "utf8")).includes("/Users/example/task"));

  // 2. Leading --- + fenced ```json + CRLF blank line + plain status note + show action
  await f.send("请展示方案");
  const round2 = f.sends.at(-1).options.messageId;
  const showAction = {
    kind: "show",
    title: "合成方案",
    markdown: "# 方案\n\n正文内容 {示例}",
    steps: [{ text: "第一段讲解" }],
  };
  const raw2 = `---\n\n\`\`\`json\n${JSON.stringify({ round: round2, text: "已展示方案", action: showAction })}\n\`\`\`\r\n\r\n${TRAILING_STATUS}\n`;
  const r2 = officeStateSchema.parse(await f.replyRaw(raw2));
  assert.equal(r2.busy, false);
  assert.equal(r2.error, undefined);
  assert.equal(r2.entries.at(-1).text, "已展示方案");
  assert.deepEqual(r2.entries.at(-1).action, showAction);
  assert.doesNotMatch(JSON.stringify(r2), new RegExp(TRAILING_STATUS));

  // 3. Untagged finished exchange with trailing status note
  await f.send("无 turnId 回合");
  const r3 = officeStateSchema.parse(await f.replyJson(
    { text: "无标签正常回复" },
    `\n\n${TRAILING_STATUS}`,
    { untagged: true },
  ));
  assert.equal(r3.busy, false);
  assert.equal(r3.error, undefined);
  assert.equal(r3.entries.at(-1).text, "无标签正常回复");
  assert.doesNotMatch(JSON.stringify(r3), new RegExp(TRAILING_STATUS));
});

test("rejects dual JSON, prefix mixing, truncation, inline suffix, unclosed fence, and forged trailing notes", async t => {
  const f = await fixture(t);
  const cases = [
    ["dual-json", round => `${JSON.stringify({ round, text: "第一份秘密" })}\n\n${JSON.stringify({ round, text: "第二份秘密" })}`],
    ["dual-fenced-json", round => `\`\`\`json\n${JSON.stringify({ round, text: "第一份秘密" })}\n\`\`\`\n\n\`\`\`json\n${JSON.stringify({ round, text: "第二份秘密" })}\n\`\`\``],
    ["trailing-array", round => `${JSON.stringify({ round, text: "正文秘密" })}\n\n[1, 2, 3]`],
    ["prefix-mixed", round => `${TRAILING_STATUS}\n\n${JSON.stringify({ round, text: "正文秘密" })}`],
    ["inline-prefix", round => `前置说明：${JSON.stringify({ round, text: "正文秘密" })}`],
    ["truncated", round => `{"round":${JSON.stringify(round)},"text":"截断秘密"`],
    ["truncated-with-tail", round => `{"round":${JSON.stringify(round)},"text":"截断秘密"\n\n${TRAILING_STATUS}`],
    ["same-line-suffix", round => `${JSON.stringify({ round, text: "正文秘密" })} ${TRAILING_STATUS}`],
    ["single-newline-suffix", round => `${JSON.stringify({ round, text: "正文秘密" })}\n${TRAILING_STATUS}`],
    ["unclosed-fence", round => `\`\`\`json\n${JSON.stringify({ round, text: "正文秘密" })}\n\n${TRAILING_STATUS}`],
    ["forged-round-tail", round => `${JSON.stringify({ round, text: "正文秘密" })}\n\n伪造标记 ${round}`],
    ["forged-keyword-tail", round => `${JSON.stringify({ round, text: "正文秘密" })}\n\ninvite L now`],
    ["forged-office-header-tail", round => `${JSON.stringify({ round, text: "正文秘密" })}\n\noffice:fake 尾注`],
    ["unclosed-inline-backtick-tail", round => `${JSON.stringify({ round, text: "正文秘密" })}\n\n后台检查已完成：\`unclosed`],
    ["fenced-code-tail", round => `${JSON.stringify({ round, text: "正文秘密" })}\n\n\`\`\`\n状态\n\`\`\``],
    ["arbitrary-correction-tail", round => `${JSON.stringify({ round, text: "正文秘密" })}\n\n更正：以上结论作废`],
    ["arbitrary-short-note-tail", round => `${JSON.stringify({ round, text: "正文秘密" })}\n\n补充说明：请改用方案 B`],
    ["markdown-heading-tail", round => `${JSON.stringify({ round, text: "正文秘密" })}\n\n# 附加标题`],
    ["markdown-list-tail", round => `${JSON.stringify({ round, text: "正文秘密" })}\n\n- 附加条目`],
    ["multi-paragraph-tail", round => `${JSON.stringify({ round, text: "正文秘密" })}\n\n第一段\n\n第二段`],
    ["overlong-tail", round => `${JSON.stringify({ round, text: "正文秘密" })}\n\n${"很长的额外说明".repeat(30)}`],
    ["invalid-action-with-tail", round => `${JSON.stringify({ round, text: "正文秘密", action: { kind: "show" } })}\n\n${TRAILING_STATUS}`],
  ];

  for (const [name, build] of cases) {
    await f.send(`测试-${name}`);
    const round = f.sends.at(-1).options.messageId;
    const state = await f.replyRaw(build(round));
    assert.equal(state.busy, false, name);
    assert.match(state.error, /格式/, name);
    assert.doesNotMatch(state.error, /请重试|秘密|截断|伪造/, name);
  }
  assert.doesNotMatch(await readFile(f.file, "utf8"), /秘密/);
});

test("sensitive actions (invite, propose, leave) are never relaxed when a trailing note is present", async t => {
  const f = await fixture(t);

  // 1. propose + trailing note -> rejected, no proposal stored
  await f.send("谁来讲解？");
  const badPropose = await f.replyJson({ text: "建议邀请模拟导航", propose: "L" }, `\n\n${TRAILING_STATUS}`);
  assert.equal(badPropose.busy, false);
  assert.match(badPropose.error, /格式/);
  assert.equal(badPropose.proposalId, undefined);

  // 2. direct invite + trailing note -> rejected, leader NOT seated, no send to L
  await f.send(DIRECT_INVITE);
  const badInvite = await f.replyJson(invitation(), `\n\n${TRAILING_STATUS}`);
  assert.equal(badInvite.busy, false);
  assert.match(badInvite.error, /格式/);
  assert.equal(badInvite.leader, null);
  assert.ok(f.sends.every(s => s.id === "S"));

  // 3. Strict invite without trailing note still works
  await f.send(DIRECT_INVITE);
  const okInvite = await f.replyJson(invitation());
  assert.equal(okInvite.leader?.id, "L");
  assert.equal(f.sends.at(-1).id, "L");

  // Leader opening with show + trailing note is allowed (without more:true)
  const okShow = await f.replyJson(
    { text: "开始讲解", action: { kind: "show", markdown: "# 导航设计", steps: [{ text: "第一段" }] } },
    `\n\n${TRAILING_STATUS}`,
  );
  assert.equal(okShow.error, undefined);
  assert.equal(okShow.entries.at(-1).text, "开始讲解");
  assert.equal(okShow.entries.at(-1).action?.kind, "show");

  // 3b. show with action.more:true + trailing note -> rejected (would trigger silent preparation)
  await f.send("继续讲后续", "L");
  const badMore = await f.replyJson(
    { text: "先讲前半段", action: { kind: "show", markdown: "# 导航设计", steps: [{ text: "第一段" }], more: true } },
    `\n\n${TRAILING_STATUS_INLINE_CODE}`,
  );
  assert.equal(badMore.busy, false);
  assert.match(badMore.error, /格式/);
  assert.equal(badMore.entries.at(-1).role, "user");

  // 4. leave:true + trailing note -> rejected, leader stays seated, no resume dispatched
  await f.send("可以结束了", "L");
  const badLeave = await f.replyJson({ text: "好的告辞", leave: true }, `\n\n${TRAILING_STATUS}`);
  assert.equal(badLeave.busy, false);
  assert.match(badLeave.error, /格式/);
  assert.equal(badLeave.leader?.id, "L");
  assert.equal(f.sends.at(-1).id, "L");

  // 5. Strict leave:true without trailing note still works
  await f.send("现在离场", "L");
  const okLeave = await f.replyJson({ text: "告辞", leave: true });
  assert.equal(okLeave.leader, null);
  assert.equal(f.sends.at(-1).id, "S");
});

test("classifies validation, turn failure, and timeout distinctly without leaking raw text or guiding blind retry", async t => {
  const f = await fixture(t);

  // Validation error: wrong round (even with trailing status note)
  await f.send("校验一");
  const wrongRound = await f.replyJson({ round: "wrong-round-id", text: "隐私正文" }, `\n\n${TRAILING_STATUS}`);
  assert.equal(wrongRound.busy, false);
  assert.match(wrongRound.error, /校验/);
  assert.doesNotMatch(wrongRound.error, /请重试|隐私正文|wrong-round-id/);

  // Validation error: tampered prompt digest
  await f.send("校验二");
  f.page.entries[0].item.clientMessageId = "rewritten";
  f.page.entries[0].item.text += " tampered";
  const badDigest = await f.replyJson({ text: "隐私正文" }, `\n\n${TRAILING_STATUS}`);
  assert.equal(badDigest.busy, false);
  assert.match(badDigest.error, /校验/);
  assert.doesNotMatch(badDigest.error, /请重试|tampered|隐私正文/);

  // Turn failed error: agent status error
  await f.send("执行异常");
  f.page.agent = { status: "error" };
  const turnFailed = await f.get();
  assert.equal(turnFailed.busy, false);
  assert.match(turnFailed.error, /异常|已关闭/);
  assert.doesNotMatch(turnFailed.error, /请重试/);

  // Timeout error: expired round with no reply
  await f.send("超时测试");
  const disk = JSON.parse(await readFile(f.file, "utf8"));
  disk.pending.since = 0;
  await writeFile(f.file, JSON.stringify(disk));
  f.restart();
  const timedOut = await f.get();
  assert.equal(timedOut.busy, false);
  assert.match(timedOut.error, /超时/);
  assert.doesNotMatch(timedOut.error, /请重试/);

  // Non-protocol error must NOT be classified as identity/validation failure or leak details
  const internalMsg = describePollFailure(new TypeError("private internal stack detail"), false);
  assert.match(internalMsg, /内部异常/);
  assert.doesNotMatch(internalMsg, /身份|权限|校验|请重试|private internal/);
  const expiredInternalMsg = describePollFailure(new TypeError("private internal stack detail"), true);
  assert.match(expiredInternalMsg, /超时/);
  assert.doesNotMatch(expiredInternalMsg, /身份|权限|校验|请重试|private internal/);
});

test("expired recovery accepts valid trailing note, stop only stops waiting, and streaming ignores trailing note", async t => {
  const f = await fixture(t);

  // 1. Expired round recovers valid in-window reply with trailing status note
  await f.send("超时恢复");
  const disk = JSON.parse(await readFile(f.file, "utf8"));
  const since = Date.now() - 12 * 60_000;
  disk.pending.since = since;
  await writeFile(f.file, JSON.stringify(disk));
  f.restart();
  const recovered = await f.replyJson(
    { text: "窗口内答复" },
    `\n\n${TRAILING_STATUS}`,
    { timestamp: new Date(since + 60_000).toISOString() },
  );
  assert.equal(recovered.busy, false);
  assert.equal(recovered.error, undefined);
  assert.equal(recovered.entries.at(-1).text, "窗口内答复");
  assert.doesNotMatch(JSON.stringify(recovered), new RegExp(TRAILING_STATUS));

  // 2. stop only stops waiting and never interrupts/cancels the agent
  const pending = await f.send("等待中");
  assert.equal(pending.busy, true);
  const stopped = await f.stop(pending.pendingRound);
  assert.equal(stopped.busy, false);
  assert.match(stopped.error, /已停止等待.*仍在运行/);
  assert.deepEqual(f.interrupted, []);

  // 3. Streaming extraction remains compatible and never exposes trailing status note
  const round = "stream-round-1";
  const streamed = extractStreamingReplyText(
    `${JSON.stringify({ round, text: "流式正文" })}\n\n${TRAILING_STATUS}`,
    round,
  );
  assert.deepEqual(streamed, { status: "complete", text: "流式正文", complete: true });

  // 4. Direct readReply error kind verification
  const reqText = prompt(round, "测试", { text: "hi" });
  const badPage = {
    agentId: "S",
    agent: { status: "idle" },
    entries: [
      { turnId: "t1", item: { type: "user_message", text: reqText, clientMessageId: round } },
      { turnId: "t1", item: { type: "assistant_message", text: `${JSON.stringify({ round, text: "ok" })}\n\n{"extra":1}` } },
    ],
  };
  assert.throws(
    () => readReply(badPage, "S", round, promptDigest(reqText)),
    err => err instanceof OfficeProtocolError && err.kind === "format",
  );
});
