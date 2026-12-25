import assert from "node:assert/strict";
import { test } from "node:test";
import { readLeaderTurn } from "../server/timeline-utils.ts";

const entry = (item) => ({ item });

test("reads the newest turn, drops tool calls, and merges prose into one block", () => {
  const turn = readLeaderTurn([
    entry({ type: "user_message", text: "old" }),
    entry({ type: "assistant_message", text: "stale" }),
    entry({ type: "user_message", text: "go" }),
    entry({ type: "assistant_message", text: "Looking" }),
    entry({ type: "assistant_message", text: "closer" }),
    entry({ type: "tool_call", name: "Grep", status: "completed", detail: { type: "search", query: "foo" } }),
    entry({ type: "reasoning", text: "hidden" }),
    entry({ type: "assistant_message", text: "Done" }),
  ]);
  assert.deepEqual(turn, [{ type: "text", text: "Looking\n\ncloser\n\nDone" }]);
});

test("returns nothing when the turn has only tool calls", () => {
  assert.deepEqual(readLeaderTurn([entry({ type: "tool_call", name: "Read", status: "completed" })]), []);
});

test("keeps long prose whole for the UI", () => {
  const long = "字".repeat(20_000);
  const [block] = readLeaderTurn([entry({ type: "assistant_message", text: long })]);
  assert.equal(block.text, long);
});
