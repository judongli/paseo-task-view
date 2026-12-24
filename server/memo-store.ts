import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, rename, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  DEFAULT_TODO_CONTENT,
  MAX_MEMO_IMAGE_BYTES,
  TODO_DOC_ID,
  memoDocIdSchema,
  memoImageBase64Schema,
  memoImageMimeTypeSchema,
  memoImageRelativePathSchema,
  type AgendaItem,
  type MemoDoc,
  type MemoDocSummary,
  type SaveMemoDocResult,
} from "../shared/secretary-contracts";
import type { AgendaStore } from "./agenda-store";

const heading = /^#\s+(.+)$/;
const checklist = /^(\s*-\s*\[)([ xX])(\]\s+)(.+)$/;
const fencePattern = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const imageExtensions = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
} as const;
type ImageMimeType = keyof typeof imageExtensions;

function matchesImageMime(bytes: Buffer, mimeType: ImageMimeType): boolean {
  switch (mimeType) {
    case "image/png":
      return bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    case "image/jpeg":
      return bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
    case "image/webp":
      return bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP";
    case "image/gif":
      return ["GIF87a", "GIF89a"].includes(bytes.toString("ascii", 0, 6));
  }
}

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException)?.code === "ENOENT";
}

function normalizeTask(text: string): string {
  return text.normalize("NFC").trim().replace(/\s+/g, " ").toLowerCase();
}

