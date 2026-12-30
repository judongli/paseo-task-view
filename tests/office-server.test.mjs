import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Office } from "../server/office.ts";
import { officeSendRpc, officeStateSchema } from "../shared/office.ts";

const direct = "请文档目录导航负责人来讲方案";
const invitation = (consent = direct, id = "L") => ({
  text: "我来邀请。", invite: { id, consent, invitation: "请直接开讲", background: "评审新方案" },
});

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "office-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "room.json");
  let room = new Office(file);
  const agents = [
    { id: "S", labels: { "paseo.role": "secretary" } },
    { id: "L", workspaceId: "w" },
    { id: "worker", workspaceId: "w", labels: { "paseo.parent-agent-id": "L" } },
    { id: "B", workspaceId: "b" },
  ];
  const workspaces = [{ id: "w", title: "文档目录导航" }, { id: "b", title: "打包" }];
  const sends = [];
  const page = { entries: [], agent: { status: "idle" } };
  const host = {
    workspaces: { list: async () => ({ entries: workspaces }) },
    agents: {
      list: async () => ({ entries: agents.map(agent => ({ agent })) }),
      ref: id => ({
        send: async (text, options) => {
          sends.push({ id, text, options });
          if (host.fail) throw new Error("private transport failure");
          page.agentId = id;
          page.entries = [{ turnId: options.messageId + "-turn",
            item: { type: "user_message", text, clientMessageId: options.messageId } }];
        },
        timeline: { refetch: async () => {
          if (host.readFailure) throw new Error("private transport error");
          return page;
        } },
      }),
    },
  };
  const get = () => room.get(host);
  const send = (text, target = "secretary", reference) => room.send(host, { text, target, reference });
  const data = () => JSON.parse(sends.at(-1).text.split("\n").at(-1));
  const answer = payload => {
    const round = sends.at(-1).options.messageId;
    page.entries.push({ turnId: round + "-turn", item: { type: "assistant_message",
      text: "\n\n---\n\n" + JSON.stringify({ round, ...payload }) } });
  };
  const reply = payload => { answer(payload); return get(); };
  return { file, submit: input => room.send(host, input), restart: () => { room = new Office(file); }, host, agents, workspaces, sends, page, get, send, data, answer, reply };
}

test("direct invite, independent unread cursors, reference, board and automatic return", async t => {
  const f = await fixture(t);
  await f.send(direct);
  assert.equal(f.data().direct.id, "L");
  assert.equal(f.sends[0].options.activeTurnBehavior, "queue");
  f.restart();
  f.answer(invitation());
  await Promise.all([f.get(), f.get()]);
  assert.deepEqual(f.sends.map(s => s.id), ["S", "L"]);
  assert.equal(f.data().background, "评审新方案");
  assert.deepEqual(f.data().missed, []);
  assert.match(f.sends.at(-1).text, /office:flow\?A\|B\|C/);
  const action = { kind: "show", markdown: "# 核心\n![目录结构](office:toc)", anchor: "目录结构" };
  const state = await f.reply({ text: "开讲", action });
  officeStateSchema.parse(state);
  assert.equal(state.leader.id, "L");
  assert.deepEqual(state.entries.at(-1).action, action);
  await f.send("第一问", "L", "图1");
  assert.equal(f.data().reference, "图1");
  await f.reply({ text: "第一答", action: { kind: "point", anchor: "目录结构", x: 0, y: 1 } });
  await f.send("第二问", "L");
  assert.deepEqual(f.data().missed, []);
  await f.reply({ text: "第二答" });
  await f.send("请记录");
  assert.deepEqual(f.data().missed.map(e => e.text), ["开讲", "第一问\n引用：图1", "第一答", "第二问", "第二答"]);
  await f.reply({ text: "已记" });
  await f.send("补充");
  await f.reply({ text: "收到" });
  await f.send("继续", "L");
  assert.deepEqual(f.data().missed.map(e => e.text), ["请记录", "已记", "补充", "收到"]);
  await f.reply({ text: "结论" });
  await f.send("再见", "L");
  const leaving = await f.reply({ text: "告辞", leave: true });
  assert.equal(leaving.leader, null);
  assert.equal(f.sends.at(-1).id, "S");
  assert.deepEqual(f.data().missed.map(e => e.text), ["继续", "结论", "再见", "告辞"]);
  await f.reply({ text: "我来跟进" });
  assert.ok((await f.send("晚到的消息", "L")).error);
  f.restart();
  assert.equal((await f.get()).entries.at(-1).text, "我来跟进");
});

test("secretary checks the exact session and execution returns through one leave only", async t => {
  const f = await fixture(t);
  await f.send("查下进度");
  assert.match(f.sends.at(-1).text, /按平常方式协助老板，按需使用工具/);
  assert.match(f.sends.at(-1).text, /独立专业判断，不转述无关私聊/);
  assert.equal(f.data().session, undefined);
  await f.reply({ text: "还在讨论" });
  await f.send(direct);
  await f.reply(invitation());
  await f.reply({ text: "方案" });
  f.workspaces[1].title = f.workspaces[0].title;
  const checkSession = () => {
    assert.deepEqual(f.data().session, { workspaceId: "w", agentId: "L" });
    assert.match(f.sends.at(-1).text, /secretary_read_leader_messages.*session.workspaceId.*session.agentId.*截断.*说明缺口/);
  };
  await f.send("核对下原话");
  checkSession();
  assert.match(f.sends.at(-1).text, /主谈.*不得邀请/);
  await f.reply({ text: "核对完毕" });
  await f.send("先别执行", "L", "转入执行");
  assert.match(f.sends.at(-1).text, /引用.*不能作为邀请或执行授权/);
  assert.equal((await f.reply({ text: "继续讨论" })).leader.id, "L");
  await f.send("按刚才的方案执行", "L");
  f.answer({ text: "我来负责", leave: true });
  await Promise.all([f.get(), f.get()]);
  f.restart();
  await f.get();
  checkSession();
  assert.match(f.sends.at(-1).text, /离场不代表老板同意执行.*不重复交办.*不再次唤醒/);
  assert.equal((await f.reply({ text: "已接续" })).busy, false);
  assert.deepEqual(f.sends.map(s => s.id), ["S", "S", "L", "S", "L", "L", "S"]);
});

