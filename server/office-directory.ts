import type { PaseoApi, PaseoWorkspace, PaseoWorkspaceUpdate } from "@getpaseo/client";
import type { OfficeRoot } from "../shared/office-teams";
import { isActiveSecretaryWorkspace, readTaskParentWorkspaceId } from "./secretary-directory";

function project(workspaces: Map<string, PaseoWorkspace>) {
  const roots = new Map<string, OfficeRoot>();
  const children = new Map<string, string[]>();
  for (const ws of workspaces.values()) {
    if (ws.internal || ws.archivingAt) continue;
    const parent = ws.parentWorkspaceId || readTaskParentWorkspaceId(ws.metadata);
    if (parent) {
      const ids = children.get(parent) ?? [];
      ids.push(ws.id);
      children.set(parent, ids);
    } else if (isActiveSecretaryWorkspace(ws)) {
      roots.set(ws.id, {
        workspaceId: ws.id, name: ws.title?.trim() || ws.name || ws.projectDisplayName || ws.id,
        familyIds: [ws.id],
      });
    }
  }
  // Each workspace has at most one parent. Cycles cannot be reached from a root.
  for (const { familyIds } of roots.values()) {
    for (const id of familyIds) familyIds.push(...(children.get(id) ?? []));
  }
  return roots;
}

// The SDK has no metadata filter. Subscribe once per daemon, page the initial
// snapshot only, and replay concurrent changes after the last page.
const directories = new WeakMap<PaseoApi, OfficeDirectory>();

class OfficeDirectory {
  private readonly workspaces = new Map<string, PaseoWorkspace>();
  private roots?: ReturnType<typeof project>;
  private expiresAt = Infinity;
  private timer?: ReturnType<typeof setTimeout>;
  private release?: () => Promise<void>;
  private readonly ready: Promise<void>;

  constructor(private readonly paseo: PaseoApi) {
    this.ready = this.load().catch(error => { this.close(); throw error; });
  }

  private close() {
    if (directories.get(this.paseo) !== this) return;
    directories.delete(this.paseo);
    clearTimeout(this.timer);
    void this.release?.().catch(() => console.warn("[office.teams] workspace subscription release failed"));
  }

  private update(change: PaseoWorkspaceUpdate) {
    if (change.kind === "upsert") this.workspaces.set(change.workspace.id, change.workspace);
    else this.workspaces.delete(change.id);
    this.roots = undefined;
  }

  private async load() {
    const start = Date.now();
    const pending: PaseoWorkspaceUpdate[] = [];
    let loading = true;
    const options = { sort: [{ key: "project_id" as const, direction: "asc" as const }], page: { limit: 200 } };
    const first = await this.paseo.workspaces.list({ ...options, subscribe: {} });
    const subscription = first.subscription;
    if (subscription) {
      this.release = () => subscription.release();
      let initial = true;
      subscription.subscribe({
        // Owned subscriptions replay their snapshot immediately. Reconnect
        // snapshots cover page one only, so rebuild on the next read.
        snapshot: () => { if (!initial) this.close(); initial = false; },
        error: () => this.close(),
        update: message => {
          if (message.type !== "workspace_update") return;
          if (loading) pending.push(message.payload);
          else this.update(message.payload);
        },
      });
    }
    const seen = new Set<string>();
    let page: Awaited<ReturnType<PaseoApi["workspaces"]["list"]>> = first;
    while (true) {
      for (const ws of page.entries) this.workspaces.set(ws.id, ws);
      if (!page.pageInfo?.hasMore) break;
      const cursor = page.pageInfo.nextCursor;
      if (!cursor || seen.has(cursor)) throw new Error("Incomplete office directory");
      seen.add(cursor);
      page = await this.paseo.workspaces.list({ ...options, page: { limit: 200, cursor } });
    }
    // Only the first page seeded the subscription. Bound stale entries if
    // an unseeded workspace is removed without a corresponding event.
    if (seen.size) this.expiresAt = Date.now() + 300_000;
    if (!subscription) this.expiresAt = Date.now() + 4_000;
    loading = false;
    for (const change of pending) this.update(change);
    console.info("[office.teams] directory", { pages: seen.size + 1, workspaces: this.workspaces.size, ms: Date.now() - start });
  }

  async read() {
    await this.ready;
    const remaining = this.expiresAt - Date.now();
    if (remaining <= 0) this.close();
    if (directories.get(this.paseo) !== this) return officeDirectory(this.paseo);
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.close(), Math.min(60_000, remaining));
    this.timer.unref();
    return this.roots ??= project(this.workspaces);
  }
}

export function officeDirectory(paseo: PaseoApi): Promise<Map<string, OfficeRoot>> {
  let directory = directories.get(paseo);
  if (!directory) {
    directory = new OfficeDirectory(paseo);
    directories.set(paseo, directory);
  }
  return directory.read();
}
