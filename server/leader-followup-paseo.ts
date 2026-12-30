import type { PaseoAgent, PaseoApi, PaseoWorkspace } from "@getpaseo/client";
import { defineAgentTool } from "@getpaseo/plugin/server";
import { readdir } from "node:fs/promises";
import path from "node:path";
import type { RouteBook } from "../shared/route-contracts";
import { SECRETARY_ROLE_LABEL, SECRETARY_ROLE_VALUE } from "../shared/secretary-contracts";
import { describeAlarms, leaderFollowupInput, leaderTargets } from "./leader-followup";
import { connectLocalDreamPaseo } from "./local-dream-paseo";
import type { RouteStore } from "./route-store";
import { isActiveSecretaryWorkspace, isSecretaryLeader } from "./secretary-directory";
import { followupDirectory, SecretaryFollowups, type Prepare } from "./secretary-followup";
import { officePending } from "./secretary-followup-paseo";

export function leaderAlarmWorkspace(ws: PaseoWorkspace | null | undefined) {
  return !!ws && isActiveSecretaryWorkspace(ws) && !ws.internal && !ws.archivingAt &&
    !("archivedAt" in ws && ws.archivedAt);
}

async function current(paseo: PaseoApi, workspaceId: string, id: string) {
  const [ws, result] = await Promise.all([
    paseo.workspaces.ref(workspaceId).refresh(), paseo.agents.ref(id).refresh(),
  ]);
  const agent = result?.agent;
  // null invalidates ownership. undefined parks the original queue on the
  // scheduler's unavailable retry, including a cold directory or idle reclaim.
  if (ws && (ws.id !== workspaceId || !leaderAlarmWorkspace(ws))) return null;
  if (agent && (agent.id !== id || agent.archivedAt)) return null;
  if (!ws || !agent || agent.status === "closed") return undefined;
  return agent.workspaceId === workspaceId && isSecretaryLeader(agent) &&
    !("parentAgentId" in agent && agent.parentAgentId) ? agent : null;
}

function ready(agent: PaseoAgent | null | undefined) {
  return agent?.status === "idle" && !agent.activeTurn && !agent.pendingPermissions?.length &&
    agent.attentionReason !== "permission" && !agent.providerUnavailable;
}

