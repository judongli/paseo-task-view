import { secretaryContext } from "./secretary-tool-context.mjs";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { MemoDocStore } from "../server/memo-store.ts";
import { createSecretaryAgentTools, SECRETARY_SYSTEM_PROMPT } from "../server/secretary-agent.ts";
import { DEFAULT_TODO_CONTENT, TODO_DOC_ID } from "../shared/secretary-contracts.ts";

test("MemoDocStore manages dedicated todo doc separately from notes list with optimistic locking", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "todo-doc-store-test-"));
  try {
    const store = new MemoDocStore(dir);
    const todoEvents = [];
    const notesEvents = [];
    const unsubTodo = store.subscribeTodo((doc) => todoEvents.push(doc.content));
    const unsubNotes = store.subscribe((docs) => notesEvents.push(docs.map((d) => d.id)));

    // 1. Initial getTodoDoc returns default content and is excluded from listDocs
    const initial = await store.getTodoDoc();
    assert.equal(initial.id, TODO_DOC_ID);
    assert.equal(initial.content, DEFAULT_TODO_CONTENT);
    assert.deepEqual(await store.listDocs(), []);

    // 2. Replace with matching baseRevision succeeds and notifies todoListeners only
    const updatedContent = "# 待办\n\n- [ ] 跟进 E2E 回归\n- [ ] 核对发布清单\n";
    const saved = await store.replaceTodoDoc({
      content: updatedContent,
      baseRevision: initial.revision,
    });
    assert.equal(saved.status, "saved");
    assert.equal(saved.doc.content, updatedContent);
    assert.equal(saved.doc.checklistTotal, 2);
    assert.equal(saved.doc.checklistDone, 0);
    assert.equal(todoEvents.length, 1);
    assert.equal(notesEvents.length, 0);

    // 3. Stale baseRevision returns conflict without overwriting
    const conflict = await store.replaceTodoDoc({
      content: "# 待办\n\n旧版本覆盖尝试",
      baseRevision: initial.revision,
    });
    assert.equal(conflict.status, "conflict");
    assert.equal(conflict.doc?.content, updatedContent);

    // 4. Checkbox toggle works on todo doc
    const toggled = await store.toggleTodoCheckbox(null, "跟进 E2E 回归", true);
    assert.ok(toggled);
    assert.equal(toggled.checklistDone, 1);
    assert.ok(toggled.content.includes("- [x] 跟进 E2E 回归"));

    // 5. Append works and never appears in notes listDocs(); regular note appears only in listDocs()
    const appended = await store.appendTodoDoc("- [ ] 明天下午对产品路线图");
    assert.ok(appended.content.includes("明天下午对产品路线图"));

    const note = await store.saveDoc({ title: "E2E 待办总览", content: "# E2E 待办总览\n\n已有内容" });
    const notesList = await store.listDocs();
    assert.deepEqual(notesList.map((d) => d.id), [note.id]);
    assert.ok(!notesList.some((d) => d.id === TODO_DOC_ID));

    // 6. Dedicated todo doc cannot be accidentally deleted via deleteDoc
    assert.equal(await store.deleteDoc(TODO_DOC_ID), false);
    assert.ok((await store.getTodoDoc()).content.includes("明天下午对产品路线图"));

    unsubTodo();
    unsubNotes();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("Secretary agent tools expose secretary_todo_read/write and remove legacy agenda/promote tools", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "todo-agent-tools-test-"));
  try {
    const memoStore = new MemoDocStore(dir);
    const tools = createSecretaryAgentTools({}, {}, memoStore);
    const names = new Set(tools.map((t) => t.name));

    assert.ok(names.has("secretary_todo_read"));
    assert.ok(names.has("secretary_todo_write"));
    assert.ok(names.has("secretary_memo_list"));
    assert.ok(names.has("secretary_memo_read"));
    assert.ok(names.has("secretary_memo_write"));

    for (const removed of [
      "secretary_agenda_list",
      "secretary_agenda_upsert",
      "secretary_agenda_delete",
      "secretary_memo_promote_to_today",
    ]) {
      assert.ok(!names.has(removed), `legacy tool ${removed} should be removed`);
    }

    assert.ok(SECRETARY_SYSTEM_PROMPT.includes("secretary_todo_read"));
    assert.ok(SECRETARY_SYSTEM_PROMPT.includes("secretary_todo_write"));
    assert.ok(!SECRETARY_SYSTEM_PROMPT.includes("secretary_agenda_"));
    assert.ok(!SECRETARY_SYSTEM_PROMPT.includes("secretary_memo_promote_to_today"));

    const todoRead = tools.find((t) => t.name === "secretary_todo_read");
    const todoWrite = tools.find((t) => t.name === "secretary_todo_write");

    const context = secretaryContext();
    const r1 = JSON.parse((await todoRead.execute({}, context)).text);
    assert.equal(r1.doc.id, TODO_DOC_ID);

    // Append mode
    const wAppend = JSON.parse(
      (await todoWrite.execute({ mode: "append", content: "- [ ] 找设计对稿" }, context)).text,
    );
    assert.equal(wAppend.ok, true);
    assert.ok(wAppend.doc.content.includes("找设计对稿"));

    // Stale replace returns conflict error
    const wConflict = await todoWrite.execute({
      mode: "replace",
      content: "# 待办\n\n覆盖",
      expectedVersion: r1.doc.revision,
    }, context);
    assert.equal(wConflict.isError, true);

    // Fresh replace with expectedVersion succeeds
    const wReplace = JSON.parse(
      (
        await todoWrite.execute({
          mode: "replace",
          content: "# 待办\n\n- [x] 找设计对稿\n",
          expectedVersion: wAppend.doc.revision,
        }, context)
      ).text,
    );
    assert.equal(wReplace.ok, true);
    assert.equal(wReplace.doc.checklistDone, 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
