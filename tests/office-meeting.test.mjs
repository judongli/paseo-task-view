import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Office } from "../server/office.ts";
import { officeMessage, officeMaterials, followBoard } from "../client/office-logic.ts";
import { officeGetRpc, officeSendRpc } from "../shared/office.ts";
import { SECRETARY_ROLE_LABEL, SECRETARY_ROLE_VALUE } from "../shared/secretary-contracts.ts";

test("office meeting through the server: invite, show, reference, secretary aside, point, exit", async () => {
  const dir = await mkdtemp(join(tmpdir(), "office-meeting-"));
  try {
    const room = new Office(join(dir, "room.json"));
    const agents = [
      { id: "sec", labels: { [SECRETARY_ROLE_LABEL]: SECRETARY_ROLE_VALUE } },
      { id: "a", workspaceId: "ws" },
    ];
    const turns = [];
    let reply;
    const paseo = {
      workspaces: { list: async () => ({ entries: [{ id: "ws", title: "登录改版" }] }) },
      agents: {
        list: async () => ({ entries: agents.map(agent => ({ agent })) }),
        ref: id => ({
          send: async (text, { messageId }) => turns.push({ id, text, messageId }),
          timeline: { refetch: async () => {
            const { id: sentTo, messageId, text } = turns.at(-1);
            assert.equal(id, sentTo);
            return { agentId: id, agent: { status: "idle" }, entries: [
              { turnId: messageId, item: { type: "user_message", text, messageId } },
              { turnId: messageId, item: { type: "assistant_message", text: JSON.stringify({ round: messageId, ...reply }) } },
            ] };
          } },
        }),
      },
    };
    let state = officeGetRpc.output.parse(await room.get(paseo));
    const send = async (text, reference) => {
      const { input } = officeMessage({ text, reference }, state.leader);
      state = officeSendRpc.output.parse(await room.send(paseo, input));
      assert.equal(state.busy, true, state.error);
    };
    const poll = async next => {
      reply = next;
      state = officeGetRpc.output.parse(await room.get(paseo));
      assert.equal(state.error, undefined);
      return officeMaterials(state.entries);
    };
    const consent = "请登录改版的负责人来";
    await send(consent);
    await poll({ text: "请进", invite: { id: "a", consent, invitation: "请介绍", background: "登录改版" } });
    const markdown = "# 登录\n![结构图](office:toc)";
    const shown = await poll({ text: "这是方案", action: { kind: "show", markdown } });
    const first = followBoard(undefined, state.leader.id, shown);
    assert.equal(shown.history.get(first.open).markdown, markdown);
    await send("@秘书 帮我记录", "图中左侧");
    assert.match(turns.at(-1).text, /图中左侧/);
    await poll({ text: "已记录" });
    await send("继续");
    const pointed = await poll({ text: "看这里", action: { kind: "point", anchor: "结构图", x: 0, y: 1 } });
    const second = followBoard(first, state.leader.id, pointed);
    assert.equal(pointed.history.get(second.open).markdown, markdown);
    await send("请离场");
    const left = await poll({ text: "再见", leave: true });
    assert.equal(state.leader, null);
    assert.equal(followBoard(second, undefined, left).open, undefined);
    await poll({ text: "已接回" });
    assert.equal(state.busy, false);
    assert.deepEqual(turns.map(t => t.id), ["sec", "a", "sec", "a", "a", "sec"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