function plainText(line: string): string {
  return line.trim()
    .replace(/^(?:>\s*)+/, "")
    .replace(/^(?:#{1,6}\s+|[-+*]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)/, "")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<[^>]+>/g, "")
    .replace(/([*_~`]+)(.*?)\1/g, "$2")
    .trim();
}

function splitMemoProse(content: string): { parts: string[]; proseIndexes: number[] } {
  const parts = content.split(/(\r\n|\r|\n)/);
  const proseIndexes: number[] = [];
  let openFence = "";
  for (let index = 0; index < parts.length; index += 2) {
    const fence = fencePattern.exec(parts[index]);
    if (openFence) {
      if (fence && fence[1].startsWith(openFence) && !fence[2].trim()) openFence = "";
    } else if (fence && (fence[1][0] !== "`" || !fence[2].includes("`"))) {
      openFence = fence[1];
    } else {
      proseIndexes.push(index);
    }
  }
  return { parts, proseIndexes };
}

function summarize(id: string, content: string, updatedAt: string): MemoDocSummary {
  const { parts, proseIndexes } = splitMemoProse(content);
  const titleIndex = proseIndexes.find((index) => heading.test(parts[index]));
  const title = (titleIndex === undefined ? null : parts[titleIndex].match(heading)?.[1]?.trim()) || id;
  let checklistDone = 0;
  let checklistTotal = 0;
  for (const index of proseIndexes) {
    const match = parts[index].match(checklist);
    if (!match) continue;
    checklistTotal++;
    if (match[2] !== " ") checklistDone++;
  }
  const preview = proseIndexes.filter((index) => index !== titleIndex)
    .map((index) => plainText(parts[index])).filter(Boolean).slice(0, 2).join("\n");
  return { id, title, preview, checklistDone, checklistTotal, updatedAt };
}

export class MemoDocStore {
  private readonly listeners = new Set<(docs: MemoDocSummary[]) => void>();
  private readonly todoListeners = new Set<(doc: MemoDoc) => void>();
  private writeLock: Promise<unknown> = Promise.resolve();

  constructor(private readonly directory = path.join(os.homedir(), ".paseo", "plugin-data", "paseo-task-view", "memos")) {}

  private filePath(id: string): string {
    return path.join(this.directory, `${memoDocIdSchema.parse(id)}.md`);
  }

  private enqueue<Result>(fn: () => Promise<Result>): Promise<Result> {
    const next = this.writeLock.then(fn, fn);
    this.writeLock = next.catch(() => undefined);
    return next;
  }

  subscribe(listener: (docs: MemoDocSummary[]) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  subscribeTodo(listener: (doc: MemoDoc) => void): () => void {
    this.todoListeners.add(listener);
    return () => { this.todoListeners.delete(listener); };
  }

  private async emit(): Promise<void> {
    if (this.listeners.size === 0) return;
    const docs = await this.listDocs();
    for (const listener of this.listeners) {
      try {
        listener(docs);
      } catch {
      }
    }
  }

  private emitTodo(doc: MemoDoc): void {
    if (this.todoListeners.size === 0) return;
    for (const listener of this.todoListeners) {
      try {
        listener(doc);
      } catch {
      }
    }
  }

  private initialTodoDoc(): MemoDoc {
    const content = DEFAULT_TODO_CONTENT;
    const revision = createHash("sha256").update(content).digest("hex");
    return {
      ...summarize(TODO_DOC_ID, content, new Date(0).toISOString()),
      content,
      revision,
    };
  }

  async listDocs(): Promise<MemoDocSummary[]> {
    const entries = await readdir(this.directory, { withFileTypes: true }).catch((error) => {
      if (isMissing(error)) return [];
      throw error;
    });
    const docs = await Promise.all(entries.flatMap((entry) => {
      const id = entry.name.slice(0, -3);
      return entry.isFile() &&
        entry.name.endsWith(".md") &&
        id !== TODO_DOC_ID &&
        memoDocIdSchema.safeParse(id).success
        ? [this.getDoc(id)]
        : [];
    }));
    return docs.flatMap((doc) => {
      if (!doc) return [];
      const { content: _content, revision: _revision, ...summary } = doc;
      return [summary];
    })
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt) || left.id.localeCompare(right.id));
  }

  async getTodoDoc(): Promise<MemoDoc> {
    return (await this.getDoc(TODO_DOC_ID)) ?? this.initialTodoDoc();
  }

  async replaceTodoDoc(input: { content: string; baseRevision: string }): Promise<SaveMemoDocResult> {
    return this.enqueue(async () => {
      const current = await this.getTodoDoc();
      if (input.content === current.content) return { status: "saved", doc: current };
      if (current.revision !== input.baseRevision) return { status: "conflict", doc: current };
      return { status: "saved", doc: await this.writeDoc(TODO_DOC_ID, input.content) };
    });
  }

  async appendTodoDoc(appendText: string): Promise<MemoDoc> {
    return this.enqueue(async () => {
      const current = await this.getTodoDoc();
      const previous = current.content;
      const separator = !previous || /(?:\r?\n){2}$/.test(previous) ? "" : previous.endsWith("\n") ? "\n" : "\n\n";
      const content = `${previous}${separator}${appendText}`;
      return this.writeDoc(TODO_DOC_ID, content);
    });
  }

  async toggleTodoCheckbox(lineIndex: number | null, taskText: string, checked: boolean): Promise<MemoDoc | null> {
    return this.toggleChecklistItem(TODO_DOC_ID, lineIndex, taskText, checked);
  }

  async getDoc(id: string): Promise<MemoDoc | null> {
    const filePath = this.filePath(id);
    const file = await open(filePath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch((error) => {
      if (isMissing(error)) return null;
      throw error;
    });
    if (!file) return null;
    try {
      const info = await file.stat();
      if (!info.isFile()) return null;
      const content = await file.readFile("utf-8");
      const revision = createHash("sha256").update(content).digest("hex");
      return { ...summarize(id, content, info.mtime.toISOString()), content, revision };
    } finally {
      await file.close();
    }
  }

  private async writeDoc(id: string, content: string): Promise<MemoDoc> {
    const filePath = this.filePath(id);
    const tempPath = path.join(this.directory, `.${randomUUID()}.tmp`);
    await mkdir(this.directory, { recursive: true });
    try {
      await writeFile(tempPath, content, { encoding: "utf-8", flag: "wx", mode: 0o600 });
      await rename(tempPath, filePath);
    } finally {
      await unlink(tempPath).catch((error) => { if (!isMissing(error)) throw error; });
    }
    const doc = await this.getDoc(id);
    if (!doc) throw new Error(`无法读取已保存的文档：${id}`);
    if (id === TODO_DOC_ID) {
      this.emitTodo(doc);
    } else {
      await this.emit();
    }
    return doc;
  }

  private withTitle(content: string, title?: string): string {
    const cleanTitle = title?.replace(/\s+/g, " ").trim();
    if (!cleanTitle) return content;
    const { parts, proseIndexes } = splitMemoProse(content);
    const existingHeading = proseIndexes.find((index) => /^#[ \t]+[^\r\n]+/.test(parts[index]));
    if (existingHeading === undefined) return `# ${cleanTitle}${content ? `\n\n${content}` : "\n"}`;
    parts[existingHeading] = `# ${cleanTitle}`;
    return parts.join("");
  }

  async saveDoc(input: { title?: string; content: string }): Promise<MemoDoc> {
    const id = `memo_${Date.now().toString(36)}_${randomUUID().slice(0, 8)}`;
    return this.enqueue(() => this.writeDoc(id, this.withTitle(input.content, input.title)));
  }

  async replaceDoc(input: { id: string; baseRevision: string; title?: string; content: string }): Promise<SaveMemoDocResult> {
    return this.enqueue(async () => {
      const doc = await this.getDoc(input.id);
      const content = this.withTitle(input.content, input.title);
      // Check inside the write queue so appends and checklist writebacks cannot
      // be overwritten by a stale full-document replacement.
      if (!doc) return { status: "conflict", doc: null };
      if (content === doc.content) return { status: "saved", doc };
      if (doc.revision !== input.baseRevision) return { status: "conflict", doc };
      return { status: "saved", doc: await this.writeDoc(input.id, content) };
    });
  }

  async saveImage(input: { docId: string; data: string; mimeType: string; alt?: string }): Promise<{ relativePath: string; markdown: string }> {
    const docId = memoDocIdSchema.parse(input.docId);
    const mimeType = memoImageMimeTypeSchema.parse(input.mimeType);
    const encoded = memoImageBase64Schema.parse(input.data);
    const bytes = Buffer.from(encoded, "base64");
    if (bytes.length > MAX_MEMO_IMAGE_BYTES || bytes.toString("base64") !== encoded || !matchesImageMime(bytes, mimeType)) {
      throw new Error("图片数据无效或与声明的格式不符");
    }

    const filename = `${docId}_${Date.now()}_${randomUUID().replace(/-/g, "")}.${imageExtensions[mimeType]}`;
    const directory = path.join(this.directory, "assets");
    await mkdir(directory, { recursive: true, mode: 0o700 });
    if (!(await lstat(directory)).isDirectory()) throw new Error("备忘图片目录不可用");
    await writeFile(path.join(directory, filename), bytes, { flag: "wx", mode: 0o600 });

    const relativePath = `assets/${filename}`;
    const alt = (input.alt ?? "").replace(/\r\n|\r|\n/g, " ").replace(/[\\[\]]/g, "\\$&");
    return { relativePath, markdown: `![${alt}](${relativePath})` };
  }

  async readImage(relativePath: string): Promise<{ dataUrl: string; mimeType: ImageMimeType } | null> {
    if (!memoImageRelativePathSchema.safeParse(relativePath).success) return null;
    const extension = path.extname(relativePath).slice(1);
    const mimeType = (Object.keys(imageExtensions) as ImageMimeType[]).find(
      (type) => imageExtensions[type] === extension || (type === "image/jpeg" && extension === "jpeg"),
    );
    if (!mimeType) return null;

    try {
      // Only direct children are accepted. Refuse a symlink for both the assets directory and the file.
      if (!(await lstat(path.join(this.directory, "assets"))).isDirectory()) return null;
      const file = await open(path.join(this.directory, relativePath), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const info = await file.stat();
        if (!info.isFile() || info.size > MAX_MEMO_IMAGE_BYTES) return null;
        const bytes = await file.readFile();
        if (bytes.length > MAX_MEMO_IMAGE_BYTES || !matchesImageMime(bytes, mimeType)) return null;
        return { dataUrl: `data:${mimeType};base64,${bytes.toString("base64")}`, mimeType };
      } finally {
        await file.close();
      }
    } catch (error) {
      if (isMissing(error) || (error as NodeJS.ErrnoException)?.code === "ELOOP") return null;
      throw error;
    }
  }

  async appendDoc(input: { id: string; title?: string; appendText: string }): Promise<MemoDoc | null> {
    const { id, title, appendText } = input;
    return this.enqueue(async () => {
      const doc = await this.getDoc(id);
      if (!doc) return null;
      const previous = doc.content;
      const separator = !previous || /(?:\r?\n){2}$/.test(previous) ? "" : previous.endsWith("\n") ? "\n" : "\n\n";
      const content = `${previous}${separator}${appendText}`;
      return this.writeDoc(id, this.withTitle(content, title));
    });
  }

  async deleteDoc(id: string): Promise<boolean> {
    if (id === TODO_DOC_ID) return false;
    return this.enqueue(async () => {
      try {
        await unlink(this.filePath(id));
      } catch (error) {
        if (isMissing(error)) return false;
        throw error;
      }
      await this.emit();
      return true;
    });
  }

  async toggleChecklistItem(docId: string, lineIndex: number | null, taskText: string, checked: boolean): Promise<MemoDoc | null> {
    return this.enqueue(async () => {
      const doc = await this.getDoc(docId);
      if (!doc) return null;
      const target = normalizeTask(taskText);
      if (!target) return null;
      const { parts, proseIndexes } = splitMemoProse(doc.content);
      const matchesTask = (line: string) => {
        const match = line.match(checklist);
        return match !== null && normalizeTask(match[4]) === target;
      };
      const indexed = lineIndex !== null && Number.isInteger(lineIndex) && lineIndex >= 0 ? lineIndex * 2 : -1;
      let index = indexed;
      if (!proseIndexes.includes(indexed) || !matchesTask(parts[indexed])) {
        const matches = proseIndexes.filter((candidate) => matchesTask(parts[candidate]));
        if (matches.length > 1) {
          throw new Error(`备忘文档中存在同名清单任务，请先区分：${taskText}`);
        }
        index = matches[0] ?? -1;
      }
      if (index < 0) return null;
      const updated = parts[index].replace(checklist, (_, prefix, state, suffix, text) =>
        (state !== " ") === checked ? parts[index] : `${prefix}${checked ? "x" : " "}${suffix}${text}`,
      );
      if (updated === parts[index]) return doc;
      parts[index] = updated;
      return this.writeDoc(docId, parts.join(""));
    });
  }

  async migrateLegacyMemos(agendaStore: AgendaStore): Promise<number> {
    const { items } = await agendaStore.getAgenda();
    let migrated = 0;
    for (const item of items) {
      if (item.bucket !== "memo" || item.status === "done") continue;
      const legacyId = `memo_legacy_${createHash("sha256").update(item.id).digest("hex")}`;
      const ids = memoDocIdSchema.safeParse(item.id).success ? new Set([item.id, legacyId]) : new Set([legacyId]);
      const title = item.title.replace(/\s+/g, " ").trim();
      const content = `# ${title}\n\n${item.notes}`;
      const created = await this.enqueue(async () => {
        let availableId: string | undefined;
        for (const id of ids) {
          const existing = await this.getDoc(id);
          if (existing?.content === content) return false;
          if (!existing) availableId ??= id;
        }
        if (!availableId) return null;
        await this.writeDoc(availableId, content);
        return true;
      });
      if (created === null) continue;
      await agendaStore.deleteItem(item.id);
      if (created) migrated++;
    }
    return migrated;
  }
}

export async function promoteMemoTask(agendaStore: AgendaStore, memoStore: MemoDocStore, input: {
  docId: string;
  taskText: string;
  dueLabel?: string;
}) {
  const target = normalizeTask(input.taskText);
  const agenda = await agendaStore.getAgenda();
  const existing = agenda.items.find((item) =>
    item.bucket === "today" && item.status !== "done" && item.memoRef?.docId === input.docId &&
    normalizeTask(item.memoRef.taskText) === target,
  );
  if (existing) return { agenda, item: existing };
  const doc = await memoStore.getDoc(input.docId);
  if (!doc) throw new Error(`找不到备忘文档：${input.docId}`);
  const { parts, proseIndexes } = splitMemoProse(doc.content);
  const matches = proseIndexes
    .map((index) => parts[index].match(checklist))
    .filter((match) => match && normalizeTask(match[4]) === target);
  if (matches.length > 1) throw new Error(`备忘文档中存在同名清单任务，请先区分：${input.taskText}`);
  const match = matches[0];
  if (match?.[2] !== " " || !match[4].trim()) throw new Error(`找不到未完成的备忘清单任务：${input.taskText}`);
  const task = match[4].trim();
  return agendaStore.upsertItem({
    title: task,
    bucket: "today",
    dueLabel: input.dueLabel,
    memoRef: { docId: doc.id, docTitle: doc.title, taskText: task },
  }, { reuseOpenMemoTask: true });
}

export function syncMemoChecklist(memoStore: MemoDocStore) {
  return (memoRef: NonNullable<AgendaItem["memoRef"]>, checked: boolean) =>
    memoStore.toggleChecklistItem(memoRef.docId, null, memoRef.taskText, checked);
}

export function upsertAgendaItem(agendaStore: AgendaStore, memoStore: MemoDocStore, input: Parameters<AgendaStore["upsertItem"]>[0]) {
  return agendaStore.upsertItem(input, { syncChecklist: syncMemoChecklist(memoStore) });
}
