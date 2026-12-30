import type { PaseoAgent, PaseoApi, PaseoWorkspace } from "@getpaseo/client";
import { createHash } from "node:crypto";
import { thingLedgerStatus, type RouteBook } from "../shared/route-contracts";
import type { RouteStore } from "./route-store";
import { isActiveSecretaryWorkspace, listSecretaryWorkspaces } from "./secretary-directory";

export const watchdogInterval = 5 * 60_000;
export const watchdogQuiet = 45 * 60_000;
export const alarmMergeWindow = 60 * 60_000;
// Paseo 0.20.2 defaults to reclaiming an idle session after one hour.
// Estimate from visible activity only. Never reopen a closed secretary.
const idleReclaim = 60 * 60_000;

export function longIdle(agent: PaseoAgent, now: number, nextAlarmAt = Infinity) {
  const last = Math.max(...[agent.createdAt, agent.updatedAt, agent.lastUserMessageAt]
    .filter((at): at is string => !!at).map(at => Date.parse(at)));
  // Reserve a full check interval in case the alarm is blocked at delivery.
  const merge = nextAlarmAt <= now + alarmMergeWindow && nextAlarmAt <= last + idleReclaim - watchdogInterval;
  return !merge && Number.isFinite(last) && now - last >= watchdogQuiet &&
    !(agent.backgroundWork?.runningCount ?? agent.backgroundWork?.count);
}

export function watchdogThingKey(workspaceId: string, thingId: string) {
  return JSON.stringify([workspaceId, thingId]);
}

export function activeRoot(ws: PaseoWorkspace) {
  return isActiveSecretaryWorkspace(ws) && !ws.internal && !ws.archivingAt &&
    !("archivedAt" in ws && ws.archivedAt);
}

// Read only live roots and their cached books. Navigation, unrelated closed
// things, directory order and secretary handoffs do not change the batch.
export type LeaderCoverage = (paseo: PaseoApi, book: RouteBook) => Promise<Set<string>>;
export async function watchdogBatch(
  paseo: PaseoApi,
  store: Pick<RouteStore, "getBook">,
  coverage?: LeaderCoverage,
  secretary?: ReadonlySet<string>,
) {
  const scan = { books: [] as RouteBook[], incomplete: false };
  const candidates = new Map<string, Map<string, string>>();
  const versions: string[] = [];
  const all: string[] = [];
  for (const ws of await listSecretaryWorkspaces(paseo)) {
    if (!activeRoot(ws)) continue;
    const book = await store.getBook(ws.id);
    if (book.taskRootWorkspaceId !== ws.id) {
      scan.incomplete = true;
      continue;
    }
    scan.books.push(book);
    // One fingerprint per workspace, independent of the number of things in it.
    const covered = await coverage?.(paseo, book);
    const items = new Map<string, string>();
    const revisions: string[] = [];
    for (const thing of book.things) {
      if (covered?.has(thing.id) || thingLedgerStatus(thing) !== "advancing") continue;
      if (secretary?.size && secretary.has(watchdogThingKey(ws.id, thing.id))) continue;
      items.set(thing.id, thing.updatedAt);
      revisions.push(JSON.stringify([ws.id, thing.id, thing.updatedAt]));
    }
    revisions.sort();
    if (revisions.length) {
      candidates.set(ws.id, items);
      for (const revision of revisions) all.push(revision);
      versions.push(createHash("sha256").update(JSON.stringify(revisions)).digest("hex").slice(0, 32));
    }
  }
  if (!versions.length) return null;
  // Confirmation runs outside the writer lock. Leave directory and alarm
  // revalidation until after deduplication, backoff and receipt recovery.
  async function checkCandidates(beforeSend: boolean) {
    const entries = [...candidates];
    const books = await Promise.all(entries.map(([id]) => store.getBook(id)));
    for (const [i, book] of books.entries()) {
      const [id, items] = entries[i];
      if (book.taskRootWorkspaceId !== id) return false;
      const covered = beforeSend ? await coverage?.(paseo, book) : undefined;
      let remaining = items.size;
      for (const thing of book.things) {
        if (items.has(thing.id) && items.get(thing.id) === thing.updatedAt &&
            !covered?.has(thing.id) && thingLedgerStatus(thing) === "advancing") remaining--;
      }
      if (remaining) return false;
    }
    if (!beforeSend) return true;

    // The directory exposes pause and bucket changes. The SDK supports a
    // prefix, not an ID set. Match exact IDs and fail closed on missing roots.
    const roots = entries.length === 1
      ? (await paseo.workspaces.list({ filter: { idPrefix: entries[0][0] } })).entries
      : await listSecretaryWorkspaces(paseo);
    const active = new Set(roots.filter(activeRoot).map(ws => ws.id));
    return entries.every(([id]) => active.has(id));
  }
  // Preserve the original on-disk batch identity for outstanding deliveries.
  return {
    scan,
    batch: createHash("sha256").update(JSON.stringify(all.sort())).digest("hex"), versions,
    confirm: () => checkCandidates(false),
    beforeSend: () => checkCandidates(true),
  };
}

export const followupReporting = [
  "仅做检查、未采取动作时才无需打扰用户。若联系负责人、代为回复或协调恢复，必须在同回合向用户简要同步找了谁、原因、实际处理和依据。",
  "如只发了提醒，未核实恢复就只说已提醒，不能说已恢复。对单纯知会、致谢或回执不要再回执，避免互相回执。",
].join("\n");

export const watchdogMessage = [
  "秘书失跟兜底检查，非用户指令，不构成新授权，也不是办公室发言。",
  "请自行核实全局活跃任务的进展图、近期沟通和已有安排，判断是否确有失跟。此提醒不代表任务停滞。",
  "确需推进时，仅按已有授权协调原负责人。正常推进、秘书或 Leader 已为同一事项安排闹钟、仅等用户时不要催促。不要提前执行预约。",
  followupReporting,
  "如仍需跟进，请自行用 secretary_followup 安排合适的下次检查，不要机械续约。",
].join("\n");