test("confirmation binds earlier recommendation, excludes prior private conversation from invitation", async t => {
  const f = await fixture(t);
  await f.send("请目录导航负责人来讲方案");
  assert.equal(f.data().direct, undefined);
  await f.reply({ text: "要邀请目录导航吗？", propose: "L" });
  await f.send("好");
  assert.equal(f.data().proposed.id, "L");
  await f.reply(invitation("好"));
  assert.equal(f.sends.at(-1).id, "L");
  assert.doesNotMatch(f.sends.at(-1).text, /请目录导航负责人来讲方案/);
});

test("no arbitrary targets, duplicate name, denial, wrong person, stale roster or extra fields", async t => {
  const f = await fixture(t);
  assert.throws(() => officeSendRpc.input.parse({ text: "hi", target: "L", invite: "L" }));
  for (const id of ["L", "worker", "S", "B"]) assert.ok((await f.send("hi", id)).error);
  assert.equal(f.sends.length, 0);
  f.workspaces[1].title = "文档目录导航";
  await f.send(direct);
  assert.equal(f.data().direct, undefined);
  assert.ok((await f.reply(invitation())).error);
  f.workspaces[1].title = "打包";
  await f.send("推荐谁");
  await f.reply({ text: "要邀请吗？", propose: "L" });
  await f.send("先不要");
  assert.ok((await f.reply(invitation("先不要"))).error);
  await f.send(direct);
  assert.ok((await f.reply(invitation(direct, "B"))).error);
  await f.send(direct);
  f.agents[1].id = "replacement";
  assert.ok((await f.reply(invitation())).error);
  assert.ok(f.sends.every(s => s.id === "S"));
});

test("only bound finished turn, rewritten IDs, unrelated responses, concurrent send and restart", async t => {
  const f = await fixture(t);
  await Promise.all([f.send("你好"), f.send("重复")]);
  assert.equal(f.sends.length, 1);
  const row = f.page.entries[0];
  row.item.clientMessageId = "rewritten";
  f.page.entries.push({ turnId: "foreign", item: { type: "assistant_message", text: "隐私" } });
  f.page.agent.activeTurn = { turnId: row.turnId };
  assert.ok((await f.get()).busy);
  f.answer({ text: "答复" });
  assert.ok((await f.get()).busy);
  f.page.agent.activeTurn = { turnId: "next" };
  f.page.entries.push({ turnId: "next", item: { type: "assistant_message", text: "隐私" } });
  const state = await f.get();
  assert.deepEqual(state.entries.map(e => e.text), ["你好", "答复"]);
  await f.send("继续");
  assert.ok((await f.reply({ round: "wrong", text: "隐私" })).error);
  assert.doesNotMatch(await readFile(f.file, "utf8"), /隐私/);
});

test("send failure and expired round release busy without replay", async t => {
  const f = await fixture(t);
  f.host.fail = true;
  const failed = await f.send("失败");
  assert.ok(failed.error && !failed.busy);
  f.host.fail = false;
  await f.send("重试");
  const disk = JSON.parse(await readFile(f.file, "utf8"));
  disk.pending.since = 0;
  await writeFile(f.file, JSON.stringify(disk));
  f.restart();
  assert.ok((await f.get()).error);
  assert.equal(f.sends.length, 2);
  await f.send("再发一次");
  assert.equal((await f.reply({ text: "成功" })).busy, false);
});

test("transient read retries the same round, no unbound or mixed messages", async t => {
  const f = await fixture(t);
  await f.send("请介绍");
  f.answer({ text: "回复" });
  f.page.error = "sensitive";
  const retry = await f.get();
  assert.ok(retry.busy);
  assert.doesNotMatch(retry.error, /sensitive/);
  delete f.page.error;
  const row = f.page.entries[0];
  const prompt = row.item.text;
  f.page.agent.status = "running";
  row.item.clientMessageId = "different";
  row.item.text += " additional unrelated content";
  assert.ok((await f.get()).busy);
  row.item.text = prompt;
  f.page.agent.status = "idle";
  delete row.item.clientMessageId;
  row.item.messageId = f.sends[0].options.messageId;
  assert.equal((await f.get()).entries.at(-1).text, "回复");
  assert.equal(f.sends.length, 1);
  await f.send("新问题");
  f.page.entries.push({ turnId: f.page.entries[0].turnId, item: { type: "user_message", text: "别处" } });
  assert.ok((await f.reply({ text: "不应显示" })).error);
  assert.doesNotMatch(await readFile(f.file, "utf8"), /不应显示|别处/);
});

test("unsolicited invitation on unrelated text and failed opening never grant a seat", async t => {
  const f = await fixture(t);
  await f.send("谁来讲");
  await f.reply({ text: "请他吗", propose: "L" });
  await f.send("今天还有什么会");
  assert.ok((await f.reply(invitation("今天还有什么会"))).error);
  await f.send(direct);
  f.host.fail = true;
  const failed = await f.reply(invitation());
  assert.equal(failed.busy, false);
  assert.equal(failed.leader, null);
  assert.ok((await f.send("旧消息", "L")).error);
});

test("a shortened name needs a proposal even when unique", async t => {
  const f = await fixture(t);
  const short = "请目录导航负责人来讲方案";
  await f.send(short);
  assert.equal(f.data().direct, undefined);
  assert.ok((await f.reply(invitation(short))).error);
  assert.deepEqual(f.sends.map(s => s.id), ["S"]);
});

test("opening survives refetch rejection, page error and restart without a second invitation", async t => {
  const f = await fixture(t);
  await f.send(direct);
  await f.reply(invitation());
  const pending = await readFile(f.file, "utf8");
  f.host.readFailure = true;
  const first = await f.get();
  assert.ok(first.busy && first.leader.id === "L");
  assert.equal(await readFile(f.file, "utf8"), pending);
  f.restart();
  f.host.readFailure = false;
  f.page.error = "temporary failure";
  const second = await f.get();
  assert.ok(second.busy && second.leader.id === "L");
  assert.equal(await readFile(f.file, "utf8"), pending);
  delete f.page.error;
  const done = await f.reply({ text: "开讲" });
  assert.ok(!done.busy && !done.error && done.leader.id === "L");
  assert.deepEqual(f.sends.map(s => s.id), ["S", "L"]);
});

