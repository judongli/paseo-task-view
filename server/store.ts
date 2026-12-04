import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

interface StoreFile {
  version: 2;
  /** Map from workspaceId -> manually pinned/attached directory paths */
  pinnedByWorkspace: Record<string, string[]>;
}

function getPaseoHome(): string {
  return process.env.PASEO_HOME || path.join(os.homedir(), ".paseo");
}

function getStoreDir(): string {
  return path.join(getPaseoHome(), "plugin-data", "paseo-task-view");
}

function getStorePath(): string {
  return path.join(getStoreDir(), "pinned-targets.json");
}

export class PinnedTargetStore {
  private cache: StoreFile | null = null;
  private writeQueue: Promise<void> = Promise.resolve();

  private async load(): Promise<StoreFile> {
    if (this.cache) return this.cache;
    try {
      const raw = await readFile(getStorePath(), "utf8");
      const parsed = JSON.parse(raw) as Partial<StoreFile>;
      if (parsed && typeof parsed === "object" && parsed.pinnedByWorkspace) {
        this.cache = { version: 2, pinnedByWorkspace: parsed.pinnedByWorkspace };
        return this.cache;
      }
    } catch {
      // Fresh store
    }
    this.cache = { version: 2, pinnedByWorkspace: {} };
    return this.cache;
  }

  private async persist(data: StoreFile): Promise<void> {
    const dir = getStoreDir();
    const file = getStorePath();
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    this.writeQueue = this.writeQueue.then(async () => {
      await mkdir(dir, { recursive: true });
      await writeFile(tmp, JSON.stringify(data, null, 2), "utf8");
      await rename(tmp, file);
    });
    await this.writeQueue;
  }

  async getPinned(workspaceId: string): Promise<string[]> {
    const data = await this.load();
    return [...(data.pinnedByWorkspace[workspaceId] ?? [])];
  }

  async addPinned(workspaceId: string, directory: string): Promise<string[]> {
    const data = await this.load();
    const resolved = path.resolve(directory);
    const prev = data.pinnedByWorkspace[workspaceId] ?? [];
    const next = prev.includes(resolved) ? prev : [...prev, resolved];
    data.pinnedByWorkspace[workspaceId] = next;
    await this.persist(data);
    return next;
  }

  async removePinned(workspaceId: string, directory: string): Promise<string[]> {
    const data = await this.load();
    const resolved = path.resolve(directory);
    const prev = data.pinnedByWorkspace[workspaceId] ?? [];
    const next = prev.filter((d) => path.resolve(d) !== resolved);
    data.pinnedByWorkspace[workspaceId] = next;
    await this.persist(data);
    return next;
  }
}
