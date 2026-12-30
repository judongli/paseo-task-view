import type { PaseoAgent, PaseoApi } from "@getpaseo/client";
import type { RpcInput } from "@getpaseo/plugin";
import type { OfficeTeam, officeTeamRpc } from "../shared/office-teams";
import { currentStepIndex, isThingOpen, type RouteBook, type Step } from "../shared/route-contracts";
import { isTaskAgentRunning, SECRETARY_ROLE_LABEL, SECRETARY_ROLE_VALUE } from "../shared/secretary-contracts";
import { isSecretaryLeader } from "./secretary-directory";
import { officeDirectory } from "./office-directory";

function teamWorkers(step: Step | undefined, family: Map<string, PaseoAgent>, byId: Map<string, PaseoAgent>) {
  // A task marked "doing" can outlive its process. Only live agents animate.
  const workers = new Map<string, OfficeTeam["workers"][number]>();
  for (const [index, assignment] of (step?.assignments ?? []).entries()) {
    const id = assignment.workerAgentId || `unassigned:${index}`;
    // Explicit bindings can cross workspace boundaries, unlike automatic seats.
    const agent = assignment.workerAgentId ? byId.get(id) : undefined;
    const previous = workers.get(id)?.task;
    workers.set(id, {
      id, name: agent?.title?.trim() || (assignment.workerAgentId ? "Worker" : "待分配"),
      ...(!agent && { unavailable: assignment.workerAgentId ? "missing" as const : "unassigned" as const }),
      active: isTaskAgentRunning(agent?.status),
      task: [previous, assignment.title.trim()].filter(Boolean).join(" · "),
    });
  }
  for (const agent of family.values()) {
    if (!workers.has(agent.id) && isTaskAgentRunning(agent.status)) {
      workers.set(agent.id, { id: agent.id, name: agent.title?.trim() || "Worker", active: true, task: "" });
    }
  }
  return [...workers.values()].sort((a, b) => Number(b.active) - Number(a.active));
}

export async function officeTeams(paseo: PaseoApi) {
  return { roots: [...(await officeDirectory(paseo)).values()] };
}

// Deduplicate overlapping cross-team assignments without caching live status between polls.
const reads = new WeakMap<PaseoApi, Map<string, Promise<PaseoAgent | undefined>>>();
function readAgent(paseo: PaseoApi, id: string) {
  const pending = reads.get(paseo) ?? new Map<string, Promise<PaseoAgent | undefined>>();
  reads.set(paseo, pending);
  const existing = pending.get(id);
  if (existing) return existing;
  const result = paseo.agents.ref(id).refresh().then(response => {
    const a = response?.agent;
    if (a && a.id === id && !a.internal && !a.archivedAt && a.status !== "closed" &&
        a.id !== "secretary" && a.labels?.[SECRETARY_ROLE_LABEL] !== SECRETARY_ROLE_VALUE) return a;
  }).finally(() => pending.delete(id));
  pending.set(id, result);
  return result;
}

export async function officeTeam(
  paseo: PaseoApi, { workspaceId, leaderId, workerIds }: RpcInput<typeof officeTeamRpc>,
  readBook: (id: string) => Promise<RouteBook>,
) {
  const start = Date.now();
  const root = (await officeDirectory(paseo)).get(workspaceId);
  if (!root) return { team: null, incomplete: false };
  const lookup = Date.now();
  const leader = await readAgent(paseo, leaderId);
  if (!leader || leader.workspaceId !== workspaceId || !isSecretaryLeader(leader)) {
    return { team: null, incomplete: false };
  }
  const bookStart = Date.now();
  const book = await readBook(workspaceId).catch(() => null);
  let incomplete = !book;
  const open = book?.things.filter(isThingOpen) ?? [];
  const thing = open.find(t => t.id === book?.focusThingId) ?? open[0];
  const steps = thing?.steps ?? [];
  const index = currentStepIndex({ steps });
  const step = steps[index];
  const ids = new Set(workerIds);
  for (const assignment of step?.assignments ?? []) {
    if (assignment.workerAgentId) ids.add(assignment.workerAgentId);
  }
  ids.delete(leader.id);
  const workersStart = Date.now();
  const agents = await Promise.all([...ids].map(id => readAgent(paseo, id).catch(() => {
    incomplete = true;
    return undefined;
  })));
  const byId = new Map([[leader.id, leader]]);
  const family = new Map<string, PaseoAgent>();
  for (const agent of agents) {
    if (!agent) continue;
    byId.set(agent.id, agent);
    if (agent.workspaceId && root.familyIds.includes(agent.workspaceId) &&
        (!agent.background || agent.labels?.["paseo.parent-agent-id"])) family.set(agent.id, agent);
  }
  const team: OfficeTeam = {
    id: leader.id, name: root.name, active: isTaskAgentRunning(leader.status),
    title: thing?.title.trim() ?? "",
    previous: (index < 0 ? steps.at(-1) : steps[index - 1])?.title.trim() ?? "",
    current: step?.title.trim() ?? "",
    acceptance: step?.acceptanceCriteria.map(c => c.text.trim()).filter(Boolean).join(" · ") ?? "",
    next: index < 0 ? "" : steps[index + 1]?.title.trim() ?? "",
    workers: teamWorkers(step, family, byId),
  };
  const end = Date.now();
  console.debug("[office.team]", { workspaceId, directoryMs: lookup - start, leaderMs: bookStart - lookup,
    bookMs: workersStart - bookStart, workersMs: end - workersStart, workers: ids.size, totalMs: end - start, incomplete });
  return { team, incomplete };
}