test("untagged finished exchange requires exact request and one matching round", async t => {
  const f = await fixture(t);
  for (const missing of ["request", "answer", "both"]) {
    await f.send("问题");
    f.answer({ text: "别处", round: "other" });
    f.answer({ text: "本轮" });
    const [request, other, answer] = f.page.entries;
    other.turnId = "unrelated";
    if (missing !== "answer") delete request.turnId;
    if (missing !== "request") delete answer.turnId;
    delete request.item.clientMessageId;
    f.page.agent.status = "running";
    assert.ok((await f.get()).busy);
    f.page.agent.status = "idle";
    const done = await f.get();
    assert.ok(!done.busy && !done.error);
    assert.equal(done.entries.at(-1).text, "本轮");
  }
  assert.doesNotMatch(await readFile(f.file, "utf8"), /别处/);
});

test("untagged idle turn fails promptly on absent, foreign, ambiguous or crossed replies", async t => {
  const f = await fixture(t);
  for (const problem of ["empty", "foreign", "duplicate", "altered", "missing header", "boundary", "null text"]) {
    await f.send("问题");
    const request = f.page.entries[0];
    delete request.turnId;
    if (problem === "missing header") request.item.text = "replacement";
    if (problem === "altered") request.item.text += " changed";
    if (problem === "boundary") f.page.entries.push({ item: { type: "user_message", text: "other" } });
    if (problem === "duplicate") f.answer({ text: "隐私" });
    if (problem !== "empty") f.answer({
      text: problem === "null text" ? null : "隐私",
      ...(problem === "foreign" ? { round: "wrong" } : {}),
    });
    const failed = await f.get();
    assert.ok(!failed.busy && failed.error, problem);
  }
  assert.doesNotMatch(await readFile(f.file, "utf8"), /隐私/);
});

test("null optionals, image alt shared with a heading and repeated prose keep text and material", async t => {
  const f = await fixture(t);
  await f.send(direct);
  await f.reply({ ...invitation(), action: null, propose: null, leave: null });
  const markdown = "# 目录结构\n![目录结构](office:toc)\n重复，重复";
  const state = await f.reply({
    text: "讲图", invite: null, propose: null, leave: null,
    action: { kind: "show", markdown, anchor: "目录结构", title: null, x: null, y: null, label: null },
  });
  assert.ok(!state.error && state.leader.id === "L");
  assert.equal(state.entries.at(-1).text, "讲图");
  assert.deepEqual(state.entries.at(-1).action, { kind: "show", markdown, anchor: "目录结构" });
  await f.send("继续", "L");
  const result = await f.reply({ text: "继续讲", action: { kind: "point", markdown: null, anchor: "重复" } });
  assert.equal(result.error, undefined);
  assert.equal(result.entries.at(-1).text, "继续讲");
  assert.equal(result.entries.at(-3).action.markdown, markdown);
  officeStateSchema.parse(result);
});

test("wire nulls normalize to absent optional values without relaxing required fields", () => {
  assert.equal(officeSendRpc.input.parse({ text: "你好", target: "secretary", reference: null }).reference, undefined);
  const state = officeStateSchema.parse({
    leader: null, busy: false, error: null,
    entries: [{ id: "1", role: "leader", name: "L", text: "解释", action: { kind: "point", x: null, label: null } }],
  });
  assert.equal(state.entries[0].action.x, undefined);
  assert.equal(state.error, undefined);
  assert.throws(() => officeSendRpc.input.parse({ text: null, target: "secretary" }));
});

const markdown = [
  "# 目录导航", "![跳转路径](office:flow?目录|选章|正文)", "",
  "| 方案 | 代价 |", "| --- | --- |", "| 常驻 | 占用正文宽度 |", "",
  "## 先上线折叠目录",
].join("\n");
const steps = [
  { text: "看中间的选章节点，选完就能回正文。", anchor: "跳转路径", label: "选章", mark: "circle", x: 0.5, y: 0.5 },
  { text: "表中常驻方案会挤压正文，窄屏尤其明显。", anchor: "占用正文宽度", mark: "underline" },
  { text: "建议先保住阅读宽度，能否接受切章多点一次？", anchor: "先上线折叠目录", mark: "point" },
];

test("leader can give a long opening without actions and show a document with any number of steps", async t => {
  const f = await fixture(t);
  await f.send(direct);
  await f.reply(invitation());
  const text = "读者在手机上阅读长文，需要随时切章又不遮挡正文。".repeat(400);
  const opening = officeStateSchema.parse(await f.reply({ text }));
  assert.equal(opening.entries.at(-1).text, text);
  assert.equal(opening.entries.at(-1).action, undefined);
  assert.equal(opening.leader.id, "L");
  assert.equal(opening.busy, false);
  const show = { kind: "show", markdown: "# 导航" };
  const many = Array.from({ length: 12 }, (_, i) => ({ text: i === 6 ? text : String(i) }));
  for (const action of [show, { ...show, steps: [{ text }] }, { ...show, steps: many }]) {
    await f.send("展示方案", "L");
    const state = officeStateSchema.parse(await f.reply({ text, action }));
    assert.equal(state.error, undefined);
    assert.equal(state.entries.at(-1).text, text);
    assert.deepEqual(state.entries.at(-1).action, action);
    f.restart();
    assert.deepEqual((await f.get()).entries, state.entries);
  }
  await f.send("结束", "L");
  await f.reply({ text: "再见", leave: true });
  assert.equal(f.sends.at(-1).id, "S");
  assert.equal(f.data().missed.find(e => e.role === "leader").text, text);
  assert.deepEqual(f.data().missed.at(-3).action.steps, many);
});

function assertLeaderExplanation(prompt) {
  assert.match(prompt, /没读过文档.*不了解背景/);
  assert.match(prompt, /技术评审.*完整需求.*结合文档.*逐点.*别逐条念目录/);
  assert.match(prompt, /关键概念.*因果和取舍/);
  assert.match(prompt, /读图.*关系.*朗读.*不看屏幕/);
  assert.match(prompt, /听老板安排.*不套固定模板.*不限定段数或字数/);
}

