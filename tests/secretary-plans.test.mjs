import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { secretaryPlansRpc } from "../shared/secretary-plans.ts";
import { SecretaryFollowups } from "../server/secretary-followup.ts";
import { secretaryFollowupService } from "../server/secretary-followup-paseo.ts";

test("secretary plans accepts only empty input", () => {
  assert.deepEqual(secretaryPlansRpc.input.parse({}), {});
  assert.equal(secretaryPlansRpc.input.safeParse({ action: "cancel" }).success, false);
});

test("reading overdue plans never arms a timer, contacts Paseo or changes storage", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "plans-rpc-"));
  const previous = process.env.PASEO_HOME;
  const arm = SecretaryFollowups.prototype.arm;
  const effects = [];
  const reads = [];
  const now = "2027-01-01T01:00:00.000Z";
  const unexpected = () => { effects.push("paseo"); throw new Error("unexpected connection"); };
  process.env.PASEO_HOME = home;
  SecretaryFollowups.prototype.arm = () => effects.push("timer");
  try {
    const service = secretaryFollowupService(unexpected, {
      async getBook(id) {
        reads.push(id);
        if (id !== "ws") throw new Error("private path");
        return { things: [{ id: "one", title: "交付", notes: "private" }] };
      },
    }, () => Date.parse(now), unexpected);
    assert.deepEqual(await service.listPlans(), { now, plans: [] });
    assert.deepEqual(await readdir(home), []);
    const dir = path.join(home, "plugin-data", "paseo-task-view");
    await mkdir(dir, { recursive: true });
    const file = path.join(dir, "secretary-followups.json");
    const plain = { key: "plain", at: "2027-01-01T00:30:00Z", reason: "回顾" };
    const linked = { key: "a", at: "2027-01-01T08:15:00+08:00", reason: "跟进",
      target: { workspaceId: "ws", thingId: "one" } };
    const missing = { ...linked, key: "b", target: { workspaceId: "ws", thingId: "gone" } };
    const broken = { ...plain, key: "c", target: { workspaceId: "bad", thingId: "one" } };
    const seed = async plans => writeFile(file, JSON.stringify({
      plans: plans.map(item => ({ ...item, id: "private-" + item.key, targetTitle: "stale" })),
      cooldown: 1, retry: 2, failures: 3,
      attempt: { messageId: "private", ids: ["private-a"], recipient: "private" },
    }));
    await seed([plain]);
    assert.deepEqual(await service.listPlans(), { now, plans: [plain] });
    assert.deepEqual(reads, []);
    await seed([plain, linked, missing, broken]);
    const before = await readFile(file, "utf8");
    const version = await stat(file);
    const result = await service.listPlans();
    assert.deepEqual(result, { now, plans: [{ ...linked, targetTitle: "交付" }, missing, plain, broken] });
    assert.deepEqual(secretaryPlansRpc.output.parse(result), result);
    assert.deepEqual(reads, ["ws", "bad"]);
    assert.equal(await readFile(file, "utf8"), before);
    assert.equal((await stat(file)).ctimeMs, version.ctimeMs);
    await writeFile(file, "private invalid state");
    await assert.rejects(service.listPlans(), { message: "无法读取秘书跟进计划" });
    assert.deepEqual(effects, []);
    await service.close();
  } finally {
    SecretaryFollowups.prototype.arm = arm;
    if (previous === undefined) delete process.env.PASEO_HOME;
    else process.env.PASEO_HOME = previous;
    await rm(home, { recursive: true, force: true });
  }
});
