import { test } from "node:test";
import assert from "node:assert/strict";
import { currentAction, groupFor, itemKey, reportMatter } from "../client/office-acceptance-logic.ts";
import { buildOfficeInviteDraft } from "../client/office-work-panel-logic.ts";

function sample() {
  const ref = { workspaceId: "work", thingId: "task", reviewId: "r1", version: "v1" };
  return {
    ref,
    workspaceName: "核账",
    leaderName: "小林",
    leaderId: "person",
    blockers: [],
    thing: {
      title: "核对明细",
      goal: "还原流水",
      steps: [],
      acceptanceCriteria: [],
      reviewStatus: "pending",
      report: { summary: "结果一致", screenshots: [], leftovers: [] },
    },
    replacements: [{ title: "新明细", ref: { ...ref, thingId: "new" } }],
  };
}

test("manual verification must be human even when a step claims to have passed", () => {
  const item = sample();
  const manual = { kind: "manual", passed: true, verifiedBy: "agent" };
  item.thing.steps.push({ acceptanceCriteria: [manual] });
  assert.equal(groupFor(item), "需单看");
  manual.verifiedBy = "user";
  assert.equal(groupFor(item), "可验收");
  item.thing.acceptanceCriteria.push({ ...manual, passed: false });
  assert.equal(groupFor(item), "需单看");
  item.thing.acceptanceCriteria = [];
  item.blockers.push("截图缺失");
  assert.equal(groupFor(item), "需单看");
});

test("replacement candidates alone do not supersede, and stale or unrelated refs fail closed", () => {
  const item = sample();
  assert.equal(groupFor(item), "可验收");
  const action = {
    action: "supersede",
    ref: item.ref,
    replacement: item.replacements[0].ref,
    reason: "新版完整覆盖",
  };
  assert.equal(groupFor(item, action), "已被取代");
  assert.ok(currentAction(action, [item]));
  assert.ok(!currentAction({ ...action, reason: " " }, [item]));
  for (const name of ["version", "reviewId", "workspaceId", "thingId"]) {
    assert.ok(!currentAction({ ...action, ref: { ...action.ref, [name]: "other" } }, [item]));
    assert.ok(!currentAction({ ...action, replacement: { ...action.replacement, [name]: "other" } }, [item]));
  }
  assert.notEqual(itemKey({ workspaceId: "a:b", thingId: "c" }), itemKey({ workspaceId: "a", thingId: "b:c" }));
});

test("report invitations preserve identity and never replace an existing draft", () => {
  const item = sample();
  item.thing.report.summary = "明细".repeat(4000);
  const matter = reportMatter(item);
  const make = (leader, draft = { text: "" }) => buildOfficeInviteDraft(matter, draft, leader);
  const invite = make(null);
  assert.match(invite.draft.text, /核账.*讲解/);
  assert.match(invite.draft.reference, /work.*task.*r1.*v1/);
  assert.ok(invite.draft.reference.length <= 4000);
  assert.equal(make({ id: "someone-else", name: item.workspaceName }).status, "other_leader_present");
  assert.equal(make({ id: item.leaderId, name: item.workspaceName }).draft.recipient, item.leaderId);
  assert.equal(make(null, { text: "草稿" }).status, "draft_exists");
});