test("one leader turn supplies a complete talk, interruption points into the same document", async t => {
  const { boardBlocks, locate } = await import("../client/office-board-logic.ts");
  const f = await fixture(t);
  await f.send(direct);
  await f.reply(invitation());
  assert.equal(f.data().opening, true);
  const prompt = f.sends.at(-1).text;
  assertLeaderExplanation(prompt);
  assert.match(prompt, /入场或重讲.*先交代.*情境.*困难.*引出方案/);
  assert.match(prompt, /主动.*不等老板/);
  assert.match(prompt, /是否使用工作台的展示、指向和标注，都由你决定/);
  assert.match(prompt, /老板本轮明确要求转入执行.*进展图和定时跟进.*leave:true.*不另行唤醒/);
  assert.doesNotMatch(prompt, /3-6 项|30-60|只写一句开场|直接 show 开讲|是否用工具/);
  const action = { kind: "show", title: "导航", markdown, steps };
  f.answer({ text: "我建议先做折叠目录。", action });
  const row = f.page.entries.at(-1);
  row.item.text = "---\n\n```json\n" + row.item.text.replace("\n\n---\n\n", "") + "\n```";
  const state = officeStateSchema.parse(await f.get());
  const entry = state.entries.at(-1);
  assert.equal(entry.text, "我建议先做折叠目录。");
  assert.deepEqual(entry.action, action);
  const blocks = boardBlocks(entry.action.markdown);
  assert.deepEqual(entry.action.steps.map(s => blocks[locate(blocks, s.anchor)].kind), ["image", "table", "heading"]);
  f.restart();
  assert.deepEqual((await f.get()).entries.at(-1), entry);
  assert.deepEqual(f.sends.map(s => s.id), ["S", "L"]);

  const reference = "讲到第 2 段：" + steps[1].text;
  await f.send("宽屏呢？", "L", reference);
  assertLeaderExplanation(f.sends.at(-1).text);
  assert.match(f.sends.at(-1).text, /追问以本轮 text 为准.*刚讲到.*直接答疑.*自然接回/);
  assert.equal(f.data().opening, false);
  assert.equal(f.data().currentMarkdown, markdown);
  assert.equal(f.data().reference, reference);
  const point = { kind: "point", anchor: "占用正文宽度", mark: "underline" };
  const answer = await f.reply({ text: "宽屏可以常驻。", action: { ...point, markdown: "误带的新文档", steps } });
  assert.deepEqual(answer.entries.at(-1).action, point);
  await f.send("重新讲一遍", "L");
  assert.equal(f.data().currentMarkdown, markdown);
  assert.deepEqual((await f.reply({ text: "再看一遍。", action })).entries.at(-1).action, action);
  assert.equal(f.sends.length, 4);
});

test("malformed optional steps do not lose the answer, document, seat or old records", async t => {
  const f = await fixture(t);
  await f.send(direct);
  await f.reply(invitation());
  const show = { kind: "show", markdown };
  for (const malformed of [null, "bad", {}, [], [null, { text: " " }, { anchor: "缺发言" }]]) {
    const state = await f.reply({ text: "开场", action: { ...show, steps: malformed, mark: "unknown" } });
    assert.equal(state.error, undefined);
    assert.equal(state.leader.id, "L");
    assert.equal(state.entries.at(-1).text, "开场");
    assert.equal(state.entries.at(-1).action.markdown, markdown);
    assert.equal(state.entries.at(-1).action.steps, undefined);
    await f.send("重讲", "L");
  }
  const partial = await f.reply({ text: "补充", action: { ...show, steps: [
    null, { text: " 无定位 " }, { anchor: "缺发言" }, { text: "仍保留", anchor: " " },
  ] } });
  assert.deepEqual(partial.entries.at(-1).action.steps.map(s => s.text), ["无定位", "仍保留"]);
  await f.send("重讲", "L");
  const mixed = [steps[0], null, { text: " ", anchor: "a" }, { ...steps[1], x: 0, y: 2, mark: "bad" }, steps[2]];
  const result = await f.reply({ text: "重讲", action: show, steps: mixed });
  const clean = result.entries.at(-1).action.steps;
  assert.deepEqual(clean.map(s => s.text), steps.map(s => s.text));
  assert.equal(clean[1].mark, undefined);
  assert.equal(clean[1].x, undefined);
  assert.equal(clean[1].y, undefined);
  const disk = JSON.parse(await readFile(f.file, "utf8"));
  disk.entries.at(-1).action.steps = [...steps, ...steps, steps[2]];
  disk.entries.at(-3).action.steps = "bad";
  await writeFile(f.file, JSON.stringify(disk));
  f.restart();
  const history = (await f.get()).entries;
  assert.equal(history.at(-3).action.markdown, markdown);
  assert.equal(history.at(-3).action.steps, undefined);
  assert.deepEqual(history.at(-1).action.steps, disk.entries.at(-1).action.steps);
});

async function presentation(t, fields = { steps, more: true }) {
  const f = await fixture(t);
  await f.send(direct);
  await f.reply(invitation());
  const state = await f.reply({ text: "开讲", action: { kind: "show", title: "目录", markdown, ...fields } });
  const source = state.entries.at(-1).id;
  const prepare = (changes = {}) => f.submit({ text: "继续备讲", target: "L", prepare: source, ...changes });
  const ask = (index = 1, target = "L") => f.submit({ text: "为什么", target, progress: { source, index } });
  return { ...f, source, prepare, ask, state };
}

const extra = { text: "补充窄屏对比" };
const batch = { text: "摘要", action: { kind: "show", more: true, steps: [steps[2], extra, extra] } };

