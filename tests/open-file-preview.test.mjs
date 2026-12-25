import assert from "node:assert/strict";
import { test } from "node:test";
import { openFilePreview } from "../client/open-file-preview.ts";

function setup(layout) {
  const calls = { opened: [], workspaces: [] };
  const deps = {
    layoutFor: () => layout ?? null,
    openWorkspace: (id) => calls.workspaces.push(id),
  };
  return { calls, deps };
}

test("opens the host file panel for the leader's workspace, then shows that workspace", () => {
  const { calls, deps } = setup(null);
  deps.layoutFor = () => ({ open: (t) => calls.opened.push(t) });
  const handled = openFilePreview("/w/a/src/x.ts#L9", { id: "ws1", directory: "/w/a" }, deps);
  assert.equal(handled, true);
  assert.deepEqual(calls.opened, [{ panelId: "paseo/file", params: { path: "src/x.ts", lineStart: 9 } }]);
  assert.deepEqual(calls.workspaces, ["ws1"]);
});

test("ordinary links and hosts without layout support are not handled", () => {
  const { calls, deps } = setup({ open() {} });
  assert.equal(openFilePreview("https://a.b", { id: "w", directory: "/w" }, deps), false);
  const none = setup(null);
  assert.equal(openFilePreview("/w/x.ts", { id: "w", directory: "/w" }, none.deps), false);
  assert.deepEqual(calls.workspaces, []);
});

test("a rejected panel open leaves the link to the host", () => {
  const { calls, deps } = setup({ open() { throw new Error("no panel"); } });
  assert.equal(openFilePreview("/w/x.ts", { id: "w", directory: "/w" }, deps), false);
  assert.deepEqual(calls.workspaces, []);
});
