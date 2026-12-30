import type { PaseoWorkspace } from "@getpaseo/client";
import { randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import type { SecretaryMemoryDreamSchedule } from "../shared/secretary-contracts";

export type KnowledgeResult = { projects: number; topics: number; changed: number; errors: string[] };

function latestSlot(schedule: SecretaryMemoryDreamSchedule, now: Date) {
  const day = new Date(now);
  if (day.getHours() * 60 + day.getMinutes() < schedule.hour * 60 + schedule.minute) {
    day.setDate(day.getDate() - 1);
  }
  return [day.getFullYear(), day.getMonth() + 1, day.getDate()]
    .map(n => String(n).padStart(2, "0")).join("-");
}

// Independent of the model's checkpoint. A crash after a daily claim or a
// committed review must leave enough information to retry without a worker.
export class KnowledgeSchedule {
  private readonly file: string;
  private tail = Promise.resolve();
  private dirty = false;

  constructor(private readonly dir: string,
    private readonly sync: (workspaces: PaseoWorkspace[]) => Promise<KnowledgeResult>) {
    this.file = path.join(dir, ".knowledge-sync");
  }

  private serialize<T>(work: () => Promise<T>) {
    const next = this.tail.then(work);
    this.tail = next.then(() => {}, () => {});
    return next;
  }

  private async save(value: string) {
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    if (!(await lstat(this.dir)).isDirectory()) throw new Error("Invalid memory directory");
    const temp = this.file + "." + randomUUID();
    await writeFile(temp, value, { flag: "wx", mode: 0o600 });
    try {
      await rename(temp, this.file);
    } finally {
      await unlink(temp).catch(() => {});
    }
  }

  mark() {
    return this.serialize(async () => {
      if (this.dirty) return;
      this.dirty = true;
      await this.save("pending");
    });
  }

  async due(schedule: SecretaryMemoryDreamSchedule, now: Date) {
    if (this.dirty) return true;
    let last = "";
    try {
      if (!(await lstat(this.dir)).isDirectory()) throw new Error("Invalid memory directory");
      const stat = await lstat(this.file);
      if (!stat.isFile() || stat.size > 32) throw new Error("Invalid knowledge checkpoint");
      last = await readFile(this.file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    if (last === "pending") return true;
    return schedule.enabled && !!(last || schedule.lastAutoRunDate) && last !== latestSlot(schedule, now);
  }

  run(schedule: SecretaryMemoryDreamSchedule, now: Date, workspaces: () => Promise<PaseoWorkspace[]>, force = false) {
    return this.serialize(async () => {
      if (!force && !await this.due(schedule, now)) return;
      this.dirty = true;
      await this.save("pending");
      const result = await this.sync(await workspaces());
      if (result.errors.length) {
        console.warn(`秘书专题聚合未完成 errors=${result.errors.length} changed=${result.changed}`);
        throw new Error("Incomplete knowledge sync");
      }
      await this.save(latestSlot(schedule, now));
      this.dirty = false;
      console.info(`秘书专题聚合完成 projects=${result.projects} topics=${result.topics} changed=${result.changed}`);
      return result;
    });
  }

  idle() { return this.tail; }
}