export function leaderFollowupService(
  getPaseo: () => PaseoApi | undefined,
  store: Pick<RouteStore, "getBook" | "subscribe">,
  now = Date.now,
  connect = connectLocalDreamPaseo,
) {
  const dir = path.join(followupDirectory(), "leader-followups");
  const queues = new Map<string, ReturnType<typeof create>>();
  let stopped = false;
  let foreground = 0;
  const sending = new Set<Promise<void>>();
  const clearing = new Set<(workspace: string, agent: string) => boolean>();

  async function foregroundWork<T>(work: () => Promise<T>) {
    foreground++;
    try {
      await Promise.allSettled([...sending]);
      return await work();
    } finally { foreground--; }
  }

  function create(workspaceId: string, id: string, file: string) {
    // Invalidate in-flight operations even if the same ID reopens before their next await.
    let generation = 0;
    let bookRevision = 0;
    const active = (started: number) => !stopped && started === generation &&
      ![...clearing].some(matches => matches(workspaceId, id));
    const targets = async () => leaderTargets(await store.getBook(workspaceId), workspaceId, id);
    const prepare: Prepare = async deliver => {
      const started = generation;
      if (!active(started) || foreground) return;
      if (!(await plans.retain(async () => new Set((await targets()).keys()))).length) return;
      const cached = getPaseo();
      const connection = cached ? undefined : await connect();
      const paseo = cached ?? connection!.paseo;
      try {
        const agent = await current(paseo, workspaceId, id);
        if (agent === undefined) return "unavailable";
        if (!agent) {
          await plans.retain(new Set());
          return;
        }
        if (agent.providerUnavailable || agent.status === "error") return "unavailable";
        if (!ready(agent) || await officePending(now(), id) || foreground || stopped) return;
        let unavailable = false;
        const delivery = deliver({
          recipient: id,
          async received(recipient, messageId) {
            if (recipient !== id) throw new Error("闹钟会话不匹配");
            const page = await paseo.agents.ref(id).timeline.refetch({ direction: "tail", limit: 100 });
            if (!page || page.error) throw new Error("无法确认 Leader 闹钟回执");
            return page.entries.some(({ item }) =>
              (item.type === "tool_call" && item.callId === `paseo-agent-message:${messageId}`) ||
              (item.type === "user_message" && (item.clientMessageId === messageId ||
                item.messageId === messageId || item.text.startsWith(`[leader-followup:${messageId}]`))));
          },
          async send(batch, messageId) {
            if (!batch || !active(started)) return false;
            const revision = bookRevision;
            const alarms = describeAlarms(batch, await targets());
            if (!alarms.length || alarms.length !== batch.length || await officePending(now(), id)) return false;
            // Check permissions after all book and office I/O. No await between this guard and send.
            const latest = await current(paseo, workspaceId, id);
            unavailable = latest === undefined || !active(started);
            if (unavailable || !ready(latest) || foreground || revision !== bookRevision) return false;
            await paseo.agents.ref(id).send([
              `[leader-followup:${messageId}]`,
              "Leader 自设的一次性闹钟，非用户消息或新授权。原因仅供参考。先核实原进展图及最新沟通，已失效则忽略，按需跟进，不要机械续约。",
              JSON.stringify(alarms),
            ].join("\n"), { sourceAgentId: id, messageId, activeTurnBehavior: "queue" });
          },
        });
        sending.add(delivery);
        try { await delivery; } finally { sending.delete(delivery); }
        if (unavailable || !active(started)) return "unavailable";
      } finally { await connection?.close(); }
    };
    const plans = new SecretaryFollowups(prepare, file, now);
    const unsubscribe = store.subscribe(workspaceId, book => {
      bookRevision++;
      if (stopped || plans.knownEmpty) return;
      // Observe intermediate states too, e.g. waiting -> resumed before the timer fires.
      void plans.retain(new Set(leaderTargets(book, workspaceId, id).keys()))
        .catch(() => console.warn("Leader 闹钟清理失败，到期重新核实。"));
    });
    return {
      plans, workspaceId, id, targets, unsubscribe,
      fenceSession() { generation++; },
      sessionGuard() {
        const started = generation;
        return () => {
          if (!active(started)) throw new Error("Leader 会话已变化，请重新确认闹钟");
        };
      },
    };
  }

  function queue(workspaceId: string, id: string) {
    if (stopped) throw new Error("Leader 闹钟已停止");
    const name = Buffer.from(JSON.stringify([workspaceId, id])).toString("base64url") + ".json";
    let entry = queues.get(name);
    if (!entry) {
      entry = create(workspaceId, id, path.join(dir, name));
      queues.set(name, entry);
    }
    return entry;
  }

  const tool = defineAgentTool({
    name: "leader_followup",
    description: "本 Leader 原会话的一次性闹钟。list 返回 now、earliestAt、suggestedAt 和 plans。schedule 用进展图 thingId、stepId 新建或改期，at 为至少 5 分钟后带时区的 ISO 时间，reason 写明原因。cancel 用 thingId、stepId 取消。上限 32 个，到期合批，唤醒间隔至少 5 分钟。",
    input: leaderFollowupInput,
    async execute(input, { agent, paseo }) {
      const command = leaderFollowupInput.parse(input);
      const requestedAt = now();
      const { workspaceId, id } = agent;
      const labels = (agent as { labels?: Record<string, string> }).labels;
      if (!workspaceId || !id || agent.background || agent.parentAgentId || labels?.["paseo.parent-agent-id"] ||
          labels?.[SECRETARY_ROLE_LABEL] === SECRETARY_ROLE_VALUE) {
        throw new Error("仅当前活跃任务的顶层 Leader 可使用自己的闹钟");
      }
      const entry = queue(workspaceId, id);
      const checkSession = entry.sessionGuard();
      checkSession();
      if (!await current(paseo, workspaceId, id)) throw new Error("仅当前活跃任务的顶层 Leader 可使用自己的闹钟");
      checkSession();
      await entry.plans.retain(async () => new Set((await entry.targets()).keys()));
      const targets = await entry.targets();
      const key = [...targets].find(([, t]) => t.thingId === command.thingId && t.stepId === command.stepId)?.[0];
      if (command.action !== "list" && !key) throw new Error("请指定当前进展图中仍可推进的事项和未完成步骤");
      const result = await entry.plans.execute({ ...command, key }, async () => {
        checkSession();
        if (key && !(await entry.targets()).has(key)) throw new Error("步骤已变化");
        if (command.action === "schedule" && !await current(paseo, workspaceId, id)) {
          throw new Error("Leader 会话已关闭或不可用");
        }
        checkSession();
      });
      // The last guard inside the serialized writer is the commit boundary.
      // A close after that point must not turn a committed alarm into a reported failure.
      if (!result.plan) checkSession();
      const data = result.plans ? { ...result, plans: describeAlarms(result.plans, targets) }
        : result.plan ? {
          ...result, plan: describeAlarms([result.plan], targets)[0],
          ...(Date.parse(result.plan.at) - requestedAt >= 60 * 60_000 ? {
            note: "默认空闲 60 分钟后会话可能被回收，闹钟可能延期。不会自动唤醒或转交，待原会话自然恢复后复核进展图。",
          } : {}),
        } : result;
      return { text: JSON.stringify(data), structuredContent: data };
    },
  });

  async function discover() {
    const files = await readdir(dir).catch(error => {
      if (error.code !== "ENOENT") throw error;
      return [];
    });
    for (const file of files) {
      if (stopped) return;
      if (!/^[\w-]+\.json$/.test(file)) continue;
      try {
        const pair = JSON.parse(Buffer.from(file.slice(0, -5), "base64url").toString());
        if (Array.isArray(pair) && pair.length === 2 && pair.every(v => typeof v === "string" && v)) {
          queue(pair[0], pair[1]);
        }
      } catch { console.warn("无法识别 Leader 闹钟文件"); }
    }
  }

  let discovery: Promise<void> | undefined;
  function restore() {
    return discovery ??= discover().catch(error => { discovery = undefined; throw error; });
  }

  async function tick() {
    await restore();
    await Promise.all([...queues.values()].map(q => q.plans.tick()));
  }

  // Manual close and idle reclaim share this hook. Fence pending requests
  // synchronously, leaving confirmed alarms and their retry receipts intact.
  function sessionClosed(workspaceId: string | null, agentId: string) {
    if (!workspaceId || stopped) return;
    for (const q of queues.values()) {
      if (q.workspaceId === workspaceId && q.id === agentId) q.fenceSession();
    }
  }

  async function invalidate(workspaceId: string | null, agentId?: string) {
    if (!workspaceId || stopped) return;
    const matches = (workspace: string, id: string) => workspace === workspaceId && (!agentId || agentId === id);
    clearing.add(matches);
    try {
      // Fence existing calls before discovery, including queues with no persisted alarms yet.
      for (const q of queues.values()) if (matches(q.workspaceId, q.id)) q.fenceSession();
      await restore();
      for (const q of queues.values()) {
        if (matches(q.workspaceId, q.id) && !q.plans.knownEmpty) await q.plans.retain(new Set());
      }
    } finally {
      clearing.delete(matches);
    }
  }

  async function coverage(paseo: PaseoApi, book: RouteBook) {
    await restore();
    const covered = new Set<string>();
    for (const q of queues.values()) {
      if (q.workspaceId !== book.taskRootWorkspaceId || q.plans.knownEmpty) continue;
      const { plans } = await q.plans.execute({ action: "list" }).catch(() => ({ plans: [] }));
      if (!plans?.length) continue;
      const alarms = describeAlarms(plans, leaderTargets(book, q.workspaceId, q.id));
      if (!alarms.length) continue;
      const owner = await current(paseo, q.workspaceId, q.id).catch(() => null);
      if (owner && !owner.providerUnavailable && owner.status !== "error") {
        for (const alarm of alarms) covered.add(alarm.thingId);
      }
    }
    return covered;
  }

  return {
    tool, tick, coverage, foregroundWork, sessionClosed, invalidate,
    async close() {
      stopped = true;
      await Promise.all([...queues.values()].map(q => { q.unsubscribe(); return q.plans.close(); }));
    },
  };
}
