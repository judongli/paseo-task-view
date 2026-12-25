import assert from "node:assert/strict";
import { test } from "node:test";
import { APP_SANDBOX, appHeight, buildAppDocument } from "../client/inline-app-block.tsx";
import { splitMarkdownAndUiBlocks } from "../client/genui-parser.ts";

const light = {
  foreground: "#111", foregroundMuted: "#555", border: "#ddd", accent: "#174", surface1: "#fff",
};
const dark = {
  foreground: "#eee", foregroundMuted: "#aaa", border: "#222", accent: "#5a8", surface1: "#111",
};

// One sandboxed frame renders the document directly; no nested srcdoc frame (blocked by frame-src).
function unwrap(doc) {
  assert.doesNotMatch(doc, /srcdoc=/i);
  return doc;
}

test("recognizes mixed app and UI fences without losing the original Markdown", () => {
  const message = [
    "Before", "  ```  ApP  ", "<div>one</div>", "```", "~~~UI", 'Text("two")', "~~~",
    "```GenUI", 'Text("three")', "```", "~~~~app", "<svg/>", "~~~~", "After",
  ].join("\r\n");
  const parts = splitMarkdownAndUiBlocks(message);
  assert.deepEqual(parts.map((part) => part.kind), ["markdown", "app", "ui", "ui", "app", "markdown"]);
  assert.equal(parts[1].source, "<div>one</div>\r\n");
  assert.equal(parts.map((part) => part.raw ?? part.text).join(""), message);
});

test("empty, unfinished, unrelated and example app fences stay literal", () => {
  for (const text of [
    "```app\n\t \n```", "```APP\n```", "```app\n<script>draft()</script>",
    "```application\n<div/>\n```", "````md\n```app\n<div/>\n```\n````",
  ]) {
    assert.deepEqual(splitMarkdownAndUiBlocks(text), [{ kind: "markdown", text }]);
  }
});

test("full HTML and fragments run behind one script-only frame with restrictive CSP first", () => {
  assert.equal(APP_SANDBOX, "allow-scripts");
  const fragment = '<div id="detail"></div><script>detail.textContent = "Ready"</script>';
  for (const source of [fragment, '<!doctype html><html lang="en"><head><title>Demo</title></head><body>' + fragment + "</body></html>"]) {
    const outer = buildAppDocument(source, light, "card");
    const inner = unwrap(outer);
    assert.ok(inner.includes(source));
    assert.doesNotMatch(outer, /allow-same-origin|unsafe-eval/);
    for (const doc of [inner]) {
      const policy = doc.match(/^<!doctype html>\s*<meta http-equiv="Content-Security-Policy" content="([^"]+)"/i);
      assert.ok(policy);
      const rules = policy[1].split(";").map((rule) => rule.trim());
      for (const rule of [
        "default-src 'none'", "style-src 'unsafe-inline'", "script-src 'unsafe-inline'",
        "img-src data:", "font-src data:", "frame-src 'none'", "base-uri 'none'", "form-action 'none'",
      ]) assert.ok(rules.includes(rule), rule);
    }
  }
});

test("app HTML stays behind the policy and no longer needs a nested srcdoc frame", () => {
  const source = '"></iframe><script>untrusted("&quot;")</script>';
  const doc = buildAppDocument(source, dark, "card");
  assert.doesNotMatch(doc, /srcdoc=/i);
  assert.match(doc, /^<!doctype html>\s*<meta http-equiv="Content-Security-Policy"/i);
  assert.ok(doc.indexOf("Content-Security-Policy") < doc.indexOf("untrusted"));
  assert.ok(doc.includes(source));
});

test("app documents inherit the current palette, transparent background and resize observers", () => {
  for (const colors of [light, dark]) {
    const doc = unwrap(buildAppDocument("<div/>", colors, "card"));
    for (const [name, value] of Object.entries({
      foreground: colors.foreground, "muted-foreground": colors.foregroundMuted,
      border: colors.border, primary: colors.accent, card: colors.surface1,
    })) assert.ok(doc.includes("--" + name + ":" + value));
    assert.match(doc, /background:\s*transparent/);
    assert.match(doc, /box-sizing:\s*border-box/);
    assert.match(doc, /new ResizeObserver/);
    assert.match(doc, /new MutationObserver/);
    assert.match(doc, /paseo-inline-app-height/);
  }
});

test("only matching positive finite height messages resize a card, within bounds", () => {
  const message = { type: "paseo-inline-app-height", id: "card", height: 134.2 };
  assert.equal(appHeight(message, "card"), 135);
  assert.equal(appHeight({ ...message, height: 1 }, "card"), 64);
  assert.equal(appHeight({ ...message, height: 10000 }, "card"), 960);
  assert.equal(appHeight(message, "other"), null);
  assert.equal(appHeight({ ...message, type: "other" }, "card"), null);
  assert.equal(appHeight(null, "card"), null);
  for (const height of [0, -1, NaN, Infinity, "136", undefined, null, true]) {
    assert.equal(appHeight({ ...message, height }, "card"), null);
  }
});

test("script-first fragments have a body before the first user script runs", () => {
  const source = '<script>document.body.textContent = "Ready"</script>';
  assert.ok(unwrap(buildAppDocument(source, light, "card")).includes("<body>" + source));
});

test("an unfinished ui/app fence is relabelled as plain text, finished ones are untouched", async () => {
  const { neutralizeUnfinishedBlocks: fix } = await import("../client/genui-parser.ts");
  assert.equal(fix("hi\n```ui\nText(\"x\")"), "hi\n```text\nText(\"x\")");
  assert.equal(fix("```app\n<div/>"), "```text\n<div/>");
  assert.equal(fix("~~~genui\nx"), "~~~text\nx");
  const done = "```ui\nText(\"x\")\n```\nafter";
  assert.equal(fix(done), done);
  assert.equal(fix("```js\nopen"), "```js\nopen");
});