test("silent preparation survives restart, merges once and never chains", async t => {
  const f = await presentation(t);
  for (const changes of [{ prepare: "stale" }, { target: "B" }, { target: "secretary" }, { text: "别的请求" }]) {
    await f.prepare(changes);
  }
  assert.equal(f.sends.length, 2);
  const [pending] = await Promise.all([f.prepare(), f.prepare()]);
  assert.equal(officeStateSchema.parse(pending).preparing, f.source);
  assert.equal(pending.busy, false);
  assert.deepEqual(pending.entries, f.state.entries);
  assert.deepEqual(f.data().steps, steps);
  assert.equal(f.data().currentMarkdown, markdown);
  const prompt = f.sends.at(-1).text;
  assertLeaderExplanation(prompt);
  assert.match(prompt, /只续写讲稿，不调用工具，不执行任务，不另行联系/);
  assert.match(prompt, /静默备讲.*不能假定老板已听/);
  assert.match(prompt, /承接已有讲稿末尾.*自然引出后续/);
  assert.match(prompt, /沿用 currentMarkdown.*不重复已有段落/);
  f.restart();
  await f.prepare();
  f.answer(batch);
  const [done, again] = await Promise.all([f.get(), f.get()]);
  assert.equal(done.preparing, undefined);
  assert.equal(done.error, undefined);
  const expected = structuredClone(f.state.entries);
  Object.assign(expected.at(-1).action, { steps: [...steps, extra], more: false });
  assert.deepEqual(done.entries, expected);
  assert.deepEqual(again.entries, expected);
  await f.prepare();
  assert.deepEqual(f.sends.map(s => s.id), ["S", "L", "L"]);
});

test("only explicit more on a valid show qualifies and failures permit manual continuation", async t => {
  for (const fields of [{ steps }, { steps, more: "true" }, { more: true }, { steps: [], more: true }]) {
    const f = await presentation(t, fields);
    await f.prepare();
    assert.equal(f.sends.length, 2);
  }
  for (const mode of ["send", "leave", "roster", "timeout", "document", "empty"]) {
    const f = await presentation(t);
    f.host.fail = mode === "send";
    await f.prepare();
    f.host.fail = false;
    if (mode === "timeout") {
      const disk = JSON.parse(await readFile(f.file, "utf8"));
      disk.preparation.since = 0;
      await writeFile(f.file, JSON.stringify(disk));
    }
    if (mode === "roster") f.agents[1].id = "other";
    const result = await f.reply({ ...batch, leave: mode === "leave", action: { ...batch.action,
      ...(mode === "document" && { markdown: "替换" }), ...(mode === "empty" && { steps: [] }) } });
    assert.match(result.error, /手动/, mode);
    assert.equal(result.preparing, undefined);
    assert.equal(result.busy, false);
    assert.deepEqual(result.entries.at(-1).action.steps, steps);
    f.agents[1].id = "L";
    await f.prepare();
    assert.equal(f.sends.length, 3);
    assert.equal((await f.send("继续", "L")).busy, true);
    assert.equal((await f.reply({ text: "继续讲" })).error, undefined);
  }
});

test("queued question supplies reading position and a fresh show discards prepared steps", async t => {
  const f = await presentation(t);
  await f.prepare();
  f.page.agent.activeTurn = { turnId: f.page.entries[0].turnId };
  f.answer(batch);
  const late = f.page.entries;
  const next = await f.ask();
  assert.ok(next.busy && next.preparing === f.source);
  assert.equal(f.sends.at(-1).options.activeTurnBehavior, "queue");
  assert.deepEqual(f.data().progress, {
    source: f.source, index: 1, shown: [steps[0]], current: steps[1], planned: [steps[2]],
  });
  assert.match(f.sends.at(-1).text, /可能未读完/);
  delete f.page.agent.activeTurn;
  f.page.entries.unshift(...late);
  f.restart();
  assert.equal((await f.get()).busy, true);
  const answer = await f.reply({ text: "原因", action: { kind: "show", steps: [extra] } });
  assert.equal(answer.preparing, undefined);
  assert.notEqual(answer.entries.at(-1).id, f.source);
  assert.deepEqual(answer.entries.at(-1).action, { kind: "show", title: "目录", markdown, steps: [extra] });
  assert.deepEqual(answer.entries.at(-3).action.steps, steps);
  await f.prepare();
  assert.equal(f.sends.length, 4);
  await f.ask();
  assert.equal(f.data().progress, undefined);
});

test("unrelated, changed, mixed or unverified active turns are never interrupted", async t => {
  for (const mode of ["foreign", "mixed", "changed", "unavailable", "secretary"]) {
    const f = await presentation(t);
    await f.prepare();
    const row = f.page.entries[0];
    f.page.agent.activeTurn = { turnId: mode === "foreign" ? "other" : row.turnId };
    if (mode === "mixed") f.page.entries.push({ turnId: row.turnId, item: { type: "user_message", text: "other" } });
    if (mode === "changed") row.item.text += "changed";
    f.host.readFailure = mode === "unavailable";
    await f.ask(9, mode === "secretary" ? "secretary" : "L");
    assert.equal(f.data().progress, undefined);
    assert.equal(f.sends.at(-1).id, mode === "secretary" ? "S" : "L");
    assert.equal(f.sends.at(-1).options.activeTurnBehavior, "queue");
    f.host.readFailure = false;
    delete f.page.agent.activeTurn;
    const state = await f.reply({ text: "收到" });
    assert.equal(state.entries.at(-1).text, "收到");
    await f.prepare();
    assert.equal(f.sends.length, 4);
  }
});

test("queued text and point answers preserve one silent batch across restart", async t => {
  for (const action of [undefined, { kind: "point", anchor: "跳转路径" }]) {
    const f = await presentation(t);
    await f.prepare();
    const history = f.page.entries;
    f.page.agent.activeTurn = { turnId: history[0].turnId };
    const queued = await f.ask();
    assert.equal(queued.entries.at(-1).text, "为什么");
    assert.equal(f.sends.at(-1).options.activeTurnBehavior, "queue");
    const question = f.page.entries;
    f.page.entries = history;
    f.page.agent.activeTurn = { turnId: question[0].turnId };
    const round = f.sends[2].options.messageId;
    history.push({ turnId: history[0].turnId, item: { type: "assistant_message",
      text: JSON.stringify({ round, ...batch }) } }, ...question);
    f.restart();
    const waiting = await f.get();
    assert.equal(waiting.busy, true);
    assert.deepEqual(waiting.entries.at(-2).action.steps, steps);
    delete f.page.agent.activeTurn;
    const done = await f.reply({ text: "答疑", action });
    assert.equal(done.busy, false);
    assert.equal(done.preparing, undefined);
    assert.equal(done.error, undefined);
    assert.equal(done.entries.at(-1).text, "答疑");
    assert.deepEqual(done.entries.at(-1).action, action);
    assert.equal(done.entries.at(-3).id, f.source);
    assert.deepEqual(done.entries.at(-3).action.steps, [...steps, extra]);
    assert.equal(done.entries.at(-3).action.more, false);
    assert.equal(done.entries.length, f.state.entries.length + 2);
    await f.prepare();
    assert.equal(f.sends.length, 4);
  }
});

