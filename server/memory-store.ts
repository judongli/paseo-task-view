import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { link, lstat, mkdir, open, readdir, rename, unlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  MAX_MEMORY_FILE_BYTES,
  MAX_TASK_MEMORY_BYTES,
  secretaryMemoryDreamScheduleSchema,
  type SecretaryMemoryDreamSchedule,
  type SecretaryMemoryFile,
  type SecretaryMemoryFileSummary,
} from "../shared/secretary-contracts";

export { MAX_MEMORY_FILE_BYTES };
export const MEMORY_INDEX_NAME = "MEMORY.md";
export const TASK_MEMORY_NAME = "tasks.md";
const TASK_MEMORY_INDEX_LINK = "- [tasks.md](tasks.md) — 近期推进中的需求与已完成任务成果脉络";
const DEFAULT_TASK_MEMORY = "# 任务与需求脉络（tasks.md）\n\n## 近期完成与主线记录\n";
export const DEFAULT_MEMORY_INDEX = [
  "# ✦ 秘书记忆（个人画像与长期习惯）",
  "",
  "> 持久化秘书记忆。秘书按需读取本索引和 tasks.md 等主题文件，你可以随时手动修改或删除内容。",
  "",
  "## 沟通与汇报风格",
  "",
  "## 常用项目与别名",
  "",
  "## 决策与审美偏好",
  "",
  "## 协作与派单习惯",
  "",
  "## 绝对红线",
  "",
  "## 主题记忆索引",
  "",
  TASK_MEMORY_INDEX_LINK,
  "",
].join("\n");

const DREAM_CHECKPOINT_NAME = ".dream-checkpoint";
const DREAM_SCHEDULE_NAME = ".dream-schedule.json";
const TASK_SYNC_SNAPSHOT_NAME = ".task-sync-snapshot.json";
const MAX_DREAM_CHECKPOINT_BYTES = 4096;
const MAX_TASK_SYNC_SNAPSHOT_BYTES = 16 * 1024 * 1024;
const DEFAULT_DREAM_SCHEDULE: Readonly<SecretaryMemoryDreamSchedule> = {
  enabled: true,
  hour: 3,
  minute: 0,
  lastAutoRunDate: null,
  lastRunAt: null,
  lastStatus: null,
  lastSummary: null,
};
const writeQueues = new Map<string, Promise<unknown>>();

function localDate(date: Date): string {
  return [
    String(date.getFullYear()).padStart(4, "0"),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
  ].join("-");
}

export function isDreamScheduleDue(schedule: SecretaryMemoryDreamSchedule, now: Date): boolean {
  const minutes = now.getHours() * 60 + now.getMinutes();
  return schedule.enabled && minutes >= schedule.hour * 60 + schedule.minute &&
    schedule.lastAutoRunDate !== localDate(now);
}

function hasCode(error: unknown, code: string): boolean {
  return (error as NodeJS.ErrnoException)?.code === code;
}

export function normalizeMemoryFileName(name: string = MEMORY_INDEX_NAME): string {
  const invalidName = () => new Error("MEMORY_INVALID_NAME: 请输入安全的 .md 文件名，不得包含路径或使用隐藏文件名。");
  const trimmed = name.trim().normalize("NFC");
  if (!/\.md$/i.test(trimmed) || /[\/\\\u0000-\u001f\u007f]/.test(name) || trimmed.includes("..") || trimmed.startsWith(".")) {
    throw invalidName();
  }
  const slug = trimmed.slice(0, -3).toLowerCase().normalize("NFC")
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, "-")
    .replace(/^-+|-+$/g, "");
  if (!/[\p{L}\p{N}]/u.test(slug) || Buffer.byteLength(slug) > 252) throw invalidName();
  return slug === "memory" ? MEMORY_INDEX_NAME : slug + ".md";
}

export class MemoryConflictError extends Error {
  constructor() {
    super("MEMORY_CONFLICT: 记忆文件已被修改或删除，请重新读取后再保存。");
    this.name = "MemoryConflictError";
  }
}

