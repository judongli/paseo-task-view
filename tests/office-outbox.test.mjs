import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createSubmission, OfficeOutbox, officeQueue, OfficeSnapshots, recoveredOfficeDraft,
} from "../client/office-outbox.ts";
import { canSendOfficeMessage, officeMessage } from "../client/office-logic.ts";

const leader = { id: "a", name: "甲" };
const image = { data: "original", mimeType: "image/png" };
const noop = () => {};
const question = (text, proposal) => {
  const draft = { text, images: [image], recipient: "a", reference: "原文" };
  return createSubmission(draft, officeMessage(draft, leader).input, proposal);
};
function pending() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

test("busy turns allow text and image messages but guard local reads, invalid input and recipient switches", () => {
  const input = { hasState: true, busy: true, text: "", images: [image] };
  assert.equal(canSendOfficeMessage(input), true);
  assert.equal(canSendOfficeMessage({ ...input, text: "next", images: [] }), true);
  for (const guard of [{ imageBusy: true }, { invalid: true }, { changed: true }, { hasState: false }, { images: [] }]) {
    assert.equal(canSendOfficeMessage({ ...input, ...guard }), false);
  }
});

test("submit snapshots proposal before serial admission, keeps server first and preserves original retry payload", async () => {
  const box = new OfficeOutbox();
  const first = pending();
  const a = question("first"), b = question("@秘书 好", "seen"), c = question("@秘书 好");
  const calls = [];
  const send = async input => {
    calls.push(input);
    if (calls.length === 1) return first.promise;
    if (calls.length === 2) throw new Error("lost ACK");
    return {};
  };
  const jobs = [a,b,c].map(item => box.deliver(item, send, noop, noop));
  await Promise.resolve();
  assert.deepEqual(calls.map(x => x.clientId), [a.clientId]);
  const server = { queue: [{ clientId: "older" }, { clientId: a.clientId }] };
  assert.deepEqual(officeQueue(server, box.get()).map(x => x.clientId), ["older", a.clientId, b.clientId, c.clientId]);
  first.resolve({ proposalId: "unseen" });
  await Promise.all(jobs);
  assert.deepEqual(calls.map(x => x.clientId), [a.clientId,b.clientId,c.clientId]);
  assert.equal(calls[1].proposalId, "seen");
  assert.equal(calls[2].proposalId, undefined);
  assert.equal(calls[1].target, "secretary");
  assert.equal(box.get()[0].error, "lost ACK");
  assert.deepEqual(box.get()[0].draft, b.draft);
  const retry = box.get()[0];
  await Promise.all([box.deliver(retry, send, noop, noop), box.deliver(retry, send, noop, noop)]);
  assert.equal(calls.length, 4);
  assert.deepEqual(calls[3], calls[1]);
  assert.deepEqual(box.get(), []);
});

test("GET proof in queue, user history or failed unlocks lost ACK without a duplicate", async () => {
  for (const field of ["queue", "entries", "failed"]) {
    const box = new OfficeOutbox();
    const a = question("A");
    const job = box.deliver(a, () => new Promise(noop), noop, noop);
    await Promise.resolve();
    const state = { [field]: [{ clientId: a.clientId, role: "user", id: "different" }] };
    assert.equal(officeQueue(state, box.get()).length, field === "queue" ? 1 : 0);
    box.reconcile(state);
    await job;
    assert.deepEqual(box.get(), []);
  }
});

test("timeout advances FIFO and a later GET reconciles the uncertain item", async () => {
  const box = new OfficeOutbox();
  const a = question("A");
  const calls = [];
  const send = async input => { calls.push(input.text); return input.text === "A" ? new Promise(noop) : {}; };
  box.deliver(a, send, noop, noop, 10);
  await box.deliver(question("B"), send, noop, noop);
  assert.deepEqual(calls, ["A", "B"]);
  assert.match(box.get()[0].error, /超时/);
  box.reconcile({ failed: [{ clientId: a.clientId, error: "投递不确定" }] });
  assert.deepEqual(box.get(), []);
});

test("earlier GET, stop and ACK cannot regress revision, legacy order breaks ties without revision", async () => {
  const snapshots = new OfficeSnapshots();
  const slow = pending();
  const first = snapshots.request(() => slow.promise);
  const current = snapshots.choose(undefined, await snapshots.request(async () => ({ busy: true })));
  slow.resolve({ busy: false });
  assert.equal(snapshots.choose(current, await first), current);
  const latest = { revision: 10, pendingRound: "next" };
  for (const stale of [{ revision: 9 }, { busy: false }]) assert.equal(snapshots.choose(latest, stale), latest);
  assert.equal(snapshots.choose(current, latest), latest);
});

test("recover before dismiss, protect newer drafts, retry cleanup only, preserve target and original context", async () => {
  const box = new OfficeOutbox();
  const original = { ...question("好").input, clientId: "original" };
  let reads = 0, installs = 0, dismissals = 0;
  const read = async () => { reads++; return original; };
  const dismiss = async () => { if (!dismissals++) throw new Error("offline"); return { failed: [] }; };
  await assert.rejects(box.restore("original", read, () => false, dismiss), /未覆盖/);
  assert.equal(dismissals, 0);
  const install = input => {
    installs++;
    const draft = recoveredOfficeDraft(input, { id: "b" });
    assert.equal(officeMessage(draft, { id: "b" }).changed, true);
    const message = officeMessage(draft, leader, "另一个讲解").input;
    assert.equal(message.reference, "原文");
    assert.deepEqual(message.images, [image]);
    const fresh = createSubmission(draft, message, "unseen");
    assert.notEqual(fresh.clientId, original.clientId);
    assert.equal(fresh.input.proposalId, undefined);
    return true;
  };
  await assert.rejects(box.restore("original", read, install, dismiss), /offline/);
  box.reconcile(await box.restore("original", read, install, dismiss));
  assert.deepEqual([reads, installs, dismissals, box.restored.size], [2,1,2,0]);
  const secretary = recoveredOfficeDraft({ ...original, target: "secretary", proposalId: "old" }, leader);
  const item = createSubmission(secretary, officeMessage(secretary, leader).input, "new");
  assert.equal(item.input.target, "secretary");
  assert.equal(item.input.proposalId, "old");
});