test("late batch after secretary or leader answer only attaches to a surviving document", async t => {
  for (const target of ["secretary", "L"]) {
    for (const action of [undefined, { kind: "point", anchor: "跳转路径" }, { kind: "hide" }, { kind: "show", markdown }]) {
      const f = await presentation(t);
      await f.prepare();
      f.answer(batch);
      const history = f.page.entries;
      await f.ask(0, target);
      const answered = await f.reply({ text: "已回答", action });
      const keep = !action || action.kind === "point";
      assert.equal(answered.busy, false);
      assert.equal(answered.preparing, keep ? f.source : undefined);
      assert.equal(answered.entries.at(-1).role, target === "L" ? "leader" : "secretary");
      f.restart();
      f.page.agentId = "L";
      f.page.entries = history;
      const done = await f.get();
      assert.equal(done.preparing, undefined);
      assert.equal(done.entries.at(-1).text, "已回答");
      assert.equal(done.entries.at(-3).action.more, false);
      assert.deepEqual(done.entries.at(-3).action.steps, keep ? [...steps, extra] : steps);
      await f.prepare();
      assert.equal(f.sends.length, 4);
    }
  }
});

test("failed preparation cannot swallow a queued answer or trigger another automatic send", async t => {
  const f = await presentation(t);
  await f.prepare();
  f.answer({ text: "无效讲稿" });
  const history = f.page.entries;
  await f.ask();
  f.page.entries.unshift(...history);
  const done = await f.reply({ text: "正常回答" });
  assert.equal(done.entries.at(-1).text, "正常回答");
  assert.match(done.error, /手动/);
  assert.equal(done.preparing, undefined);
  await f.prepare();
  assert.equal(f.sends.length, 4);
  assert.equal((await f.send("继续讲", "L")).busy, true);
});

for (const text of [direct + "这句话怎么翻译", "好，晚点再请"]) {
  test(`no invitation authorization for ${text}`, async t => {
    const f = await fixture(t);
    await f.send("谁来讲");
    await f.reply({ text: "请他吗", propose: "L" });
    await f.send(text);
    assert.equal(f.data().direct, undefined);
    assert.equal(f.data().proposed, undefined);
    assert.ok((await f.reply(invitation(text))).error);
    assert.deepEqual(f.sends.map(s => s.id), ["S", "S"]);
  });
}

test("natural immediate invitation and proposal confirmation remain valid", async t => {
  for (const text of ["帮我请文档目录导航的负责人过来讲讲翻译方案吧！", "好的，请他进来吧"]) {
    const f = await fixture(t);
    if (text.startsWith("好的")) {
      await f.send("谁来讲");
      await f.reply({ text: "请他吗", propose: "L" });
    }
    await f.send(text);
    await f.reply(invitation(text));
    assert.equal(f.sends.at(-1).id, "L");
  }
});

test("reports survive an in-flight secretary round, dedupe only its matching answer and preserve unread context", async t => {
  const f = await fixture(t);
  const report = { key: "one", reportedAt: "2027-01-01T10:00:00Z", summary: "要发布吗？" };
  const office = new Office(f.file, { pendingReports: async () => [report] });
  t.after(() => office.close());
  const state = await f.send("进度如何？");
  await Promise.all([office.syncReports(report), office.syncReports()]);
  const saved = JSON.parse(await readFile(f.file, "utf8"));
  assert.equal(saved.pending.round, state.pendingRound);
  assert.deepEqual(saved.heard, { secretary: 0, leader: 0 });
  assert.deepEqual(saved.entries.map(e => e.text), ["进度如何？", report.summary]);
  f.restart();
  const result = await f.reply({ text: report.summary, action: { kind: "hide" } });
  assert.equal(result.entries.length, 2);
  assert.equal(result.entries[1].action.kind, "hide");
  assert.equal(result.busy, false);
  assert.equal(f.sends.length, 1);
  await f.send("请再说一遍");
  assert.ok(f.data().missed.some(entry => entry.text === report.summary));
  const repeated = await f.reply({ text: report.summary });
  assert.equal(repeated.entries.filter(e => e.text === report.summary).length, 2);
});

test("report arriving while poll awaits the timeline does not overwrite a distinct answer or consume the question on failure", async t => {
  const f = await fixture(t);
  const reports = [];
  const office = new Office(f.file, { pendingReports: async () => reports });
  t.after(() => office.close());
  await f.send("第一问");
  const gate = Promise.withResolvers();
  const started = Promise.withResolvers();
  const polling = office.get({ agents: { ref: () => ({ timeline: {
    refetch: () => { started.resolve(); return gate.promise; },
  } }) } });
  await started.promise;
  reports.push({ key: "two", reportedAt: "2027-01-01T10:00:00Z", summary: "请验收" });
  const sync = office.syncReports(reports[0]);
  f.answer({ text: "请验收\n\n另外一件事已核实" });
  gate.resolve(f.page);
  await Promise.all([polling, sync]);
  assert.deepEqual((await f.get()).entries.map(e => e.text), ["第一问", "请验收", "另外一件事已核实"]);
  const second = await f.send("第二问");
  await office.syncReports({ ...reports[0], key: "three", summary: "新汇报" });
  await office.stop(f.host, { round: second.pendingRound });
  const disk = JSON.parse(await readFile(f.file, "utf8"));
  assert.deepEqual(disk.excluded, [second.entries.at(-1).id]);
  assert.equal(f.sends.length, 2);
});

