import assert from "node:assert/strict";
import { test } from "node:test";
import { readLeaderTurn, summarizeToolCall } from "../server/timeline-utils.ts";

const entry = (item) => ({ item });

test("summarizes tool calls into a name plus one short argument", () => {
  const read = summarizeToolCall({ type: "tool_call", name: "Read", status: "completed", detail: { type: "read", filePath: "/a/b.ts" } });
  assert.deepEqual(read, { name: "Read", summary: "/a/b.ts", status: "completed" });
  const shell = summarizeToolCall({ type: "tool_call", name: "Bash", status: "running", detail: { type: "shell", command: `echo ${"x".repeat(200)}\nsecond` } });
  assert.equal(shell.status, "running");
  assert.ok(shell.summary.length <= 80 && !shell.summary.includes("\n"));
  assert.equal(summarizeToolCall({ type: "assistant_message" }), null);
});

test("reads the newest turn in order and merges adjacent prose", () => {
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
  assert.deepEqual(turn, [
    { type: "text", text: "Looking\n\ncloser" },
    { type: "tool", name: "Grep", summary: "foo", status: "completed" },
    { type: "text", text: "Done" },
  ]);
});

test("keeps long prose whole for the UI", () => {
  const long = "字".repeat(20_000);
  const [block] = readLeaderTurn([entry({ type: "assistant_message", text: long })]);
  assert.equal(block.text, long);
});
