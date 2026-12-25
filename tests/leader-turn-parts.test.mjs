import assert from "node:assert/strict";
import { test } from "node:test";
import { isLongText, liftLocalImages, turnParts } from "../client/leader-turn-parts.ts";

test("lifts only local image references out of the markdown", () => {
  const { text, images } = liftLocalImages("a ![shot](/tmp/x%20y/a.png) b ![w](https://h/i.png) ![d](data:image/png;base64,AA)");
  assert.deepEqual(images, [{ path: "/tmp/x y/a.png", alt: "shot" }]);
  assert.ok(text.includes("https://h/i.png") && text.includes("data:image"));
  assert.ok(!text.includes("a.png"));
});

test("builds ordered parts from the turn, falling back to the last message", () => {
  const parts = turnParts({ lastLeaderMessage: "hi ![s](/a/b.jpg)", leaderTurn: [] });
  assert.deepEqual(parts.map((p) => p.kind), ["text", "image"]);
  const turn = turnParts({ lastLeaderMessage: "x", leaderTurn: [
    { type: "text", text: "one" }, { type: "tool", name: "Read", summary: "/f", status: "completed" }, { type: "text", text: "two" },
  ] });
  assert.deepEqual(turn.map((p) => p.kind), ["text", "tool", "text"]);
});

test("long messages are collapsed by length or line count", () => {
  assert.equal(isLongText("short"), false);
  assert.equal(isLongText("x".repeat(800)), true);
  assert.equal(isLongText(Array(20).fill("l").join("\n")), true);
});
