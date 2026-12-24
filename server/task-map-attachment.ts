import type { PaseoApi } from "@getpaseo/client";
import { readTaskMapMetadata, TASK_MAP_META_KEY } from "../shared/task-map-contracts";
import type { RouteBook } from "../shared/route-contracts";
import { listSecretaryAgents, selectSecretaryLeaders } from "./secretary-directory";
import type { RouteStore } from "./route-store";
import { buildTaskMapDigest, sameAsLastText, type TaskMapDigest } from "./task-map-digest";

/** Worker bindings referenced by unfinished assignments of steps in progress on open things. */
export function referencedWorkerIds(book: Pick<RouteBook, "things">): Set<string> {
  const ids = new Set<string>();
  for (const thing of book.things) {
    if (thing.closedAt || thing.reviewStatus === "accepted") continue;
    for (const step of thing.steps) {
      if (step.status !== "doing") continue;
      for (const assignment of step.assignments) {
        if (assignment.workerAgentId && assignment.status !== "done") ids.add(assignment.workerAgentId);
      }
    }
  }
  return ids;
}

/**
 * One batched directory read decides which referenced Workers are no longer running (idle, closed,
 * errored, archived, or gone). Any failure yields an empty set: no marker rather than a wrong one.
 */
export async function fetchInactiveWorkerIds(
  paseo: PaseoApi,
  plan: Pick<RouteBook, "things">,
): Promise<ReadonlySet<string>> {
  const wanted = referencedWorkerIds(plan);
  if (wanted.size === 0) return new Set();
  const agents = await listSecretaryAgents(paseo).catch(() => []);
  const byId = new Map(agents.map((agent) => [agent.id, agent]));
  const inactive = new Set<string>();
  for (const id of wanted) {
    const agent = byId.get(id);
    const active = Boolean(agent) && !agent!.archivedAt &&
      (agent!.status === "running" || agent!.status === "initializing");
    if (!active) inactive.add(id);
  }
  return inactive;
}

export interface TaskMapAttachment {
  digest: TaskMapDigest;
  /**
   * True when the Leader's last-delivered hash matches this digest, meaning the full todo was
   * already carried by an earlier message and this delivery is the one-line notice instead.
   */
  compressed: boolean;
  /** Attachment-shaped text: source note plus the full body, or the unchanged one-liner. */
  text: string;
}

/** Finds the Leader agent of a task root, or null when none exists (yet). */
async function leaderForRoot(paseo: PaseoApi, taskRootWorkspaceId: string) {
  return listSecretaryAgents(paseo)
    .then((agents) => selectSecretaryLeaders(agents).get(taskRootWorkspaceId) ?? null)
    .catch(() => null);
}

/**
 * Digest for the next message, compared against the hash recorded at the last true delivery.
 * Read-only: fetching (including composer refreshes) never records a hash, so a todo that merely
 * sits in the composer is always delivered in full the first time it is actually sent.
 */
export async function taskMapAttachmentForNextMessage(
  paseo: PaseoApi,
  store: Pick<RouteStore, "getBook">,
  taskRootWorkspaceId: string,
): Promise<TaskMapAttachment> {
  const plan = await store.getBook(taskRootWorkspaceId);
  const inactive = await fetchInactiveWorkerIds(paseo, plan);
  const digest = buildTaskMapDigest(plan, new Date(), inactive);
  const leader = await leaderForRoot(paseo, taskRootWorkspaceId);
  const compressed = readTaskMapMetadata(leader?.metadata)?.lastDigestHash === digest.hash;
  return { digest, compressed, text: compressed ? sameAsLastText(digest) : digest.text };
}

/** Records the digest hash that went out with a delivered message; best effort, never throws. */
export async function recordTaskMapDigestSent(
  paseo: PaseoApi,
  taskRootWorkspaceId: string,
  hash: string,
): Promise<boolean> {
  const leader = await leaderForRoot(paseo, taskRootWorkspaceId);
  if (!leader) return false;
  return paseo.agents
    .ref(leader.id)
    .setMetadata({
      [TASK_MAP_META_KEY]: {
        agentId: leader.id,
        workspaceId: taskRootWorkspaceId,
        lastDigestHash: hash,
        lastDigestAt: new Date().toISOString(),
      },
    })
    .then(
      () => true,
      () => false,
    );
}

/**
 * The relay path (secretary window → Leader) is itself a true delivery: it appends the digest to
 * the message being sent right now, collapsing to the one-liner when the Leader already received
 * this exact todo, and recording the hash it delivered.
 */
export async function taskMapAttachmentForRelay(
  paseo: PaseoApi,
  store: Pick<RouteStore, "getBook">,
  taskRootWorkspaceId: string,
): Promise<TaskMapAttachment> {
  const attachment = await taskMapAttachmentForNextMessage(paseo, store, taskRootWorkspaceId);
  if (!attachment.compressed) {
    await recordTaskMapDigestSent(paseo, taskRootWorkspaceId, attachment.digest.hash);
  }
  return attachment;
}
