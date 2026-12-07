import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { AgendaStore } from "../server/agenda-store";
import { MemoDocStore, promoteMemoTask } from "../server/memo-store";

const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVQIHWP4DwABBQEAwvnrFwAAAABJRU5ErkJggg==";

test("memo images are stored as independent assets and returned in Markdown and data URLs", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "memo-image-store-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = new MemoDocStore(directory);
  const input = { docId: "a".repeat(200), data: png, mimeType: "image/png", alt: "图 [一]\\二" };
  const image = await store.saveImage(input);
  assert.match(image.relativePath, /^assets\/[a-z0-9_]+\.png$/);
  assert.equal(image.markdown, `![图 \\[一\\]\\\\二](${image.relativePath})`);
  assert.equal(await readFile(path.join(directory, image.relativePath), "base64"), png);
  assert.deepEqual(await store.readImage(image.relativePath), {
    dataUrl: `data:image/png;base64,${png}`,
    mimeType: "image/png",
  });
  assert.notEqual((await store.saveImage(input)).relativePath, image.relativePath);
  assert.deepEqual(await store.listDocs(), []);
});

test("memo images reject invalid MIME, payloads and paths without following asset symlinks", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "memo-image-store-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const memoDirectory = path.join(directory, "memos");
  const outsideDirectory = path.join(directory, "outside");
  const outsideFile = path.join(outsideDirectory, "example.png");
  await mkdir(memoDirectory);
  await mkdir(outsideDirectory);
  await writeFile(outsideFile, png, "base64");
  const store = new MemoDocStore(memoDirectory);
  const input = { docId: "test", data: png, mimeType: "image/png" };
  await assert.rejects(store.saveImage({ ...input, docId: "../test" }));
  await assert.rejects(store.saveImage({ ...input, mimeType: "image/svg+xml" }));
  await assert.rejects(store.saveImage({ ...input, mimeType: "image/gif" }));
  await assert.rejects(store.saveImage({ ...input, data: `${png}!!` }));
  assert.equal(await store.readImage("assets/missing.png"), null);

  const assets = path.join(memoDirectory, "assets");
  await symlink(outsideDirectory, assets, "dir");
  assert.equal(await store.readImage("assets/example.png"), null);
  await assert.rejects(store.saveImage(input));
  await rm(assets);

  await mkdir(assets);
  await symlink(outsideFile, path.join(assets, "linked.png"), "file");
  assert.equal(await store.readImage("assets/linked.png"), null);
  assert.equal(await store.readImage(outsideFile), null);
  assert.equal(await store.readImage("assets/../../outside/example.png"), null);
  assert.equal(await store.readImage("assets\\..\\outside\\example.png"), null);
});

test("fence contents are never treated as memo headings or mutable checklist tasks", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "memo-image-store-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = new MemoDocStore(path.join(directory, "memos"));
  const agenda = new AgendaStore(path.join(directory, "agenda.json"));
  const code = "  ~~~~md\r\n# 代码里的标题\r\n- [ ] 重名任务\r\n- [x] 代码专属任务\r\n~~~\r\n~~~~~\r\n";
  const content = code + "# 备忘标题\r\n正文\r\n- [ ] 重名任务\r\n```md\r\n# 未闭合\r\n- [ ] 不计入";
  const doc = await store.saveDoc({ content });
  assert.equal(doc.title, "备忘标题");
  assert.equal(doc.preview, "正文\n重名任务");
  assert.equal(doc.checklistTotal, 1);
  assert.equal(doc.checklistDone, 0);

  const rename = await store.replaceDoc({ id: doc.id, baseRevision: doc.revision, title: "新标题", content });
  assert.equal(rename.status, "saved");
  const renamed = rename.doc;
  assert.equal(renamed.content, content.replace("# 备忘标题", "# 新标题"));
  await assert.rejects(promoteMemoTask(agenda, store, { docId: doc.id, taskText: "代码专属任务" }), /找不到/);
  assert.equal((await promoteMemoTask(agenda, store, { docId: doc.id, taskText: "重名任务" })).item.title, "重名任务");
  const checked = await store.toggleChecklistItem(doc.id, 2, "重名任务", true);
  assert.equal(checked?.content, renamed.content.replace("正文\r\n- [ ] 重名任务", "正文\r\n- [x] 重名任务"));
  assert.equal(checked?.checklistDone, 1);
  assert.equal(await store.toggleChecklistItem(doc.id, null, "不计入", true), null);
});

test("stale full-document saves do not overwrite queued checklist writeback or appends", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "memo-revision-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = new MemoDocStore(directory);
  const doc = await store.saveDoc({ content: "# Release checklist\n\n- [ ] Review docs\n" });
  const input = { id: doc.id, baseRevision: doc.revision, content: doc.content + "\nDraft note" };
  const checked = store.toggleChecklistItem(doc.id, null, "Review docs", true);
  const appended = store.appendDoc({ id: doc.id, appendText: "Shared note" });
  const stale = store.replaceDoc(input);
  assert.match((await checked)!.content, /- \[x\] Review docs/);
  const latest = (await appended)!;
  assert.deepEqual(await stale, { status: "conflict", doc: latest });
  assert.equal((await store.getDoc(doc.id))?.content, "# Release checklist\n\n- [x] Review docs\n\nShared note");

  const merged = latest.content + "\n\nDraft note";
  const updated = await store.replaceDoc({ ...input, baseRevision: latest.revision, content: merged });
  assert.equal(updated.status, "saved");
  assert.equal(updated.doc?.content, merged);
  assert.deepEqual(await store.replaceDoc({ ...input, content: merged }), updated);
});

test("a stale editor cannot recreate a note deleted before its autosave", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "memo-revision-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = new MemoDocStore(directory);
  const doc = await store.saveDoc({ content: "Initial note" });
  const deleted = store.deleteDoc(doc.id);
  const saved = store.replaceDoc({ id: doc.id, baseRevision: doc.revision, content: "Unsaved draft" });
  assert.equal(await deleted, true);
  assert.deepEqual(await saved, { status: "conflict", doc: null });
  assert.equal(await store.getDoc(doc.id), null);
});
