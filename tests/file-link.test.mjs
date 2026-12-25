import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveFileLink } from "../client/file-link.ts";

const dir = "/Users/me/ws";

test("ordinary web links are left to the host", () => {
  for (const href of ["https://a.b/c", "mailto:x@y.z", "#top", "//cdn/x.js", "data:text/plain,hi", ""]) {
    assert.equal(resolveFileLink(href, dir), null);
  }
});

test("absolute paths inside the workspace become workspace-relative, others stay absolute", () => {
  assert.deepEqual(resolveFileLink("/Users/me/ws/src/a.ts", dir), { path: "src/a.ts" });
  assert.deepEqual(resolveFileLink("file:///Users/me/ws/src/a%20b.ts", dir), { path: "src/a b.ts" });
  assert.deepEqual(resolveFileLink("/etc/hosts", dir), { path: "/etc/hosts" });
  assert.deepEqual(resolveFileLink("/Users/me/ws-other/a.ts", dir), { path: "/Users/me/ws-other/a.ts" });
});

test("relative paths resolve against the Leader workspace and need one", () => {
  assert.deepEqual(resolveFileLink("./docs/x.md", dir), { path: "docs/x.md" });
  assert.deepEqual(resolveFileLink("../shared/y.md", dir), { path: "/Users/me/shared/y.md" });
  assert.equal(resolveFileLink("docs/x.md", null), null);
});

test("line suffixes are read from #L12 and :12", () => {
  assert.deepEqual(resolveFileLink("/Users/me/ws/a.ts#L42", dir), { path: "a.ts", lineStart: 42 });
  assert.deepEqual(resolveFileLink("a.ts:7:3", dir), { path: "a.ts", lineStart: 7 });
  assert.equal(resolveFileLink("/Users/me/ws/", dir), null);
});
