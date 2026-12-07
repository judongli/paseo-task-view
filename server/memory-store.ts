import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { link, lstat, mkdir, open, readdir, rename, unlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  MAX_MEMORY_FILE_BYTES,
  secretaryMemoryDreamScheduleSchema,
  type SecretaryMemoryDreamSchedule,
  type SecretaryMemoryFile,
  type SecretaryMemoryFileSummary,
} from "../shared/secretary-contracts";

export { MAX_MEMORY_FILE_BYTES };
export const MEMORY_INDEX_NAME = "MEMORY.md";
export const STANDING_MEMORY_PROMPT_CHARS = 3500;
export const DEFAULT_MEMORY_INDEX = [
  "# ✦ 秘书记忆（个人画像与长期习惯）",
  "",
  "> 本文件会自动注入秘书上下文；你随时可以直接编辑，删掉即忘。",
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
].join("\n");

const DREAM_CHECKPOINT_NAME = ".dream-checkpoint";
const DREAM_SCHEDULE_NAME = ".dream-schedule.json";
const MAX_DREAM_CHECKPOINT_BYTES = 4096;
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

function dreamScheduleDate(date: Date): string {
  return [
    String(date.getFullYear()).padStart(4, "0"),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
  ].join("-");
}

export function isDreamScheduleDue(schedule: SecretaryMemoryDreamSchedule, now: Date): boolean {
  const minutes = now.getHours() * 60 + now.getMinutes();
  return schedule.enabled && minutes >= schedule.hour * 60 + schedule.minute &&
    schedule.lastAutoRunDate !== dreamScheduleDate(now);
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
      const tooLarge = () => new Error("MEMORY_FILE_TOO_LARGE: 文件不能超过 " + maxBytes + " 字节。");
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
      if (Buffer.byteLength(content) > MAX_MEMORY_FILE_BYTES) {
        throw new Error("MEMORY_FILE_TOO_LARGE: 文件不能超过 " + MAX_MEMORY_FILE_BYTES + " 字节。");
      }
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

  async getStandingIndexForPrompt(maxChars = STANDING_MEMORY_PROMPT_CHARS): Promise<string> {
    const index = await this.ensureIndex();
    return truncate(index.content, Math.max(0, Math.trunc(maxChars)));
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
      await this.writeDreamSchedule({ ...current, lastAutoRunDate: dreamScheduleDate(now) });
      return true;
    });
  }
}
