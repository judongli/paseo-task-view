import assert from "node:assert/strict";
import { test } from "node:test";
import { filterLeaderMentions } from "../client/secretary-mentions.ts";

const leader = (workspaceId, workspaceTitle, running = false) => ({
  workspaceId, workspaceTitle, agentId: `agent-${workspaceId}`, running,
});
const leaders = Object.freeze([
  leader("a", "Alpha Project", true),
  leader("b", "Beta Project"),
  leader("c", "Gamma Review"),
  leader("d", "Delta Project"),
]);

const matchIds = (query, current) => filterLeaderMentions(leaders, query, current)
  .map((entry) => entry.workspaceId);

test("an empty mention pins the current Leader without reordering the others", () => {
  assert.deepEqual(matchIds("", "c"), ["c", "a", "b", "d"]);
});

test("switching the current Leader changes the first candidate", () => {
  assert.equal(matchIds("", "b")[0], "b");
  assert.equal(matchIds("", "d")[0], "d");
});

test("a matching current Leader stays first after case-insensitive filtering", () => {
  assert.deepEqual(matchIds(" pRoJ ", "d"), ["d", "a", "b"]);
});

test("a nonmatching current Leader is not included", () => {
  assert.deepEqual(matchIds("project", "c"), ["a", "b", "d"]);
  assert.deepEqual(matchIds("nonexistent", "c"), []);
});

test("missing current Leaders leave candidate order unchanged", () => {
  assert.deepEqual(matchIds("", null), ["a", "b", "c", "d"]);
  assert.deepEqual(matchIds("", "unknown"), ["a", "b", "c", "d"]);
});