test("a failed report write automatically retries without a client, a send, or a read marker", async t => {
  const dir = await mkdtemp(join(tmpdir(), "office-retry-"));
  const file = join(dir, "room.json");
  const office = new Office(file);
  t.after(async () => { await office.close(); await rm(dir, { recursive: true, force: true }); });
  const report = { key: "retry", reportedAt: "2027-01-01T10:00:00Z", summary: "请决定" };
  const write = office.write.bind(office);
  const saved = Promise.withResolvers();
  let attempts = 0;
  office.write = async room => {
    if (++attempts === 1) throw new Error("temporary write failure");
    await write(room);
    saved.resolve();
  };
  await office.syncReports(report);
  await saved.promise;
  const disk = JSON.parse(await readFile(file, "utf8"));
  assert.equal(attempts, 2);
  assert.deepEqual(disk.entries.map(e => e.text), [report.summary]);
  assert.deepEqual(disk.heard, { secretary: 0, leader: 0 });
});

const discussion = "我们的需求是这样的。我们会定期的去调整冒烟用例。但是开发不能随便的加，但是现在 ai 谁也管不住。所以需要一个比较合适的方案。目前两个方案按觉都不是那么合适。让leader 过来聊聊";
const feedback = "以后不用专门再确认一下，我觉得我说让 leader 来已经很明确的，不要再确认一次。你看看这个问题怎么解决，找人解决";

async function smokeProposal(t, answer = "请 Smoke 负责人过来聊聊吗？") {
  const f = await fixture(t);
  f.workspaces[0].title = "Smoke";
  await f.send("冒烟用例方案谁负责？");
  const state = await f.reply({ text: answer, propose: "L" });
  f.restart();
  return { ...f, proposalId: state.proposalId };
}

test("discussion ending in an imperative uses the displayed Smoke proposal exactly once", async t => {
  const f = await smokeProposal(t);
  assert.ok(f.proposalId);
  await f.submit({ target: "secretary", text: discussion, proposalId: f.proposalId });
  assert.equal(f.data().direct.id, "L");
  assert.equal(f.data().proposed, undefined);
  f.restart();
  await f.reply(invitation(discussion));
  await f.get();
  assert.deepEqual(f.sends.map(s => s.id), ["S", "S", "L"]);
});

for (const text of ["好。" + feedback, "好的！下次别再问我了。请优化一下。", "可以。今后不必重复确认。", "行。无需二次确认。我的意思很清楚。"]) {
  test("standalone consent with confirmation feedback and image: " + text.slice(0, 12), async t => {
    const f = await smokeProposal(t);
    await f.submit({ target: "secretary", text, proposalId: f.proposalId,
      images: [{ mimeType: "image/png", data: "iVBORw0KGgo=" }] });
    assert.equal(f.data().proposed.id, "L");
    assert.equal(f.data().imageCount, 1);
    await f.reply(invitation(text));
    assert.equal(f.sends.at(-1).id, "L");
    assert.equal(f.sends.at(-1).options.images, undefined);
  });
}

test("feedback, vetoes, hypothetical or quoted discussion never grant attendance or board changes", async t => {
  for (const text of [feedback, "以后不用再确认。", "好。以后不用再确认。先别请他。", "行。下次不要再确认，换打包来。",
    "好。不要再确认。等我通知。", "好。不要再确认。你找他来解决", "好。以后不用再确认。要是方便就请他。",
    "如果方案通过。让他来汇报", "“让 leader 过来聊聊”", "先不要让他来汇报", "换个话题。让他来汇报",
    "打包也要讨论。让 leader 过来聊聊", "让他来汇报还是算了", "让他来汇报？"]) {
    const f = await smokeProposal(t);
    await f.submit({ text, target: "secretary", proposalId: f.proposalId });
    assert.equal(f.data().direct, undefined, text);
    assert.equal(f.data().proposed, undefined, text);
    const state = await f.reply({ ...invitation(text), text: "已转达修改需求", action: { kind: "hide" } });
    assert.equal(state.leader, null);
    assert.match(state.error, /未邀请.*可能已执行其他工作.*避免重复发送/);
    assert.equal(state.entries.at(-2).text, "已转达修改需求");
    assert.equal(state.entries.at(-1).role, "system");
    assert.ok(state.entries.every(e => !e.action));
    assert.deepEqual(f.sends.map(s => s.id), ["S", "S"]);
  }
});

test("a single explicit task or leader association binds just the next command", async t => {
  for (const [question, answer] of [["文档目录导航进展如何？", "还在评审"], ["谁在跟进？", "文档目录导航的负责人在跟进。"]]) {
    const f = await fixture(t);
    await f.send(question);
    await f.reply({ text: answer });
    f.restart();
    await f.send("让他来汇报");
    assert.equal(f.data().direct.id, "L");
    await f.reply(invitation("让他来汇报"));
    assert.equal(f.sends.at(-1).id, "L");
  }
});

test("multiple names, intervening topic, changed candidate or secretary, stale source and timed reports break focus", async t => {
  for (const mode of ["multiple", "topic", "candidate", "secretary", "expired", "legacy", "wrongId", "report", "reference"]) {
    const f = await smokeProposal(t, mode === "multiple" ? "Smoke 和打包都在，先请 Smoke 吗？" : undefined);
    if (mode === "multiple") assert.equal(f.proposalId, undefined);
    if (mode === "topic") {
      await f.send("明天是什么日子？");
      await f.reply({ text: "周三" });
    }
    if (mode === "candidate") f.agents[1].id = "replacement";
    if (mode === "secretary") f.agents[0].id = "S2";
    if (mode === "expired" || mode === "legacy") {
      const room = JSON.parse(await readFile(f.file, "utf8"));
      if (mode === "expired") room.proposal.at -= 11 * 60000;
      else delete room.proposal.at;
      await writeFile(f.file, JSON.stringify(room));
    }
    if (mode === "report") {
      const office = new Office(f.file);
      await office.syncReports({ key: "timer", reportedAt: new Date().toISOString(), summary: "打包需要决策" });
      await office.close();
    }
    await f.submit({ target: "secretary", text: "让他来汇报", reference: mode === "reference" ? "请 Smoke 来" : undefined,
      proposalId: mode === "wrongId" ? "wrong" : mode === "topic" ? undefined : f.proposalId });
    assert.equal(f.data().direct, undefined, mode);
    assert.equal(f.data().proposed, undefined, mode);
  }
});