function truncate(text: string, length: number): string {
  return text.slice(0, length).replace(/[\uD800-\uDBFF]$/, "");
}

function proseLines(lines: string[]): number[] {
  let fence = "";
  const indexes: number[] = [];
  lines.forEach((line, index) => {
    const match = /^ {0,3}(\x60{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (match?.[1].startsWith(fence) && !match[2].trim()) fence = "";
    } else if (match) {
      fence = match[1];
    } else {
      indexes.push(index);
    }
  });
  return indexes;
}

function headingIndex(lines: string[], indexes = proseLines(lines)): number | undefined {
  return indexes.find((index) => /^ {0,3}#[ \t]+\S/.test(lines[index]));
}

function withTitle(content: string, title?: string): string {
  const cleanTitle = title?.replace(/\s+/g, " ").trim();
  if (!cleanTitle) return content;
  const lines = content.split(/\r?\n/);
  const index = headingIndex(lines);
  if (index === undefined) return "# " + cleanTitle + "\n" + (content ? "\n" + content : "");
  lines[index] = "# " + cleanTitle;
  return lines.join(content.includes("\r\n") ? "\r\n" : "\n");
}

const TASK_END = "<!-- /task -->";
const TASK_START = /^<!-- task:([a-zA-Z0-9_-]{1,256}) -->$/;
export type TaskRetention = "keep" | "completed" | "archive";
export const isTaskArchive = (name: string) => /^tasks-archive(?:-\d+)?\.md$/.test(name);

function checkSize(content: string, limit = MAX_MEMORY_FILE_BYTES) {
  const size = Buffer.byteLength(content);
  if (size > limit) throw new Error(`MEMORY_FILE_TOO_LARGE: 当前 ${size} 字节，上限 ${limit} 字节，请压缩后重试。`);
}

// Offsets refer to the original string, including CRLF and an optional final newline.
// Legacy anchors own only their attached paragraph. Never infer IDs from titles.
function taskSections(content: string) {
  const rows = [...content.matchAll(/(?:^|(?<=\n))[^\r\n]*/g)];
  const lines = rows.map(row => row[0]);
  const prose = proseLines(lines);
  const markers = prose.filter(i => TASK_START.test(lines[i].trim()) || lines[i].trim() === TASK_END);
  const sections = [];
  for (let n = 0; n < markers.length; n++) {
    const i = markers[n];
    const id = TASK_START.exec(lines[i].trim())?.[1];
    if (!id) continue;
    const next = markers[n + 1] ?? lines.length;
    const closed = lines[next]?.trim() === TASK_END;
    let last = i;
    if (closed) last = next;
    else while (last + 1 < next && lines[last + 1].trim() && !/^ {0,3}#{1,6}\s/.test(lines[last + 1])) last++;
    const start = rows[i].index!;
    const end = rows[last].index! + lines[last].length;
    sections.push({ id, start, end, closed, raw: content.slice(start, end) });
  }
  return sections;
}

export function migrateTaskMemory(content: string): string {
  const newline = content.includes("\r\n") ? "\r\n" : "\n";
  const sections = taskSections(content);
  if (!sections.length && content && !content.startsWith("<!-- task-overview -->")) {
    return "<!-- task-overview -->" + newline + content;
  }
  for (const section of sections.reverse()) {
    if (!section.closed) content = content.slice(0, section.end) + newline + TASK_END + content.slice(section.end);
  }
  return content;
}

export function taskSectionPage(content: string, workspaceId?: string, offset = 0) {
  const body = workspaceId === undefined ? content : taskSections(content).filter(s => s.id === workspaceId)
    .map(s => s.raw.split(/\r?\n/).slice(1, s.closed ? -1 : undefined).join("\n")).join("\n\n");
  const page = truncate(body.slice(offset), 2000);
  return { workspaceId, content: page, nextOffset: offset + page.length < body.length ? offset + page.length : null };
}

// Only a complete workspace listing can classify missing roots as archived.
// Recently completed neighbors are eligible only under size pressure.
function compactTasks(content: string, retention: ReadonlyMap<string, TaskRetention>) {
  const sections = taskSections(content);
  const move = new Set(sections.filter(s => (retention.get(s.id) ?? "archive") === "archive"));
  let bytes = Buffer.byteLength(content);
  for (const s of move) bytes -= Buffer.byteLength(s.raw);
  for (const s of sections) {
    if (bytes <= MAX_TASK_MEMORY_BYTES) break;
    if (retention.get(s.id) === "completed") {
      move.add(s);
      bytes -= Buffer.byteLength(s.raw);
    }
  }
  for (const s of sections.reverse()) {
    if (move.has(s)) content = content.slice(0, s.start) + content.slice(s.end);
  }
  return { content, blocks: [...move].map(s => s.raw) };
}

type TaskOutcome = {
  workspaceId: string;
  title: string;
  project?: string | null;
  branch?: string | null;
  goalTitle?: string | null;
  summary?: string | null;
  completedAt?: string | null;
};

function compactOutcomeText(value: string | null | undefined, max: number): string {
  const text = (value ?? "").replace(/[\s\u0000-\u001f\u007f]+/g, " ").trim();
  return text.length > max ? truncate(text, max - 1) + "…" : text;
}

function markdownText(text: string): string {
  return text.replace(/[\\`*_\[\]<>]/g, "\\$&");
}

function inlineCode(text: string): string {
  const delimiter = "`".repeat(Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length)) + 1);
  const padding = delimiter.length > 1 ? " " : "";
  return delimiter + padding + text + padding + delimiter;
}

function outcomeBlock(entry: TaskOutcome): { anchor: string; lines: string[] } {
  // Paseo workspace IDs are opaque tokens, never Markdown or multi-line comments.
  if (!/^[a-zA-Z0-9_-]{1,256}$/.test(entry.workspaceId)) {
    throw new Error("MEMORY_INVALID_TASK: 无法记录无效的任务工作区 ID。");
  }
  const anchor = `<!-- task:${entry.workspaceId} -->`;
  const timestamp = entry.completedAt ? new Date(entry.completedAt) : new Date();
  const date = !Number.isFinite(timestamp.valueOf()) ? localDate(new Date())
    : entry.completedAt && /^\d{4}-\d{2}-\d{2}$/.test(entry.completedAt) ? entry.completedAt
      : localDate(timestamp);
  const title = markdownText(compactOutcomeText(entry.title, 160)) || entry.workspaceId;
  const project = markdownText(compactOutcomeText(entry.project, 100));
  const branch = compactOutcomeText(entry.branch, 140);
  const details = [project, branch ? inlineCode(branch) : ""].filter(Boolean).join(" · ");
  const lines = [`- **${date} · ${title}**${details ? `（${details}）` : ""}`];
  const goal = markdownText(compactOutcomeText(entry.goalTitle, 180));
  const summary = markdownText(compactOutcomeText(entry.summary, 600));
  if (goal) lines.push(`  - 目标：${goal}`);
  if (summary) lines.push(`  - 结论：${summary}`);
  return { anchor, lines };
}

function appendMarkdownBlock(content: string, block: string[], newline: string): string {
  const separator = !content || /\r?\n\r?\n$/.test(content) ? "" : /\r?\n$/.test(content) ? newline : newline.repeat(2);
  return content + separator + block.join(newline) + newline;
}

function updateOutcome(content: string, block: ReturnType<typeof outcomeBlock>): string {
  const newline = content.includes("\r\n") ? "\r\n" : "\n";
  const lines = content.split(/\r?\n/);
  const anchorIndex = proseLines(lines).find((index) => lines[index].trim() === block.anchor);
  if (anchorIndex === undefined) return appendMarkdownBlock(content, [block.anchor, ...block.lines, TASK_END], newline);

  const start = anchorIndex + 1;
  let end = start;
  if (/^ {0,3}- \*\*/.test(lines[end] ?? "")) {
    end++;
    // Only replace generated fields directly attached to this task. Hand-written
    // notes, adjacent headings, and other anchored tasks remain untouched.
    while (/^ {2,4}- (?:目标|结论)：/.test(lines[end] ?? "")) end++;
  }
  lines.splice(start, end - start, ...block.lines);
  return lines.join(newline);
}

export function indexTaskMemory(content: string): string {
  const newline = content.includes("\r\n") ? "\r\n" : "\n";
  const lines = content.split(/\r?\n/);
  const indexes = proseLines(lines);
  const heading = indexes.find((index) => /^ {0,3}##[ \t]+主题记忆索引(?:[ \t]+#+)?[ \t]*$/.test(lines[index]));
  if (heading === undefined) return appendMarkdownBlock(content, ["## 主题记忆索引", "", TASK_MEMORY_INDEX_LINK], newline);
  const nextHeading = indexes.find((index) => index > heading && /^ {0,3}#{1,2}[ \t]+/.test(lines[index])) ?? lines.length;
  if (indexes.some((index) => index > heading && index < nextHeading &&
    /^ {0,3}[-+*][ \t]+\[[^\]]+\]\(<?(?:\.\/)?tasks\.md>?(?:\s|\))/.test(lines[index]))) return content;

  let insertion = heading + 1;
  while (insertion < nextHeading && !lines[insertion].trim()) insertion++;
  lines.splice(insertion, 0,
    ...(insertion === heading + 1 ? [""] : []),
    TASK_MEMORY_INDEX_LINK,
    ...(!/^ {0,3}[-+*][ \t]+/.test(lines[insertion] ?? "") ? [""] : []),
  );
  return lines.join(newline);
}

function describe(name: string, bytes: Buffer, updatedAt: string): SecretaryMemoryFile {
  const content = bytes.toString("utf8");
  const lines = content.split(/\r?\n/);
  const indexes = proseLines(lines);
  const heading = headingIndex(lines, indexes);
  const title = heading === undefined
    ? name.slice(0, -3)
    : lines[heading].trim().slice(1).trim().replace(/\s+#+$/, "");
  const description = indexes
    .filter((index) => index !== heading)
    .map((index) => lines[index].trim())
    .filter((line) => !/^#{1,6}(?:\s|$)/.test(line) && !/^<!--/.test(line))
    .map((line) => line.replace(/^(?:>\s*)+/, "").replace(/^(?:[-+*]|\d+[.)])\s+/, "").trim())
    .find(Boolean) ?? "";
  return {
    name,
    title,
    description: truncate(description, 240),
    isIndex: name === MEMORY_INDEX_NAME,
    byteSize: bytes.length,
    updatedAt,
    revision: createHash("sha256").update(bytes).digest("hex"),
    content,
  };
}

type MemoryEdit = {
  name?: string;
  title?: string;
  baseRevision?: string;
  createOnly?: boolean;
} & ({ content: string } | { appendText: string });

export class MemoryStore {
  private readonly dir: string;

  constructor({ dir = path.join(os.homedir(), ".paseo", "plugin-data", "paseo-task-view", "memory") }: { dir?: string } = {}) {
    this.dir = path.resolve(dir);
  }

  private enqueue<Result>(run: () => Promise<Result>): Promise<Result> {
    const next = (writeQueues.get(this.dir) ?? Promise.resolve()).then(run);
    const tail = next.catch(() => undefined);
    writeQueues.set(this.dir, tail);
    void tail.then(() => {
      if (writeQueues.get(this.dir) === tail) writeQueues.delete(this.dir);
    });
    return next;
  }

  private async ensureDirectory(): Promise<void> {
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    if (!(await lstat(this.dir)).isDirectory()) {
      throw new Error("MEMORY_INVALID_DIRECTORY: 记忆目录必须是真实目录，不能是符号链接。");
    }
  }

  private async readRaw(name: string, maxBytes = MAX_MEMORY_FILE_BYTES): Promise<{ bytes: Buffer; updatedAt: string } | null> {
    const file = await open(path.join(this.dir, name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      .catch((error: unknown) => {
        if (hasCode(error, "ENOENT")) return null;
        if (hasCode(error, "ELOOP")) throw new Error("MEMORY_INVALID_FILE: 记忆文件不能是符号链接。");
        throw error;
      });
    if (!file) return null;
    try {
      const stat = await file.stat();
      if (!stat.isFile()) throw new Error("MEMORY_INVALID_FILE: 记忆文件必须是普通文件。");
      const tooLarge = () => new Error(`MEMORY_FILE_TOO_LARGE: 当前 ${stat.size} 字节，上限 ${maxBytes} 字节。`);
      if (stat.size > maxBytes) throw tooLarge();
      const buffer = Buffer.alloc(stat.size + 1);
      let length = 0;
      while (length < buffer.length) {
        const { bytesRead } = await file.read(buffer, length, buffer.length - length, length);
        if (!bytesRead) break;
        length += bytesRead;
      }
      if (length > maxBytes) throw tooLarge();
      if (length !== stat.size) throw new MemoryConflictError();
      return { bytes: buffer.subarray(0, length), updatedAt: stat.mtime.toISOString() };
    } finally {
      await file.close();
    }
  }

  private async readDocument(name: string): Promise<SecretaryMemoryFile | null> {
    const raw = await this.readRaw(name);
    return raw ? describe(name, raw.bytes, raw.updatedAt) : null;
  }

  private async atomicWrite(
    name: string,
    content: string,
    { createOnly = false, beforeRename }: { createOnly?: boolean; beforeRename?: () => Promise<void> } = {},
  ): Promise<void> {
    const tempPath = path.join(this.dir, "." + randomUUID() + ".tmp");
    const file = await open(tempPath, "wx", 0o600);
    try {
      try {
        await file.writeFile(content, "utf8");
      } finally {
        await file.close();
      }
      const destination = path.join(this.dir, name);
      if (createOnly) {
        // An exclusive link publishes the complete file without replacing one created in parallel.
        await link(tempPath, destination).catch((error: unknown) => {
          if (hasCode(error, "EEXIST")) throw new MemoryConflictError();
          throw error;
        });
      } else {
        await beforeRename?.();
        await rename(tempPath, destination);
      }
    } finally {
      await unlink(tempPath).catch((error: unknown) => {
        if (!hasCode(error, "ENOENT")) throw error;
      });
    }
  }

  private async ensureIndex(): Promise<SecretaryMemoryFile> {
    await this.ensureDirectory();
    const current = await this.readDocument(MEMORY_INDEX_NAME);
    if (current) return current;
    await this.atomicWrite(MEMORY_INDEX_NAME, DEFAULT_MEMORY_INDEX, { createOnly: true }).catch((error: unknown) => {
      if (!(error instanceof MemoryConflictError)) throw error;
    });
    const initialized = await this.readDocument(MEMORY_INDEX_NAME);
    if (!initialized) throw new Error("MEMORY_INVALID_FILE: 无法初始化 MEMORY.md。");
    return initialized;
  }

  async listFiles(): Promise<SecretaryMemoryFileSummary[]> {
    const { content: _indexContent, ...index } = await this.ensureIndex();
    const files = [index];
    for (const entry of await readdir(this.dir, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      let name: string;
      try {
        name = normalizeMemoryFileName(entry.name);
      } catch {
        continue;
      }
      if (name !== entry.name.normalize("NFC") || name === MEMORY_INDEX_NAME) continue;
      const file = await this.readDocument(name);
      if (file) {
        const { content: _content, ...summary } = file;
        files.push(summary);
      }
    }
    return files.sort((a, b) => Number(b.isIndex) - Number(a.isIndex)
      || b.updatedAt.localeCompare(a.updatedAt) || a.name.localeCompare(b.name));
  }

  async readFile(name?: string): Promise<SecretaryMemoryFile | null> {
    const normalized = normalizeMemoryFileName(name);
    const index = await this.ensureIndex();
    return normalized === MEMORY_INDEX_NAME ? index : this.readDocument(normalized);
  }

  private edit(input: MemoryEdit): Promise<SecretaryMemoryFile> {
    return this.enqueue(async () => {
      const name = normalizeMemoryFileName(input.name);
      const index = await this.ensureIndex();
      const existing = name === MEMORY_INDEX_NAME ? index : await this.readDocument(name);
      if (input.createOnly && existing) throw new MemoryConflictError();
      if (input.baseRevision !== undefined && input.baseRevision !== existing?.revision) throw new MemoryConflictError();
      const append = "appendText" in input;
      let content: string;
      if (append) {
        const previous = existing?.content ?? "";
        const separator = !previous || /\r?\n\r?\n$/.test(previous) ? "" : /\r?\n$/.test(previous) ? "\n" : "\n\n";
        content = input.appendText ? previous + separator + input.appendText : previous;
      } else {
        content = input.content;
      }
      content = withTitle(content, input.title);
      checkSize(content);
      if (existing?.content === content) return existing;
      await this.atomicWrite(name, content, {
        createOnly: input.createOnly,
        beforeRename: append || input.baseRevision !== undefined ? async () => {
          const latest = await this.readDocument(name);
          if (latest?.revision !== existing?.revision) throw new MemoryConflictError();
        } : undefined,
      });
      const saved = await this.readDocument(name);
      if (!saved) throw new MemoryConflictError();
      return saved;
    });
  }

  saveFile(input: { name?: string; title?: string; content: string; baseRevision?: string; createOnly?: boolean }): Promise<SecretaryMemoryFile> {
    return this.edit(input);
  }

  appendFile(input: { name?: string; title?: string; appendText: string; baseRevision?: string }): Promise<SecretaryMemoryFile> {
    return this.edit(input);
  }

  private async publishTaskFile(name: string, prior: SecretaryMemoryFile | null, content: string) {
    if (prior?.content === content) return prior;
    checkSize(content);
    await this.atomicWrite(name, content, {
      createOnly: !prior,
      beforeRename: async () => {
        if ((await this.readDocument(name))?.revision !== prior?.revision) throw new MemoryConflictError();
      },
    });
    const saved = await this.readDocument(name);
    if (!saved || saved.content !== content) throw new MemoryConflictError();
    return saved;
  }

  // Publish history before removing anything. Replaying after an interrupted move
  // recognizes the exact block already copied, including in rotated archives.
  private async archiveSections(blocks: string[]) {
    if (!blocks.length) return;
    for (let part = 1; ; part++) {
      const name = part === 1 ? "tasks-archive.md" : `tasks-archive-${part}.md`;
      const prior = await this.readDocument(name);
      let content = prior?.content ?? "# 任务历史归档\n";
      let count = 0;
      for (const block of blocks) {
        if (!content.includes(block)) {
          const next = appendMarkdownBlock(content, [block], "\n");
          if (Buffer.byteLength(next) > MAX_MEMORY_FILE_BYTES) {
            if (!prior && !count) checkSize(next);
            break;
          }
          content = next;
        }
        count++;
      }
      await this.publishTaskFile(name, prior, content);
      blocks = blocks.slice(count);
      if (!blocks.length) return;
    }
  }

  prepareTaskMemory(tasks?: ReadonlyMap<string, TaskRetention>) {
    return this.enqueue(async () => {
      await this.ensureDirectory();
      const prior = await this.readDocument(TASK_MEMORY_NAME);
      if (!prior) return null;
      let content = migrateTaskMemory(prior.content);
      if (tasks) {
        const compacted = compactTasks(content, tasks);
        await this.archiveSections(compacted.blocks);
        content = compacted.content;
      }
      return this.publishTaskFile(TASK_MEMORY_NAME, prior, content);
    });
  }

  writeTaskSection(
    workspaceId: string, body: string | null, baseRevision?: string, retention?: ReadonlyMap<string, TaskRetention>,
  ) {
    return this.enqueue(async () => {
      if (!/^[a-zA-Z0-9_-]{1,256}$/.test(workspaceId) ||
          (body !== null && (!body.trim() || /<!--\s*\/?task(?:\s|:)|^ {0,3}(`{3,}|~{3,})/im.test(body)))) {
        throw new Error("MEMORY_INVALID_TASK: 请提供有效工作区和非空正文，勿包含任务锚点或代码围栏。");
      }
      await this.ensureDirectory();
      const prior = await this.readDocument(TASK_MEMORY_NAME);
      if (prior?.revision !== baseRevision) throw new MemoryConflictError();
      let content = prior ? migrateTaskMemory(prior.content) : DEFAULT_TASK_MEMORY;
      const newline = content.includes("\r\n") ? "\r\n" : "\n";
      const matches = taskSections(content).filter(s => s.id === workspaceId);
      const block = [`<!-- task:${workspaceId} -->`, body?.trim() ?? "", TASK_END].join(newline);
      if (body === null) await this.archiveSections(matches.map(s => s.raw));
      else if (!matches.length) content = appendMarkdownBlock(content, [block], newline);
      for (const s of [...matches].reverse()) {
        const replacement = body !== null && s === matches[0] ? block : "";
        content = content.slice(0, s.start) + replacement + content.slice(s.end);
      }
      if (retention && Buffer.byteLength(content) > MAX_TASK_MEMORY_BYTES) {
        const compacted = compactTasks(content, retention);
        checkSize(compacted.content, MAX_TASK_MEMORY_BYTES);
        await this.archiveSections(compacted.blocks);
        content = compacted.content;
      }
      checkSize(content, MAX_TASK_MEMORY_BYTES);
      return this.publishTaskFile(TASK_MEMORY_NAME, prior, content);
    });
  }

  recordTaskOutcome(entry: TaskOutcome): Promise<SecretaryMemoryFile> {
    return this.enqueue(async () => {
      const block = outcomeBlock(entry);
      // Merge rather than replace if a direct file edit races this background write.
      for (let attempt = 0; ; attempt++) {
        try {
          const index = await this.ensureIndex();
          const tasks = await this.readDocument(TASK_MEMORY_NAME);
          const nextTasks = migrateTaskMemory(updateOutcome(tasks?.content || DEFAULT_TASK_MEMORY, block));
          const nextIndex = indexTaskMemory(index.content);
          checkSize(nextTasks, MAX_TASK_MEMORY_BYTES);
          checkSize(nextIndex);
          for (const [name, previous, content] of [
            [TASK_MEMORY_NAME, tasks, nextTasks],
            [MEMORY_INDEX_NAME, index, nextIndex],
          ] as const) {
            if (previous?.content === content) continue;
            await this.atomicWrite(name, content, {
              createOnly: !previous,
              beforeRename: async () => {
                if ((await this.readDocument(name))?.revision !== previous?.revision) throw new MemoryConflictError();
              },
            });
          }
          const saved = await this.readDocument(TASK_MEMORY_NAME);
          if (!saved) throw new MemoryConflictError();
          return saved;
        } catch (error) {
          if (!(error instanceof MemoryConflictError) || attempt >= 2) throw error;
        }
      }
    });
  }

  deleteFile(name: string): Promise<{ deleted: boolean }> {
    return this.enqueue(async () => {
      const normalized = normalizeMemoryFileName(name);
      if (normalized === MEMORY_INDEX_NAME) {
        throw new Error("MEMORY_INDEX_PROTECTED: 不能删除 MEMORY.md，可以编辑或清空它。");
      }
      await this.ensureIndex();
      const target = path.join(this.dir, normalized);
      try {
        if (!(await lstat(target)).isFile()) {
          throw new Error("MEMORY_INVALID_FILE: 只能删除普通的主题记忆文件。");
        }
        await unlink(target);
        return { deleted: true };
      } catch (error) {
        if (hasCode(error, "ENOENT")) return { deleted: false };
        throw error;
      }
    });
  }

  async readDreamCheckpoint(): Promise<string | null> {
    await this.ensureDirectory();
    const checkpoint = await this.readRaw(DREAM_CHECKPOINT_NAME, MAX_DREAM_CHECKPOINT_BYTES);
    return checkpoint?.bytes.toString("utf8") ?? null;
  }

  saveDreamCheckpoint(checkpoint: string): Promise<void> {
    return this.enqueue(async () => {
      if (Buffer.byteLength(checkpoint) > MAX_DREAM_CHECKPOINT_BYTES) {
        throw new Error("MEMORY_FILE_TOO_LARGE: 整理进度超出允许大小。");
      }
      await this.ensureDirectory();
      await this.atomicWrite(DREAM_CHECKPOINT_NAME, checkpoint);
    });
  }

  async readTaskSyncSnapshot(): Promise<string | null> {
    await this.ensureDirectory();
    const snapshot = await this.readRaw(TASK_SYNC_SNAPSHOT_NAME, MAX_TASK_SYNC_SNAPSHOT_BYTES);
    return snapshot?.bytes.toString("utf8") ?? null;
  }

  saveTaskSyncSnapshot(snapshot: string, expected?: { taskRevision: string; indexRevision: string }): Promise<void> {
    return this.enqueue(async () => {
      if (Buffer.byteLength(snapshot) > MAX_TASK_SYNC_SNAPSHOT_BYTES) {
        throw new Error("MEMORY_FILE_TOO_LARGE: 任务同步快照超出允许大小。");
      }
      await this.ensureDirectory();
      await this.atomicWrite(TASK_SYNC_SNAPSHOT_NAME, snapshot, {
        beforeRename: expected && (async () => {
          const [tasks, index] = await Promise.all([
            this.readDocument(TASK_MEMORY_NAME),
            this.readDocument(MEMORY_INDEX_NAME),
          ]);
          if (tasks?.revision !== expected.taskRevision || index?.revision !== expected.indexRevision) {
            throw new MemoryConflictError();
          }
        }),
      });
    });
  }

  async getDreamSchedule(): Promise<SecretaryMemoryDreamSchedule> {
    await this.ensureDirectory();
    const raw = await this.readRaw(DREAM_SCHEDULE_NAME).catch((error: unknown) => {
      if (error instanceof MemoryConflictError || (
        error instanceof Error && /^MEMORY_(INVALID_FILE|FILE_TOO_LARGE):/.test(error.message)
      )) return null;
      throw error;
    });
    if (raw) {
      try {
        const schedule = secretaryMemoryDreamScheduleSchema.safeParse(JSON.parse(raw.bytes.toString("utf8")));
        if (schedule.success) return schedule.data;
      } catch {
        // A corrupt sidecar must not block memory access or daily scheduling.
      }
    }
    return { ...DEFAULT_DREAM_SCHEDULE };
  }

  private async writeDreamSchedule(schedule: SecretaryMemoryDreamSchedule): Promise<void> {
    const content = JSON.stringify(schedule, null, 2) + "\n";
    if (Buffer.byteLength(content) > MAX_MEMORY_FILE_BYTES) {
      throw new Error("MEMORY_FILE_TOO_LARGE: 整理计划超出允许大小。");
    }
    await this.atomicWrite(DREAM_SCHEDULE_NAME, content);
  }

  updateDreamSchedule(patch: Partial<SecretaryMemoryDreamSchedule>): Promise<SecretaryMemoryDreamSchedule> {
    return this.enqueue(async () => {
      const current = await this.getDreamSchedule();
      if (Object.keys(patch).length === 0) return current;
      const schedule = secretaryMemoryDreamScheduleSchema.parse({ ...current, ...patch });
      await this.writeDreamSchedule(schedule);
      return schedule;
    });
  }

  /** Check the cutoff and persist the local date in the same serialized write. */
  claimDreamSchedule(now: Date): Promise<boolean> {
    return this.enqueue(async () => {
      const current = await this.getDreamSchedule();
      if (!isDreamScheduleDue(current, now)) return false;
      await this.writeDreamSchedule({ ...current, lastAutoRunDate: localDate(now) });
      return true;
    });
  }
}
