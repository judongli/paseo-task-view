import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Office } from "../server/office.ts";
import { officeStateSchema } from "../shared/office.ts";
import { SECRETARY_ROLE_LABEL, SECRETARY_ROLE_VALUE } from "../shared/secretary-contracts.ts";

const PNG_HEADER = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function makePng(fill = 0x11) {
  const buf = Buffer.alloc(48, fill);
  PNG_HEADER.copy(buf, 0);
  return { mimeType: "image/png", data: buf.toString("base64") };
}

const PNG = makePng(0x11);
const PNG_2 = makePng(0x22);

async function fixture(t, opts = {}) {
  const {
    initialAgents = [],
    createDelayMs = 0,
  } = opts;
  const savedModeId = "savedModeId" in opts ? opts.savedModeId : "bypassPermissions";
  const dir = await mkdtemp(join(tmpdir(), "office-sec-ensure-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "room.json");

  let modeId = savedModeId;
  const createRoom = () => new Office(file, {
    getSavedSecretaryModeId: async () => modeId,
  });
  let room = createRoom();

  const agents = initialAgents.map(a => ({ ...a, labels: a.labels ? { ...a.labels } : undefined }));
  const workspaces = [
    { id: "w", title: "文档目录导航" },
    { id: "b", title: "打包" },
  ];
  const sends = [];
  const creates = [];
  const pendingEvents = [];
  let unsub = room.subscribePending(target => pendingEvents.push(target));

  let createdSeq = 0;
  const page = { entries: [], agent: { status: "idle" } };
  const controls = {
    failDirectoryList: false,
    failSecretaryList: false,
    failCreate: false,
    failCreateOnce: false,
    failSend: false,
    createDelayMs,
  };

  const host = {
    config: {
      get: async () => ({ config: { defaultProvider: "codex" } }),
    },
    workspaces: {
      list: async () => ({ entries: workspaces }),
    },
    agents: {
      list: async (opts) => {
        const isSecretaryQuery = opts?.filter?.labels?.[SECRETARY_ROLE_LABEL] === SECRETARY_ROLE_VALUE;
        if (isSecretaryQuery && controls.failSecretaryList) {
          throw new Error("private secretary list failure");
        }
        if (!isSecretaryQuery && controls.failDirectoryList) {
          throw new Error("private directory list failure");
        }
        const filtered = isSecretaryQuery
          ? agents.filter(a => a.labels?.[SECRETARY_ROLE_LABEL] === SECRETARY_ROLE_VALUE)
          : agents;
        return { entries: filtered.map(agent => ({ agent })) };
      },
      create: async (input) => {
        if (controls.createDelayMs > 0) {
          await new Promise(resolve => setTimeout(resolve, controls.createDelayMs));
        }
        if (controls.failCreateOnce) {
          controls.failCreateOnce = false;
          throw new Error("private create failure once");
        }
        if (controls.failCreate) {
          throw new Error("private create failure");
        }
        const id = `sec-created-${++createdSeq}`;
        creates.push({ id, input });
        agents.push({
          id,
          status: "idle",
          background: input.background,
          updatedAt: new Date(Date.now() + createdSeq * 1000).toISOString(),
          labels: { ...input.labels },
        });
        return { id };
      },
      ref: (id) => ({
        send: async (text, options) => {
          sends.push({ id, text, options });
          if (controls.failSend) throw new Error("private transport failure");
          page.agentId = id;
          page.entries = [{
            turnId: options.messageId + "-turn",
            item: { type: "user_message", text, clientMessageId: options.messageId },
          }];
        },
        timeline: {
          refetch: async () => page,
        },
      }),
    },
  };

  const get = () => room.get(host);
  const submit = (input) => room.send(host, input);
  const send = (text, target = "secretary", extra = {}) => room.send(host, { text, target, ...extra });
  const data = () => JSON.parse(sends.at(-1).text.split("\n").at(-1));
  const answer = (payload) => {
    const round = sends.at(-1).options.messageId;
    page.entries.push({
      turnId: round + "-turn",
      item: {
        type: "assistant_message",
        text: "\n\n---\n\n" + JSON.stringify({ round, ...payload }),
      },
    });
  };
  const reply = (payload) => {
    answer(payload);
    return get();
  };
  const fileExists = async () => stat(file).then(() => true, () => false);
  const setModeId = (next) => { modeId = next; };
  const restart = () => {
    unsub();
    room = createRoom();
    unsub = room.subscribePending(target => pendingEvents.push(target));
  };

  return {
    file,
    fileExists,
    room: () => room,
    restart,
    host,
    agents,
    workspaces,
    sends,
    creates,
    pendingEvents,
    controls,
    page,
    get,
    submit,
    send,
    data,
    answer,
    reply,
    setModeId,
  };
}

test("all secretaries closed: greeting creates a new secretary, passes saved mode, streams, and reuses it next turn", async (t) => {
  const f = await fixture(t, {
    initialAgents: [
      { id: "sec-closed-1", status: "closed", background: true, labels: { [SECRETARY_ROLE_LABEL]: SECRETARY_ROLE_VALUE } },
      { id: "sec-closed-2", status: "closed", background: true, labels: { [SECRETARY_ROLE_LABEL]: SECRETARY_ROLE_VALUE } },
      { id: "L", workspaceId: "w", status: "idle" },
    ],
    savedModeId: "auto",
  });

  const sent = await f.send("你好");
  officeStateSchema.parse(sent);
  assert.equal(sent.busy, true);
  assert.equal(sent.error, undefined);
  assert.equal(f.creates.length, 1);
  assert.equal(f.creates[0].id, "sec-created-1");
  assert.equal(f.creates[0].input.labels[SECRETARY_ROLE_LABEL], SECRETARY_ROLE_VALUE);
  assert.equal(f.sends.length, 1);
  assert.equal(f.sends[0].id, "sec-created-1");
  assert.equal(f.sends[0].options.sessionMode, "auto");
  assert.equal(f.sends[0].options.activeTurnBehavior, "queue");

  const target = await f.room().getPendingTarget();
  assert.equal(target?.agentId, "sec-created-1");
  assert.equal(target?.role, "secretary");
  assert.equal(target?.name, "秘书");
  assert.equal(target?.round, sent.pendingRound);
  assert.equal(f.pendingEvents.at(-1)?.agentId, "sec-created-1");

  const done = await f.reply({ text: "你好，有什么需要协助的？" });
  assert.equal(done.busy, false);
  assert.equal(done.entries.at(-1).role, "secretary");
  assert.equal(done.entries.at(-1).text, "你好，有什么需要协助的？");

  // Second turn reuses the newly created secretary without creating another.
  await f.send("帮我看下进展");
  assert.equal(f.creates.length, 1);
  assert.equal(f.sends.length, 2);
  assert.equal(f.sends[1].id, "sec-created-1");
  assert.equal(f.sends[1].options.sessionMode, "auto");
});

test("first-time office greeting (no secretary ever existed) creates secretary and completes round", async (t) => {
  const f = await fixture(t, {
    initialAgents: [{ id: "L", workspaceId: "w", status: "idle" }],
    savedModeId: "bypassPermissions",
  });

  const sent = await f.send("早上好");
  assert.equal(sent.busy, true);
  assert.equal(sent.error, undefined);
  assert.equal(f.creates.length, 1);
  assert.equal(f.sends.length, 1);
  assert.equal(f.sends[0].id, "sec-created-1");
  assert.equal(f.sends[0].options.sessionMode, "bypassPermissions");

  const done = await f.reply({ text: "早安！" });
  assert.equal(done.busy, false);
  assert.equal(done.entries.map(e => e.text).join("|"), "早上好|早安！");
});

test("existing active secretary is reused without creation and omits sessionMode when unset", async (t) => {
  const f = await fixture(t, {
    initialAgents: [
      { id: "sec-closed", status: "closed", background: true, updatedAt: "2026-12-29T09:00:00.000Z", labels: { [SECRETARY_ROLE_LABEL]: SECRETARY_ROLE_VALUE } },
      { id: "sec-live", status: "idle", background: true, updatedAt: "2026-12-29T08:00:00.000Z", labels: { [SECRETARY_ROLE_LABEL]: SECRETARY_ROLE_VALUE } },
      { id: "L", workspaceId: "w", status: "idle" },
    ],
    savedModeId: undefined,
  });
  f.setModeId(undefined);

  const sent = await f.send("在吗");
  assert.equal(sent.busy, true);
  assert.equal(f.creates.length, 0);
  assert.equal(f.sends.length, 1);
  assert.equal(f.sends[0].id, "sec-live");
  assert.equal("sessionMode" in f.sends[0].options, false);
});

test("query failure and create failure return retryable errors without swallowing errors, writing disk, or duplicate sends", async (t) => {
  const f = await fixture(t, {
    initialAgents: [
      { id: "sec-closed", status: "closed", background: true, labels: { [SECRETARY_ROLE_LABEL]: SECRETARY_ROLE_VALUE } },
      { id: "L", workspaceId: "w", status: "idle" },
    ],
    savedModeId: "auto",
  });

  // 1) Secretary list query fails inside ensureSecretaryAgent: MUST NOT swallow and create.
  f.controls.failSecretaryList = true;
  const queryFail = await f.send("你好");
  assert.equal(queryFail.busy, false);
  assert.ok(queryFail.error);
  assert.doesNotMatch(queryFail.error, /private/);
  assert.equal(queryFail.entries.length, 0);
  assert.equal(f.creates.length, 0);
  assert.equal(f.sends.length, 0);
  assert.equal(await f.fileExists(), false);
  assert.equal(f.pendingEvents.length, 0);
  f.controls.failSecretaryList = false;

  // 2) Directory list query fails: MUST NOT call create or write room.
  f.controls.failDirectoryList = true;
  const dirFail = await f.send("你好");
  assert.equal(dirFail.busy, false);
  assert.ok(dirFail.error);
  assert.doesNotMatch(dirFail.error, /private/);
  assert.equal(f.creates.length, 0);
  assert.equal(f.sends.length, 0);
  assert.equal(await f.fileExists(), false);
  f.controls.failDirectoryList = false;

  // 3) Create fails: MUST return retryable error without writing room or sending.
  f.controls.failCreate = true;
  const createFail = await f.send("你好");
  assert.equal(createFail.busy, false);
  assert.ok(createFail.error);
  assert.doesNotMatch(createFail.error, /private/);
  assert.equal(createFail.entries.length, 0);
  assert.equal(f.creates.length, 0);
  assert.equal(f.sends.length, 0);
  assert.equal(await f.fileExists(), false);
  assert.equal(f.pendingEvents.length, 0);
  f.controls.failCreate = false;

  // 4) Retry succeeds cleanly with exactly one create, one user entry, and one send.
  const ok = await f.send("你好");
  assert.equal(ok.busy, true);
  assert.equal(ok.error, undefined);
  assert.equal(ok.entries.length, 1);
  assert.equal(ok.entries[0].text, "你好");
  assert.equal(f.creates.length, 1);
  assert.equal(f.sends.length, 1);
  assert.equal(f.sends[0].id, "sec-created-1");
});

test("concurrent secretary sends create once on success, and retry cleanly after a transient create failure", async (t) => {
  // Case A: Concurrent sends when create succeeds (with async delay).
  const f1 = await fixture(t, {
    initialAgents: [
      { id: "sec-closed", status: "closed", background: true, labels: { [SECRETARY_ROLE_LABEL]: SECRETARY_ROLE_VALUE } },
    ],
    createDelayMs: 25,
  });
  const [r1, r2] = await Promise.all([f1.send("第一条"), f1.send("第二条")]);
  assert.equal(r1.busy, true);
  assert.equal(r1.error, undefined);
  assert.equal(r2.busy, true);
  assert.match(r2.error, /上一轮尚未结束/);
  assert.equal(f1.creates.length, 1);
  assert.equal(f1.sends.length, 1);
  assert.deepEqual(r1.entries.map(e => e.text), ["第一条"]);

  // Case B: First concurrent send hits a transient create failure; queued second send retries and succeeds once.
  const f2 = await fixture(t, {
    initialAgents: [
      { id: "sec-closed", status: "closed", background: true, labels: { [SECRETARY_ROLE_LABEL]: SECRETARY_ROLE_VALUE } },
    ],
    createDelayMs: 15,
  });
  f2.controls.failCreateOnce = true;
  const [first, second] = await Promise.all([f2.send("首次失败"), f2.send("紧接着重试")]);
  assert.equal(first.busy, false);
  assert.ok(first.error);
  assert.equal(first.entries.length, 0);
  assert.equal(second.busy, true);
  assert.equal(second.error, undefined);
  assert.equal(f2.creates.length, 1);
  assert.equal(f2.sends.length, 1);
  assert.deepEqual(second.entries.map(e => e.text), ["紧接着重试"]);
});

test("images (pure-image and text+image) are forwarded with saved mode when creating/reusing secretary without persisting base64", async (t) => {
  const f = await fixture(t, {
    initialAgents: [
      { id: "sec-closed", status: "closed", background: true, labels: { [SECRETARY_ROLE_LABEL]: SECRETARY_ROLE_VALUE } },
    ],
    savedModeId: "plan",
  });

  const pureImg = await f.submit({ text: "", target: "secretary", images: [PNG] });
  assert.equal(pureImg.busy, true);
  assert.equal(pureImg.entries[0].imageCount, 1);
  assert.equal(f.creates.length, 1);
  assert.equal(f.sends[0].id, "sec-created-1");
  assert.equal(f.sends[0].options.sessionMode, "plan");
  assert.deepEqual(f.sends[0].options.images, [PNG]);
  assert.doesNotMatch(await readFile(f.file, "utf8"), new RegExp(PNG.data.slice(0, 16)));

  await f.reply({ text: "收到图片" });

  const textImg = await f.submit({ text: "看下这张", target: "secretary", images: [PNG_2] });
  assert.equal(textImg.busy, true);
  assert.equal(f.creates.length, 1);
  assert.equal(f.sends[1].id, "sec-created-1");
  assert.equal(f.sends[1].options.sessionMode, "plan");
  assert.deepEqual(f.sends[1].options.images, [PNG_2]);
});

test("@secretary aside with present leader recreates closed secretary, keeps leader seat, and leader sends stay untouched", async (t) => {
  const f = await fixture(t, {
    initialAgents: [
      { id: "sec-live", status: "idle", background: true, labels: { [SECRETARY_ROLE_LABEL]: SECRETARY_ROLE_VALUE } },
      { id: "L", workspaceId: "w", status: "idle" },
    ],
    savedModeId: "auto",
  });

  // Invite leader L into the office.
  const direct = "请文档目录导航负责人来讲方案";
  await f.send(direct);
  await f.reply({
    text: "我来邀请。",
    invite: { id: "L", consent: direct, invitation: "请开讲", background: "评审" },
  });
  await f.reply({ text: "开始讲解", action: { kind: "show", markdown: "# 方案", steps: [{ text: "第一步" }], more: true } });

  // Now close the secretary while leader L is present!
  f.agents[0].status = "closed";

  // 1) Direct message to leader L does NOT create a secretary or pass secretary sessionMode.
  await f.send("这里怎么实现？", "L");
  assert.equal(f.creates.length, 0);
  assert.equal(f.sends.at(-1).id, "L");
  assert.equal("sessionMode" in f.sends.at(-1).options, false);
  await f.reply({ text: "按步骤一实现" });

  // 2) User explicitly sends @secretary (target: "secretary") with image while leader L is present.
  const aside = await f.submit({ text: "@秘书 帮我记一下这个风险", target: "secretary", images: [PNG] });
  assert.equal(aside.busy, true);
  assert.equal(aside.leader?.id, "L");
  assert.equal(f.creates.length, 1);
  assert.equal(f.sends.at(-1).id, "sec-created-1");
  assert.equal(f.sends.at(-1).options.sessionMode, "auto");
  assert.deepEqual(f.sends.at(-1).options.images, [PNG]);
  assert.deepEqual(f.data().session, { workspaceId: "w", agentId: "L" });
  assert.deepEqual(f.data().candidates, []);
  assert.match(f.sends.at(-1).text, /主谈.*不得邀请/);
  assert.equal((await f.room().getPendingTarget())?.agentId, "sec-created-1");
  await f.reply({ text: "已记录" });

  // 3) Close secretary again and remove leader L from roster: @secretary fails original validation BEFORE creating secretary.
  f.agents.find(a => a.id === "sec-created-1").status = "closed";
  const lIndex = f.agents.findIndex(a => a.id === "L");
  f.agents.splice(lIndex, 1);
  const stale = await f.send("@秘书 再记一条");
  assert.equal(stale.busy, false);
  assert.equal(stale.leader, null);
  assert.match(stale.error, /在场人选已变更/);
  assert.equal(f.creates.length, 1);
});

test("read, prepare, invalid target, pending guard, leave handoff, and invite verification stay read-only", async (t) => {
  const f = await fixture(t, {
    initialAgents: [
      { id: "sec-closed", status: "closed", background: true, labels: { [SECRETARY_ROLE_LABEL]: SECRETARY_ROLE_VALUE } },
      { id: "L", workspaceId: "w", status: "idle" },
    ],
  });

  // 1) Idle office.get() never creates a secretary.
  const idle = await f.get();
  assert.equal(idle.busy, false);
  assert.equal(f.creates.length, 0);

  // 2) Invalid target never creates a secretary.
  const badTarget = await f.send("你好", "L");
  assert.ok(badTarget.error);
  assert.equal(f.creates.length, 0);

  // 3) Invalid prepare targeting secretary never creates a secretary.
  const badPrepare = await f.submit({ text: "继续备讲", target: "secretary", prepare: "missing" });
  assert.equal(badPrepare.busy, false);
  assert.equal(f.creates.length, 0);

  // 4) Bring in a live secretary, send direct invite, then close secretary BEFORE get() verifies invite:
  //    invite verification MUST remain read-only and NOT create a secretary.
  f.agents[0].status = "idle";
  const direct = "请文档目录导航负责人来讲方案";
  await f.send(direct);
  assert.equal(f.creates.length, 0);

  // While pending, another send to secretary MUST hit pending guard without creating.
  f.agents[0].status = "closed";
  const busySend = await f.send("插一句");
  assert.match(busySend.error, /上一轮尚未结束/);
  assert.equal(f.creates.length, 0);

  const inviteDenied = await f.reply({
    text: "我来邀请。",
    invite: { id: "L", consent: direct, invitation: "请开讲", background: "评审" },
  });
  assert.equal(inviteDenied.leader, null);
  assert.match(inviteDenied.error, /任务负责人或秘书已变更/);
  assert.equal(f.creates.length, 0);

  // 5) Invite succeeds with live secretary, leader shows document with more=true, then secretary closes:
  //    prepare stays read-only, and leader leave -> system resume handoff stays read-only (does NOT create).
  f.agents[0].status = "idle";
  await f.send(direct);
  await f.reply({
    text: "我来邀请。",
    invite: { id: "L", consent: direct, invitation: "请开讲", background: "评审" },
  });
  const shown = await f.reply({
    text: "第一段",
    action: { kind: "show", markdown: "# 目录", steps: [{ text: "步骤一" }], more: true },
  });
  const source = shown.entries.at(-1).id;
  f.agents[0].status = "closed";

  // Leader prepare never creates a secretary.
  const prep = await f.submit({ text: "继续备讲", target: "L", prepare: source });
  assert.equal(prep.preparing, source);
  assert.equal(f.creates.length, 0);

  // Leader leaves while secretary is closed: resume handoff MUST stay read-only.
  await f.send("结束吧", "L");
  const left = await f.reply({ text: "告辞", leave: true });
  assert.equal(left.leader, null);
  assert.equal(left.busy, false);
  assert.match(left.error, /秘书暂不可用/);
  assert.equal(f.creates.length, 0);
});