test("task vocabulary is not a veto, while wrong consent, ID or round still blocks the invitation", async t => {
  for (const mode of ["valid", "partial", "id", "round"]) {
    const f = await fixture(t);
    f.workspaces[0].title = "免重复确认反馈";
    const text = "让免重复确认反馈的负责人来汇报";
    await f.send(text);
    assert.equal(f.data().direct.id, "L");
    const state = await f.reply({ ...invitation(mode === "partial" ? "来汇报" : text, mode === "id" ? "B" : "L"),
      ...(mode === "round" ? { round: "wrong" } : {}) });
    assert.equal(state.leader?.id, mode === "valid" ? "L" : undefined);
    if (mode === "round") assert.ok(!state.entries.some(e => e.text === "我来邀请。"));
  }
});

const smokeTitle = "调研 infcode/e2e Smoke 用例防乱改与定期提升管控方案";
const options464 = "你看是直接拍板定方案（以及要不要现在授权他动手实现），还是我请 **「调研 infcode/e2e Smoke 用例防乱改与定期提升管控方案」** 的负责人进来细讲细节？";

for (const [text, allowed] of [[discussion, true], ["让他来汇报", true], ["好", false], ["好。" + feedback, false]]) {
  test("464 offers several actions for one Smoke leader: " + text.slice(0, 10), async t => {
    const f = await fixture(t);
    f.workspaces[0].title = smokeTitle;
    f.workspaces[1].title = "infcode";
    await f.send("冒烟用例管控方案进展如何？");
    const { proposalId } = await f.reply({ text: options464, propose: "L" });
    assert.ok(proposalId);
    f.restart();
    await f.submit({ text, target: "secretary", proposalId });
    assert.equal(f.data().direct?.id, allowed ? "L" : undefined);
    assert.equal(f.data().proposed, undefined);
    const result = await f.reply(invitation(text));
    assert.equal(result.leader?.id, allowed ? "L" : undefined);
    assert.deepEqual(f.sends.map(s => s.id), allowed ? ["S", "S", "L"] : ["S", "S"]);
  });
}

test("a veto, quotation, replacement, alternative or prerequisite invalidates the entire invitation", async t => {
  for (const text of ["千万别执行。让leader 过来聊聊", "原文如下：\n让leader 过来聊聊", "换成小王。让他来汇报",
    "让 Smoke 负责人来或让小王来", "让 Smoke 负责人来这事作废", "请 Smoke 负责人来之前先问我"]) {
    const f = await smokeProposal(t);
    assert.ok(f.proposalId);
    await f.submit({ text, target: "secretary", proposalId: f.proposalId });
    assert.equal(f.data().direct, undefined, text);
    assert.equal(f.data().proposed, undefined, text);
    assert.equal((await f.reply(invitation(text))).leader, null, text);
    assert.deepEqual(f.sends.map(s => s.id), ["S", "S"]);
  }
});

test("an alternative person outside the roster prevents both consent and pronoun resolution", async t => {
  for (const text of ["好", "让他来汇报"]) {
    const f = await smokeProposal(t, "请 Smoke 负责人或小王来？");
    await f.submit({ text, target: "secretary", proposalId: f.proposalId });
    assert.equal(f.data().proposed, undefined);
    assert.equal(f.data().direct, undefined);
    assert.equal((await f.reply(invitation(text))).leader, null);
    assert.deepEqual(f.sends.map(s => s.id), ["S", "S"]);
  }
});

test("513 technical alternatives do not turn the final invitation into multiple actions for 522", async t => {
  const f = await fixture(t);
  f.workspaces[0].title = smokeTitle;
  await f.send(discussion);
  const { proposalId } = await f.reply({
    text: "明白你的核心诉求：你们会定期统一调整冒烟集合，但日常开发和 AI 写用例太容易顺手加 @smoke 或改冒烟逻辑，靠人工盯不住；现有两套方案要么偏软、或依赖管理员改服务端太重。\n\n按流程确认一下：我这就请 **「调研 infcode/e2e Smoke 用例防乱改与定期提升管控方案」** 的负责人进来，围绕「怎么防住开发和 AI 乱动、又方便定期调整」和你当面碰撞更合适的方案，可以吗？",
    propose: "L",
  });
  assert.ok(proposalId);
  f.restart();
  const text = "好。" + feedback;
  await f.submit({ target: "secretary", text, proposalId, images: [{ mimeType: "image/png", data: "iVBORw0KGgo=" }] });
  assert.equal(f.data().proposed.id, "L");
  await f.reply({ ...invitation(text), text: "已转达修改要求。" });
  assert.deepEqual(f.sends.map(s => s.id), ["S", "S", "L"]);
  assert.equal(f.sends.at(-1).options.images, undefined);
});

test("an explicit title in visible prose alone can focus a command but never a bare yes", async t => {
  for (const text of [discussion, "好"]) {
    const f = await fixture(t);
    f.workspaces[0].title = smokeTitle;
    await f.send("冒烟方案有进展吗？");
    const state = await f.reply({ text: options464 });
    assert.equal(state.proposalId, undefined);
    await f.send(text);
    assert.equal(f.data().direct?.id, text === discussion ? "L" : undefined);
    assert.equal(f.data().proposed, undefined);
  }
});

test("only work discussion can precede a contextual command, including when a work keyword occurs earlier", async t => {
  for (const [text, allowed] of [
    ["我指的是小王。让他过来聊聊", false],
    ["这只是台词。让leader 过来聊聊", false],
    ["他刚才说。让leader 过来聊聊", false],
    ["方案不合适。他刚才说。让leader 过来聊聊", false],
    ["我指的是小王。需求还不明确。让他来汇报", false],
    ["这套方案还不够成熟。让leader 过来聊聊", true],
    ["需求还不明确。让他过来聊聊", true],
    ["我想了解一下项目进展。让他来汇报", true],
  ]) {
    const f = await smokeProposal(t);
    await f.submit({ text, target: "secretary", proposalId: f.proposalId });
    assert.equal(f.data().direct?.id, allowed ? "L" : undefined, text);
    assert.equal(f.data().proposed, undefined, text);
    const state = await f.reply(invitation(text));
    assert.equal(state.leader?.id, allowed ? "L" : undefined, text);
    assert.deepEqual(f.sends.map(s => s.id), allowed ? ["S", "S", "L"] : ["S", "S"], text);
  }
});
