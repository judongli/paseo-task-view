// bun server/memory-knowledge-backfill.ts [--apply]
// Only the local daemon supplies live root bindings. Never infer them from
// route filenames, display names, old snapshots or user-authored Markdown.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { connectLocalDreamPaseo } from "./local-dream-paseo";
import { syncProjectKnowledge } from "./memory-knowledge";
import { MemoryStore } from "./memory-store";
import { RouteStore } from "./route-store";
import { listSecretaryWorkspaces } from "./secretary-directory";
import { TaskReflow } from "./task-reflow";

// A desktop installation can put the supervisor in paseo.pid while the
// listening process is its child. Keep the normal dream worker check strict.
async function localConnection(home: string) {
  const readLock = async () => JSON.parse(await readFile(path.join(home, "paseo.pid"), "utf8"));
  const lock = await readLock();
  if (!Number.isSafeInteger(lock.pid) || lock.pid <= 0 || !lock.serverId) throw new Error();
  const candidates = async () => {
    if (!process.getuid) return [lock.pid];
    const { stdout } = await promisify(execFile)("/bin/ps", ["-axo", "pid=,ppid=,uid="], { maxBuffer: 4194304 });
    const rows = stdout.trim().split("\n").map(line => line.trim().split(/\s+/).map(Number));
    const own = rows.filter(([, , uid]) => uid === process.getuid!());
    if (!own.some(([pid]) => pid === lock.pid)) throw new Error();
    return [lock.pid, ...own.filter(([, parent]) => parent === lock.pid).map(([pid]) => pid)];
  };
  for (const pid of await candidates()) {
    // The existing connector checks the local listener, uid, serverId and
    // exact daemon PID. Only try another PID for a supervisor mismatch.
    const client = await connectLocalDreamPaseo(pid).catch(error => {
      if (error instanceof Error && error.message.includes("目标与插件所属 daemon 不一致")) return null;
      throw error;
    });
    if (!client) continue;
    try {
      const current = await readLock();
      if (current.serverId !== lock.serverId || current.pid !== lock.pid || !(await candidates()).includes(pid)) throw new Error();
      return client;
    } catch (error) {
      await client.close();
      throw error;
    }
  }
  throw new Error();
}

async function run(args: string[]) {
  if (args.length && (args.length !== 1 || !["--apply", "--dry-run"].includes(args[0]))) {
    console.error("用法：bun server/memory-knowledge-backfill.ts [--dry-run | --apply]");
    process.exitCode = 2;
    return;
  }
  const dryRun = args[0] !== "--apply";
  const configured = process.env.PASEO_HOME?.trim();
  const home = configured ? path.resolve(configured.replace(/^~(?=\/|$)/, os.homedir())) : path.join(os.homedir(), ".paseo");
  const client = await localConnection(home);
  try {
    const workspaces = await listSecretaryWorkspaces(client.paseo);
    const root = path.join(home, "plugin-data", "paseo-task-view");
    const dir = path.join(root, "memory");
    const result = await syncProjectKnowledge({
      store: new MemoryStore({ dir }), routes: new RouteStore(path.join(root, "routes")), log: new TaskReflow(dir), workspaces, dryRun,
    });
    console.log(JSON.stringify({ dryRun, ...result }, null, 2));
    if (result.errors.length) process.exitCode = 1;
  } finally {
    await client.close();
  }
}

run(process.argv.slice(2)).catch(() => {
  console.error("未能完成回填，请检查本机 Paseo 连接与工作区目录。");
  process.exitCode = 1;
});
