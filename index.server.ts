import type { PluginServerContext } from "@getpaseo/plugin/server";
import type { PaseoApi } from "@getpaseo/client";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import {
  attachTargetRpc,
  detachTargetRpc,
  type ExplorerTarget,
  listDirectoryRpc,
  listTargetsRpc,
  readDiffRpc,
  readFileRpc,
  type TargetGroup,
} from "./shared/task-contracts";
import {
  inspectDirectory,
  listDirectoryEntries,
  readFilePreview,
  readGitDiff,
} from "./server/git-fs";
import { PinnedTargetStore } from "./server/store";
import { buildReviewFeedbackMessage, reviewRecipient } from "./server/review-attachments";
import { TaskPlanStore } from "./server/plan-store";
import { AgendaStore } from "./server/agenda-store";
import { MemoDocStore, promoteMemoTask, syncMemoChecklist, upsertAgendaItem } from "./server/memo-store";
import { isDreamScheduleDue, MemoryStore } from "./server/memory-store";
import { MEMORY_DREAM_LABEL, MemoryDream } from "./server/memory-dream";
import { connectLocalDreamPaseo } from "./server/local-dream-paseo";
import { JevPolicyRouter } from "./server/jev-router";
import { readTimelineMessage, readTimelineType } from "./server/timeline-utils";
import {
  isActiveSecretaryWorkspace,
  isSecretaryRootWorkspace,
  listSecretaryAgents,
  listSecretaryWorkspaces,
  readTaskParentWorkspaceId,
  selectSecretaryLeaders,
  TASK_PARENT_META_KEY,
} from "./server/secretary-directory";
import {
  buildSecretarySystemPrompt,
  createSecretaryAgentTools,
  ensureSecretaryAgent,
  findSecretaryAgent,
  getSavedSecretaryModeId,
  getSecretaryModelCatalog,
  SECRETARY_DISPATCH_GUIDANCE,
  SECRETARY_LEADER_MESSAGE_GUIDANCE,
  SECRETARY_MEMORY_READ_GUIDANCE,
  SECRETARY_SAVED_PROMPT_LABEL,
  SECRETARY_SAVED_PROMPT_VERSION,
  SECRETARY_TASK_CONTEXT_GUIDANCE,
  updateSecretaryModel,
} from "./server/secretary-agent";
import {
  buildLeaderSystemPrompt,
  createPlanAgentTools,
  leaderMessageSecretaryTool,
  resolveTaskRootWorkspaceId,
  type OfficialAgentProfile,
} from "./server/plan-agent-tools";
import {
  deletePlanNodeRpc,
  focusDeliveryRpc,
  getPlanRpc,
  readReportImageRpc,
  allDeliveriesDone,
  requireDelivery,
  reviewGoalRpc,
  toggleCriterionRpc,
  type ReportScreenshot,
  type TaskPlan,
  updateNodeStatusRpc,
  upsertPlanNodesRpc,
  watchAllPlanSummariesSubscription,
  watchPlanSubscription,
} from "./shared/plan-contracts";
import {
  clearReadInboxRpc,
  deleteAgendaItemRpc,
  deleteMemoDocRpc,
  getMemoDocRpc,
  getSecretaryFeedRpc,
  getSecretaryModelCatalogRpc,
  isTaskAgentRunning,
  listAgendaRpc,
  listMemoDocsRpc,
  listSecretaryInboxRpc,
  markInboxReadRpc,
  promoteMemoTaskRpc,
  readMemoImageRpc,
  replyToLeaderRpc,
  resolveTaskLiveState,
  resolveTaskRunningState,
  SECRETARY_ROLE_LABEL,
  SECRETARY_ROLE_VALUE,
  type LeaderRosterEntry,
  type LeaderRosterLiveState,
  type RunningLeader,
  saveMemoDocRpc,
  saveMemoImageRpc,
  secretaryMemoryDeleteRpc,
  secretaryMemoryDreamConfigGetRpc,
  secretaryMemoryDreamConfigSetRpc,
  secretaryMemoryDreamRpc,
  secretaryMemoryListRpc,
  secretaryMemoryReadRpc,
  secretaryMemorySaveRpc,
  sendSecretaryMessageRpc,
  type SecretaryChatMessage,
  type SecretaryInboxItem,
  type SecretaryInboxKind,
  updateJevConfigRpc,
  updateSecretaryModelRpc,
  upsertAgendaItemRpc,
  watchAgendaSubscription,
  watchMemoDocsSubscription,
} from "./shared/secretary-contracts";

const store = new PinnedTargetStore();
const planStore = new TaskPlanStore();
const agendaStore = new AgendaStore();
const memoStore = new MemoDocStore();
const memoryStore = new MemoryStore();
const memoMigration = memoStore.migrateLegacyMemos(agendaStore).catch(() => {});
const jevRouter = new JevPolicyRouter();
const planTools = createPlanAgentTools(planStore);
const secretaryTools = createSecretaryAgentTools(agendaStore, planStore, memoStore, memoryStore);
const memoryLookupTools = secretaryTools.filter(({ name }) =>
  name === "secretary_memory_list" || name === "secretary_memory_read"
);

async function completeAgendaForVerifiedGoal(
  plan: TaskPlan,
  workspaceId: string,
  rootId: string,
): Promise<void> {
  // Agenda entries belong to the workspace, so a single approval cannot close other work.
  if (!allDeliveriesDone(plan)) return;
  await memoMigration;
  const syncChecklist = syncMemoChecklist(memoStore);
  await Promise.all([...new Set([workspaceId, rootId])].map((id) =>
    agendaStore.completeByWorkspaceId(id, syncChecklist),
  ));
}

function describeRunningActivity(entries: readonly { item?: unknown }[], isSecretary = false): string {
  for (let i = entries.length - 1; i >= 0; i--) {
    const item = entries[i]?.item;
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const t = readTimelineType(item);
    if (t === "tool_call" || t === "tool_use" || t === "tool") {
      const name = String(obj.name ?? obj.toolName ?? obj.tool ?? "").toLowerCase();
      if (isSecretary) {
        if (name.includes("tasks_overview")) return "正在读取全局任务…";
        if (name.includes("read_leader_messages")) return "正在读取 Leader 对话…";
        if (name.includes("agenda")) return "正在更新待办…";
        if (name.includes("reply_leader")) return "正在转达给 Leader…";
        if (name.includes("dispatch_task")) return "正在创建新任务…";
      }
      if (name.includes("shell") || name.includes("command") || name.includes("bash")) {
        return "正在执行命令";
      }
      if (name.includes("edit") || name.includes("write")) return "正在修改文件";
      if (name.includes("read") || name.includes("grep") || name.includes("search")) {
        return "正在查阅代码";
      }
      if (name.includes("create_agent") || name.includes("send_agent")) return "正在协调 Worker";
      if (name.includes("task_map")) return "正在更新进展图";
      return name ? `正在调用 ${name.slice(0, 22)}` : "正在调用工具";
    }
    if (t === "reasoning" || t === "thought") {
      return isSecretary ? "正在思考回复…" : "思考中";
    }
    if (t === "assistant_message" || t === "assistant") {
      return isSecretary ? "正在组织回复…" : "正在输出回复";
    }
  }
  return isSecretary ? "正在思考回复…" : "执行中";
}

function sanitizeBranchSlug(raw: string): string {
  const slug = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9/_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || `wt-${Date.now().toString(36)}`;
}

const GROUP_PRIORITY: Record<TargetGroup, number> = {
  current: 0,
  subagent: 1,
  manual: 2,
};

const LEADER_ROSTER_PRIORITY: Record<LeaderRosterLiveState, number> = {
  needs_input: 0,
  running: 1,
  pending_review: 2,
  failed: 3,
  attention: 4,
  idle: 5,
};
export default function contribute(server: PluginServerContext) {
  const memoryDream = new MemoryDream(memoryStore, { planStore, memoStore });
  let scheduledPaseo: PaseoApi | undefined;
  let stopped = false;
  const ticks = new Map<"dream" | "tasks", Promise<void>>();
  const tick = (kind: "dream" | "tasks") => {
    if (stopped || ticks.has(kind)) return;
    const now = new Date();
    const run = async (paseo: PaseoApi) => {
      if (stopped) return;
      if (kind === "dream") await memoryDream.tickScheduled(paseo, now);
      else {
        const result = await memoryDream.tickTaskSync(paseo, now);
        if (result?.status === "error" && !stopped) {
          console.warn("秘书任务记忆同步未完成，将在下一次检查重试。");
        }
      }
    };
    const pending = (async () => {
      if (kind === "dream" && !isDreamScheduleDue(await memoryStore.getDreamSchedule(), now)) return;
      if (stopped) return;
      if (scheduledPaseo) return run(scheduledPaseo);
      // No RPC or hook has run yet. Connect to this plugin's own daemon only.
      const connection = await connectLocalDreamPaseo();
      try {
        await run(connection.paseo);
      } finally {
        await connection.close();
      }
    })().catch(() => {
      if (!stopped) console.warn("秘书记忆自动整理检查失败，将在下一次定时检查重试。");
    }).finally(() => { ticks.delete(kind); });
    ticks.set(kind, pending);
  };
  const tickDream = () => tick("dream");
  const dreamStartup = setTimeout(tickDream, 30_000);
  const dreamInterval = setInterval(tickDream, 15 * 60_000);
  const taskSyncInterval = setInterval(() => tick("tasks"), 60 * 60_000);
  dreamStartup.unref();
  dreamInterval.unref();
  taskSyncInterval.unref();

  server.handle(secretaryMemoryListRpc, async () => ({ files: await memoryStore.listFiles() }));
  server.handle(secretaryMemoryReadRpc, async ({ name }) => {
    const file = await memoryStore.readFile(name);
    if (!file) throw new Error("MEMORY_NOT_FOUND: 找不到该记忆文件。");
    return { file };
  });
  server.handle(secretaryMemorySaveRpc, async (input) => ({ file: await memoryStore.saveFile(input) }));
  server.handle(secretaryMemoryDeleteRpc, async ({ name }) => {
    await memoryStore.deleteFile(name);
    return { ok: true as const };
  });
  server.handle(secretaryMemoryDreamRpc, (input, { paseo }) => {
    scheduledPaseo = paseo;
    return memoryDream.run(paseo, input);
  });
  server.handle(secretaryMemoryDreamConfigGetRpc, async (_input, { paseo }) => {
    scheduledPaseo = paseo;
    return { schedule: await memoryStore.getDreamSchedule() };
  });
  server.handle(secretaryMemoryDreamConfigSetRpc, async (input, { paseo }) => {
    scheduledPaseo = paseo;
    return { schedule: await memoryStore.updateDreamSchedule(input) };
  });

  server.handle(listTargetsRpc, async ({ workspaceId }, { paseo }) => {
    const [pinnedDirs, agentsRes, workspacesRes] = await Promise.all([
      store.getPinned(workspaceId),
      paseo.agents.list().catch(() => ({ entries: [] })),
      paseo.workspaces.list().catch(() => ({ entries: [] })),
    ]);

    const pinnedSet = new Set(pinnedDirs.map((d) => path.resolve(d)));
    const workspaceById = new Map(workspacesRes.entries.map((ws) => [ws.id, ws]));
    const workspaceByDir = new Map<string, (typeof workspacesRes.entries)[number]>();
    for (const ws of workspacesRes.entries) {
      if (!ws.workspaceDirectory) continue;
      const resolved = path.resolve(ws.workspaceDirectory);
      if (!workspaceByDir.has(resolved) || ws.id === workspaceId) {
        workspaceByDir.set(resolved, ws);
      }
    }

    // Build agent lookup for family traversal
    const agentById = new Map<
      string,
      { id: string; parentId: string | null; cwd: string | null; workspaceId: string | null }
    >();
    for (const entry of agentsRes.entries) {
      const a = entry.agent;
      agentById.set(a.id, {
        id: a.id,
        parentId: a.labels?.["paseo.parent-agent-id"] ?? null,
        cwd: a.cwd ?? null,
        workspaceId: a.workspaceId ?? null,
      });
    }

    const familyIds = new Set<string>();
    const familyWorkspaceIds = new Set<string>([workspaceId]);

    // Walk up workspace parent links (parentWorkspaceId or task metadata) to find task root
    let rootWsId = workspaceId;
    const upGuard = new Set<string>([workspaceId]);
    while (true) {
      const ws = workspaceById.get(rootWsId);
      const parentId =
        ws?.parentWorkspaceId ?? readTaskParentWorkspaceId(ws?.metadata) ?? null;
      if (!parentId || upGuard.has(parentId) || !workspaceById.has(parentId)) break;
      upGuard.add(parentId);
      rootWsId = parentId;
      familyWorkspaceIds.add(parentId);
    }

    // Walk up agent parent links from any workspace in the chain
    for (const info of agentById.values()) {
      if (info.workspaceId && familyWorkspaceIds.has(info.workspaceId)) {
        familyIds.add(info.id);
        let cur = info.parentId;
        const guard = new Set<string>();
        while (cur && !guard.has(cur) && agentById.has(cur)) {
          guard.add(cur);
          familyIds.add(cur);
          const parentInfo = agentById.get(cur);
          if (parentInfo?.workspaceId) familyWorkspaceIds.add(parentInfo.workspaceId);
          cur = parentInfo?.parentId ?? null;
        }
      }
    }

    // BFS downwards across agents, parentWorkspaceId, and taskParentWorkspaceId metadata
    let changed = true;
    while (changed) {
      changed = false;
      for (const info of agentById.values()) {
        if (info.parentId && familyIds.has(info.parentId) && !familyIds.has(info.id)) {
          familyIds.add(info.id);
          if (info.workspaceId) familyWorkspaceIds.add(info.workspaceId);
          changed = true;
        }
      }
      for (const ws of workspacesRes.entries) {
        const parentId = ws.parentWorkspaceId ?? readTaskParentWorkspaceId(ws.metadata);
        if (parentId && familyWorkspaceIds.has(parentId) && !familyWorkspaceIds.has(ws.id)) {
          familyWorkspaceIds.add(ws.id);
          changed = true;
        }
      }
    }

    interface RawCandidate {
      directory: string;
      label: string;
      group: TargetGroup;
      workspaceId: string | null;
      canDetach: boolean;
    }

    const candidates = new Map<string, RawCandidate>();

    const register = (cand: RawCandidate) => {
      const resolved = path.resolve(cand.directory);
      const isPinned = pinnedSet.has(resolved);
      const matchedWsId = cand.workspaceId ?? workspaceByDir.get(resolved)?.id ?? null;
      const existing = candidates.get(resolved);
      if (!existing) {
        candidates.set(resolved, {
          ...cand,
          directory: resolved,
          workspaceId: matchedWsId,
          canDetach: cand.canDetach || isPinned,
        });
        return;
      }
      const keepNew = GROUP_PRIORITY[cand.group] < GROUP_PRIORITY[existing.group];
      candidates.set(resolved, {
        directory: resolved,
        label: keepNew ? cand.label : existing.label,
        group: keepNew ? cand.group : existing.group,
        workspaceId: existing.workspaceId ?? matchedWsId,
        canDetach: existing.canDetach || cand.canDetach || isPinned,
      });
    };

    // 1) Workspaces in this task family
    for (const ws of workspacesRes.entries) {
      if (!ws.workspaceDirectory) continue;
      if (!familyWorkspaceIds.has(ws.id)) continue;
      const isCurrent = ws.id === workspaceId;
      const linkedByMeta = readTaskParentWorkspaceId(ws.metadata) !== null;
      register({
        directory: ws.workspaceDirectory,
        label: ws.title?.trim() || ws.name || ws.projectDisplayName,
        group: isCurrent ? "current" : linkedByMeta ? "manual" : "subagent",
        workspaceId: ws.id,
        canDetach: linkedByMeta,
      });
    }

    // 2) Directories of agents in this task's family
    for (const id of familyIds) {
      const info = agentById.get(id);
      if (!info?.cwd) continue;
      register({
        directory: info.cwd,
        label: path.basename(info.cwd),
        group: info.workspaceId === workspaceId ? "current" : "subagent",
        workspaceId: info.workspaceId,
        canDetach: false,
      });
    }

    // 3) Manually pinned directories
    for (const dir of pinnedSet) {
      const matched = workspaceByDir.get(dir);
      register({
        directory: dir,
        label: matched?.title?.trim() || matched?.name || path.basename(dir),
        group: "manual",
        workspaceId: matched?.id ?? null,
        canDetach: true,
      });
    }

    const inspected = await Promise.all(
      [...candidates.values()].map(async (cand): Promise<ExplorerTarget> => {
        const res = await inspectDirectory(cand.directory);
        const finalDir = res.repoRoot ?? cand.directory;
        const resolvedWsId =
          cand.workspaceId ?? workspaceByDir.get(path.resolve(finalDir))?.id ?? null;
        return {
          directory: finalDir,
          label: cand.label,
          repoName: res.repoName,
          branch: res.branch,
          isGit: res.isGit,
          exists: res.exists,
          totalAdditions: res.totalAdditions,
          totalDeletions: res.totalDeletions,
          changeCount: res.changes.length,
          changes: res.changes,
          group: cand.group,
          workspaceId: resolvedWsId,
          canDetach: cand.canDetach,
        };
      }),
    );

    const deduped = new Map<string, ExplorerTarget>();
    for (const item of inspected) {
      if (!item.exists) continue;
      const key = path.resolve(item.directory);
      const prev = deduped.get(key);
      if (!prev) {
        deduped.set(key, item);
      } else if (GROUP_PRIORITY[item.group] < GROUP_PRIORITY[prev.group]) {
        deduped.set(key, {
          ...item,
          canDetach: item.canDetach || prev.canDetach,
          workspaceId: item.workspaceId ?? prev.workspaceId,
        });
      } else {
        deduped.set(key, {
          ...prev,
          canDetach: prev.canDetach || item.canDetach,
          workspaceId: prev.workspaceId ?? item.workspaceId,
        });
      }
    }

    const targets = [...deduped.values()].sort((a, b) => {
      const diff = GROUP_PRIORITY[a.group] - GROUP_PRIORITY[b.group];
      if (diff !== 0) return diff;
      return a.repoName.localeCompare(b.repoName);
    });

    return { targets };
  });

  server.handle(attachTargetRpc, async (input, { paseo }) => {
    const resolvedProject = path.resolve(input.projectPath);
    const info = await stat(resolvedProject);
    if (!info.isDirectory()) {
      throw new Error(`目录不存在：${resolvedProject}`);
    }

    if (input.mode === "existing") {
      await store.addPinned(input.workspaceId, resolvedProject);
      const workspacesRes = await paseo.workspaces.list().catch(() => ({ entries: [] }));
      const existing = workspacesRes.entries.find(
        (ws) => ws.workspaceDirectory && path.resolve(ws.workspaceDirectory) === resolvedProject,
      );
      if (existing) {
        return { directory: resolvedProject, workspaceId: existing.id };
      }
      // Register as a Paseo workspace so native paseo/files, paseo/changes, paseo/diff can target it
      try {
        const wsHandle = await paseo.workspaces.create({
          source: { kind: "directory", path: resolvedProject },
          metadata: { [TASK_PARENT_META_KEY]: input.workspaceId },
        });
        return { directory: resolvedProject, workspaceId: wsHandle.id };
      } catch {
        return { directory: resolvedProject, workspaceId: null };
      }
    }

    const branchName = sanitizeBranchSlug(input.branchName || `wt-${Date.now().toString(36)}`);
    const wsHandle = await paseo.workspaces.create({
      source: {
        kind: "worktree",
        cwd: resolvedProject,
        ...(input.projectId ? { projectId: input.projectId } : {}),
        action: "branch-off",
        branchName,
        ...(input.baseBranch ? { baseBranch: input.baseBranch } : {}),
      },
      metadata: { [TASK_PARENT_META_KEY]: input.workspaceId },
    });
    const refreshed = (await wsHandle.refresh()) ?? wsHandle.current();
    const createdDir = refreshed?.workspaceDirectory || wsHandle.directory;
    if (!createdDir) {
      throw new Error("创建 Worktree 成功但未返回目录路径。");
    }
    await store.addPinned(input.workspaceId, createdDir);
    return { directory: createdDir, workspaceId: wsHandle.id };
  });

  server.handle(detachTargetRpc, async ({ workspaceId, directory }, { paseo }) => {
    await store.removePinned(workspaceId, directory);
    const resolved = path.resolve(directory);
    const workspacesRes = await paseo.workspaces.list().catch(() => ({ entries: [] }));
    const linked = workspacesRes.entries.find(
      (ws) =>
        ws.workspaceDirectory &&
        path.resolve(ws.workspaceDirectory) === resolved &&
        readTaskParentWorkspaceId(ws.metadata) === workspaceId,
    );
    if (linked) {
      await paseo.workspaces
        .ref(linked.id)
        .setMetadata({ [TASK_PARENT_META_KEY]: null })
        .catch(() => {});
    }
    return { ok: true };
  });

  server.handle(readDiffRpc, async ({ directory, filePath, status }) =>
    readGitDiff(directory, filePath, status),
  );
  server.handle(listDirectoryRpc, async ({ directory, relativePath }) =>
    listDirectoryEntries(directory, relativePath),
  );
  server.handle(readFileRpc, async ({ directory, relativePath }) =>
    readFilePreview(directory, relativePath),
  );

  // ─── Task Progress Map RPCs & Live Subscription ────────────────────────────
  server.handle(getPlanRpc, async ({ workspaceId }, { paseo }) => {
    const rootId = await resolveTaskRootWorkspaceId(paseo, workspaceId);
    const plan = await planStore.getPlan(rootId);
    return { plan };
  });

  server.handle(watchPlanSubscription, async ({ workspaceId }, { paseo, push, signal }) => {
    const rootId = await resolveTaskRootWorkspaceId(paseo, workspaceId);
    const initial = await planStore.getPlan(rootId);
    if (signal.aborted) return;
    await push({ plan: initial });
    const unsub = planStore.subscribe(rootId, (plan) => {
      if (!signal.aborted) {
        void push({ plan }).catch(() => {});
      }
    });
    await new Promise<void>((resolve) => {
      if (signal.aborted) {
        resolve();
        return;
      }
      signal.addEventListener("abort", () => resolve(), { once: true });
    });
    unsub();
  });

  server.handle(watchAllPlanSummariesSubscription, async (_input, { push, signal }) => {
    const pushLatest = async () => {
      if (signal.aborted) return;
      const summaries = await planStore.listPlanSummaries();
      if (!signal.aborted) {
        await push({ summaries }).catch(() => {});
      }
    };
    await pushLatest();
    const unsub = planStore.subscribeAll(() => {
      void pushLatest();
    });
    await new Promise<void>((resolve) => {
      if (signal.aborted) {
        resolve();
        return;
      }
      signal.addEventListener("abort", () => resolve(), { once: true });
    });
    unsub();
  });

  server.handle(focusDeliveryRpc, async ({ workspaceId, deliveryId }, { paseo }) => {
    const rootId = await resolveTaskRootWorkspaceId(paseo, workspaceId);
    return { plan: await planStore.focusDelivery(rootId, deliveryId) };
  });

  server.handle(upsertPlanNodesRpc, async ({ workspaceId, ...input }, { paseo }) => {
    const rootId = await resolveTaskRootWorkspaceId(paseo, workspaceId);
    return { plan: await planStore.upsertNodes(rootId, input) };
  });

  server.handle(toggleCriterionRpc, async ({ workspaceId, ...input }, { paseo }) => {
    const rootId = await resolveTaskRootWorkspaceId(paseo, workspaceId);
    return { plan: await planStore.toggleCriterion(rootId, input) };
  });

  server.handle(updateNodeStatusRpc, async ({ workspaceId, ...input }, { paseo }) => {
    const rootId = await resolveTaskRootWorkspaceId(paseo, workspaceId);
    return { plan: await planStore.updateNodeStatus(rootId, input) };
  });

  server.handle(
    reviewGoalRpc,
    async ({ workspaceId, ...input }, { paseo }) => {
      const rootId = await resolveTaskRootWorkspaceId(paseo, workspaceId);
      const images = !input.approved && input.images?.length ? input.images : undefined;
      let recipient: string | undefined;
      if (images) {
        const delivery = requireDelivery(await planStore.getPlan(rootId), input.deliveryId);
        const target = delivery.nodes.find((node) => node.id === input.nodeId && node.reviewId === input.reviewId);
        if (!target) throw new Error("提审版本已过期，请查看最新报告。");
        recipient = reviewRecipient(await listSecretaryAgents(paseo), rootId, target.reviewAgentId);
        if (!recipient) throw new Error("无法唯一确定提审的 Leader，暂未打回。请让对应对话重新提审。");
      }
      const plan = await planStore.reviewGoal(rootId, input);
      const delivery = requireDelivery(plan, input.deliveryId);
      let deliveryWarning: string | undefined;
      if (images && recipient) {
        const rejected = delivery.nodes.find((node) => node.id === input.nodeId)!;
        try {
          await paseo.agents.ref(recipient).send(buildReviewFeedbackMessage(delivery, rejected), { images });
        } catch {
          // The rejection is already committed. Retrying this RPC would replay a stale review.
          deliveryWarning = "已打回并保存图片，但未能确认 Leader 收到反馈。请检查对话，必要时复制节点中的意见和图片路径补发。";
        }
      }
      const goal = input.approved && delivery.nodes.find((node) =>
        node.id === input.nodeId && node.role === "goal" && node.status === "done"
      );
      if (goal) {
        void (async () => {
          const workspace = await paseo.workspaces.ref(rootId).refresh().catch(() => null);
          await memoryStore.recordTaskOutcome({
            workspaceId: rootId,
            title: workspace?.title?.trim() || delivery.title.trim() || workspace?.name || goal.title,
            project: workspace?.projectDisplayName,
            branch: goal.branch || workspace?.gitRuntime?.currentBranch,
            goalTitle: goal.title,
            summary: goal.report?.summary?.trim() || goal.verificationSummary,
            completedAt: goal.updatedAt,
          });
        })().catch(() => {});
      }
      await agendaStore.setReadMarker(rootId, new Date().toISOString()).catch(() => {});
      if (goal) await completeAgendaForVerifiedGoal(plan, workspaceId, rootId);
      return { plan, deliveryWarning };
    },
  );

  server.handle(readReportImageRpc, async ({ path: rawPath }) => {
    const absPath = path.resolve(rawPath.trim());
    const ext = path.extname(absPath).toLowerCase();
    const mimeByExt: Record<string, string> = {
      ".png": "image/png",
      ".jpg": "image/jpeg",
      ".jpeg": "image/jpeg",
      ".webp": "image/webp",
      ".gif": "image/gif",
    };
    const mime = mimeByExt[ext];
    if (!mime) {
      throw new Error(`不支持的图片格式：${ext || "(无扩展名)"}`);
    }
    const info = await stat(absPath);
    if (!info.isFile()) {
      throw new Error(`不是有效文件：${absPath}`);
    }
    if (info.size > 12 * 1024 * 1024) {
      throw new Error("图片超过 12MB 限制");
    }
    const buf = await readFile(absPath);
    return {
      dataUrl: `data:${mime};base64,${buf.toString("base64")}`,
      fileName: path.basename(absPath),
    };
  });

  server.handle(deletePlanNodeRpc, async ({ workspaceId, deliveryId, nodeId }, { paseo }) => {
    const rootId = await resolveTaskRootWorkspaceId(paseo, workspaceId);
    const plan = await planStore.removeNodes(rootId, [nodeId], deliveryId);
    return { plan };
  });

  // ─── Secretary Agenda & Inbox RPCs ────────────────────────────────────────
  server.handle(listAgendaRpc, async () => {
    await memoMigration;
    const agenda = await agendaStore.getAgenda();
    return { agenda };
  });

  server.handle(watchAgendaSubscription, async (_input, { push, signal }) => {
    await memoMigration;
    const initial = await agendaStore.getAgenda();
    if (signal.aborted) return;
    await push({ agenda: initial });
    const unsub = agendaStore.subscribe((agenda) => {
      if (!signal.aborted) {
        void push({ agenda }).catch(() => {});
      }
    });
    await new Promise<void>((resolve) => {
      if (signal.aborted) {
        resolve();
        return;
      }
      signal.addEventListener("abort", () => resolve(), { once: true });
    });
    unsub();
  });

  server.handle(upsertAgendaItemRpc, async (input) => {
    await memoMigration;
    return upsertAgendaItem(agendaStore, memoStore, input);
  });

  server.handle(deleteAgendaItemRpc, async ({ id }) => {
    await memoMigration;
    const agenda = await agendaStore.deleteItem(id);
    return { agenda };
  });

  server.handle(listMemoDocsRpc, async () => {
    await memoMigration;
    return { docs: await memoStore.listDocs() };
  });

  server.handle(getMemoDocRpc, async ({ id }) => {
    await memoMigration;
    return { doc: await memoStore.getDoc(id) };
  });

  server.handle(saveMemoDocRpc, async (input) => {
    await memoMigration;
    if (input.id && input.baseRevision) {
      return memoStore.replaceDoc({ ...input, id: input.id, baseRevision: input.baseRevision });
    }
    return { status: "saved" as const, doc: await memoStore.saveDoc(input) };
  });

  server.handle(saveMemoImageRpc, async (input) => memoStore.saveImage(input));

  server.handle(readMemoImageRpc, async ({ relativePath }) => memoStore.readImage(relativePath));

  server.handle(deleteMemoDocRpc, async ({ id }) => {
    await memoMigration;
    return { ok: await memoStore.deleteDoc(id) };
  });

  server.handle(promoteMemoTaskRpc, async (input) => {
    await memoMigration;
    return promoteMemoTask(agendaStore, memoStore, input);
  });

  server.handle(watchMemoDocsSubscription, async (_input, { push, signal }) => {
    await memoMigration;
    if (signal.aborted) return;
    let receivedUpdate = false;
    let pendingPush = Promise.resolve();
    const unsubscribe = memoStore.subscribe((docs) => {
      receivedUpdate = true;
      pendingPush = pendingPush.then(async () => {
        if (!signal.aborted) await push({ docs });
      }).catch(() => {});
    });
    try {
      const docs = await memoStore.listDocs();
      if (!receivedUpdate && !signal.aborted) {
        pendingPush = pendingPush.then(async () => {
          if (!signal.aborted) await push({ docs });
        });
        await pendingPush;
      }
      await new Promise<void>((resolve) => {
        if (signal.aborted) resolve();
        else signal.addEventListener("abort", () => resolve(), { once: true });
      });
    } finally {
      unsubscribe();
    }
  });

  server.handle(replyToLeaderRpc, async ({ agentId, workspaceId, message }, { paseo }) => {
    await paseo.agents.ref(agentId).send(message);
    if (workspaceId) {
      await agendaStore.setReadMarker(workspaceId, new Date().toISOString()).catch(() => {});
    }
    return { ok: true };
  });

  server.handle(markInboxReadRpc, async ({ workspaceId, read, markerAt }) => {
    await agendaStore.setReadMarker(
      workspaceId,
      read ? markerAt?.trim() || new Date().toISOString() : null,
    );
    return { ok: true };
  });

  server.handle(clearReadInboxRpc, async ({ workspaceIds }, { paseo }) => {
    let targetIds = workspaceIds ?? [];
    if (targetIds.length === 0) {
      const inbox = await collectSecretaryInbox(paseo);
      targetIds = inbox.items.filter((i) => !i.unread).map((i) => i.workspaceId);
    }
    const clearedCount = await agendaStore.clearReadFeedAndReceipts(targetIds);
    return { clearedCount };
  });

  const collectSecretaryInbox = async (paseo: Parameters<Parameters<typeof server.handle>[1]>[1]["paseo"]) => {
    const [workspaces, agents, summaries, readMarkers, savedFeed] = await Promise.all([
      listSecretaryWorkspaces(paseo).catch(() => []),
      listSecretaryAgents(paseo).catch(() => []),
      planStore.listPlanSummaries(),
      agendaStore.getReadMarkers(),
      agendaStore.getSavedFeedItems(),
    ]);

    const summaryByRoot = new Map(summaries.map((s) => [s.taskRootWorkspaceId, s]));

    const leaderByWs = selectSecretaryLeaders(agents);

    // Resolve each workspace -> its task root workspace ID (so child worktree workers roll up to the root task)
    const wsById = new Map(workspaces.map((w) => [w.id, w]));
    const resolveRootId = (wsId: string): string => {
      let cur = wsId;
      const seen = new Set<string>();
      while (cur && !seen.has(cur)) {
        seen.add(cur);
        const w = wsById.get(cur);
        const parent = w?.parentWorkspaceId || readTaskParentWorkspaceId(w?.metadata);
        if (!parent || !wsById.has(parent)) break;
        cur = parent;
      }
      return cur;
    };

    // Track child workspace status for task families that have no known Agents yet.
    const runningChildWsByRoot = new Map<string, string | null>();
    for (const w of workspaces) {
      if (w.background) continue;
      const rootId = resolveRootId(w.id);
      if (rootId !== w.id && w.status === "running") {
        const startedAt = w.statusEnteredAt;
        const earliest = runningChildWsByRoot.get(rootId);
        if (!earliest || (startedAt && startedAt < earliest)) {
          runningChildWsByRoot.set(rootId, startedAt);
        }
      }
    }

    const rootsWithFamilyAgents = new Set<string>();
    const runningWorkersByRoot = new Map<
      string,
      (typeof agents)[number][]
    >();
    for (const a of agents) {
      if (a.background || !a.workspaceId) continue;
      if (a.labels?.[SECRETARY_ROLE_LABEL] === SECRETARY_ROLE_VALUE) continue;
      const rootId = resolveRootId(a.workspaceId);
      rootsWithFamilyAgents.add(rootId);
      if (!isTaskAgentRunning(a.status)) continue;
      const rootLeader = leaderByWs.get(rootId);
      if (rootLeader && rootLeader.id === a.id) continue;
      const list = runningWorkersByRoot.get(rootId) ?? [];
      list.push(a);
      runningWorkersByRoot.set(rootId, list);
    }

    const rootWorkspaces = workspaces.filter(isActiveSecretaryWorkspace);
    const activeWsById = new Map(rootWorkspaces.map((ws) => [ws.id, ws]));
    const rosterById = new Map<string, LeaderRosterEntry>();
    const planReads = new Map<string, ReturnType<typeof planStore.getPlan>>();
    function getActivePlan(workspaceId: string) {
      const existing = planReads.get(workspaceId);
      if (existing) return existing;
      const pending = planStore.getPlan(workspaceId);
      planReads.set(workspaceId, pending);
      return pending;
    }

    let runningCount = 0;
    const runningCandidateWorkspaces: {
      ws: (typeof rootWorkspaces)[number];
      leader: (typeof agents)[number] | null;
      leaderRunning: boolean;
      runningWorkers: (typeof agents)[number][];
    }[] = [];
    const candidates: {
      ws: (typeof rootWorkspaces)[number];
      kind: SecretaryInboxKind;
      priority: number;
      leader: (typeof agents)[number] | null;
      summary: (typeof summaries)[number] | undefined;
      isRunning: boolean;
    }[] = [];

    for (const ws of rootWorkspaces) {
      const summary = summaryByRoot.get(ws.id);
      const leader = leaderByWs.get(ws.id) ?? null;
      const rawStatus = ws.status;
      const leaderRunning = isTaskAgentRunning(leader?.status);
      const runningWorkers = runningWorkersByRoot.get(ws.id) ?? [];
      const childWsRunning = runningChildWsByRoot.has(ws.id);
      const hasFamilyAgents = rootsWithFamilyAgents.has(ws.id);
      const runningAgentCount = Number(leaderRunning) + runningWorkers.length;
      const isRunning = resolveTaskRunningState({
        rawStatus,
        childWsRunning,
        hasFamilyAgents,
        runningAgentCount,
      });
      if (isRunning) {
        runningCount++;
        runningCandidateWorkspaces.push({ ws, leader, leaderRunning, runningWorkers });
      }

      const liveState = resolveTaskLiveState({ rawStatus, leader, isRunning, summary });
      rosterById.set(ws.id, {
        workspaceId: ws.id,
        workspaceTitle: ws.title?.trim() || ws.name || ws.projectDisplayName,
        liveState,
        runningAgentCount: hasFamilyAgents ? runningAgentCount : Number(isRunning),
        runningWorkerCount: runningWorkers.length,
        activityLabel: null,
        startedAt: null,
        plan: null,
        done: summary?.done ?? 0,
        total: summary?.total ?? 0,
        updatedAt: leader?.updatedAt ?? ws.activityAt ?? ws.createdAt ?? null,
      });

      if (liveState !== "running" && liveState !== "idle") {
        candidates.push({
          ws,
          kind: liveState,
          priority: LEADER_ROSTER_PRIORITY[liveState],
          leader,
          summary,
          isRunning,
        });
      }
    }

    const runningLeaders: RunningLeader[] = await Promise.all(
      runningCandidateWorkspaces.map(async ({ ws, leader, leaderRunning, runningWorkers }) => {
        const primaryWorker =
          runningWorkers.length > 0
            ? [...runningWorkers].sort((a, b) =>
                (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""),
              )[0]
            : null;
        const trackedAgent = leaderRunning ? leader : primaryWorker;
        let activityLabel = !leaderRunning && (runningWorkers.length > 0 || ws.status !== "running")
          ? "Worker 执行中"
          : "执行中";
        if (trackedAgent) {
          try {
            const tl = await paseo.agents
              .ref(trackedAgent.id)
              .timeline.refetch({ direction: "tail", limit: 3 });
            const entries = (tl as { entries?: readonly { item?: unknown }[] })?.entries ?? [];
            const described = describeRunningActivity(entries, false);
            activityLabel = leaderRunning ? described : `Worker · ${described}`;
          } catch {
            // Fallback to generic label
          }
        }
        const activeTurn = (trackedAgent as { activeTurn?: { startedAt?: string | null } | null } | null)
          ?.activeTurn;
        const lastUserAt = (trackedAgent as { lastUserMessageAt?: string | null } | null)
          ?.lastUserMessageAt;
        return {
          workspaceId: ws.id,
          workspaceTitle: ws.title?.trim() || ws.name || ws.projectDisplayName,
          agentId: leader?.id ?? trackedAgent?.id ?? ws.id,
          activityLabel,
          startedAt: trackedAgent
            ? activeTurn?.startedAt ?? lastUserAt ?? null
            : (ws.status === "running" ? ws.statusEnteredAt : runningChildWsByRoot.get(ws.id)) ?? null,
        };
      }),
    );

    candidates.sort((a, b) => {
      if (a.priority !== b.priority) return a.priority - b.priority;
      const aTime = a.leader?.updatedAt ?? a.ws.createdAt ?? "";
      const bTime = b.leader?.updatedAt ?? b.ws.createdAt ?? "";
      return bTime.localeCompare(aTime);
    });

    const items: SecretaryInboxItem[] = await Promise.all(
      candidates.map(async ({ ws, kind, leader, summary, isRunning }) => {
        let goalNodeId: string | null = null;
        let goalTitle: string | null = summary?.goalTitle ?? null;
        let reportSummary: string | null = null;
        let reportScreenshots: ReportScreenshot[] = [];
        let fullPlan: Awaited<ReturnType<typeof planStore.getPlan>> | null = null;

        if ((summary && summary.total > 0) || kind === "pending_review") {
          const loaded = await getActivePlan(ws.id);
          if (loaded.deliveries.length > 0) {
            fullPlan = loaded;
            const focusedGoal = loaded.nodes.find((node) => node.role === "goal");
            const goalNode = kind === "pending_review" && focusedGoal?.status !== "pending_review"
              ? loaded.deliveries
                  .map(({ nodes }) => nodes.find((node) => node.role === "goal"))
                  .find((node) => node?.status === "pending_review")
              : focusedGoal;
            if (goalNode) {
              goalNodeId = goalNode.id;
              goalTitle = goalNode.title;
              if (kind === "pending_review") {
                reportSummary =
                  goalNode.report?.summary?.trim() || goalNode.verificationSummary?.trim() || null;
                reportScreenshots = goalNode.report?.screenshots ?? [];
              }
            }
          }
        }

        let lastLeaderMessage: string | null = null;
        let lastAssistantTimestamp: string | null = null;
        let lastUserMessage: string | null = null;
        if (leader) {
          try {
            const tl = await paseo.agents
              .ref(leader.id)
              .timeline.refetch({ direction: "tail", limit: 6, wholeTurns: true });
            const entries = (tl as { entries?: readonly { item?: unknown }[] })?.entries ?? [];
            for (let i = entries.length - 1; i >= 0; i--) {
              const message = readTimelineMessage(entries[i]);
              if (!message) continue;
              const { text, role, timestamp } = message;
              if (!lastLeaderMessage && role === "assistant") {
                lastLeaderMessage = text.length > 16000 ? `${text.slice(0, 16000)}…` : text;
                lastAssistantTimestamp = timestamp;
              } else if (!lastUserMessage && role === "user") {
                lastUserMessage = text.length > 260 ? `${text.slice(0, 260)}…` : text;
              }
              if (lastLeaderMessage && lastUserMessage) break;
            }
          } catch {
            // Timeline may be unavailable
          }
        }

        // Ironclad Rule: NEVER use leader.updatedAt (which ticks on every tool call while running).
        // Use actual assistant reply / attention timestamp, and while running NEVER show as unread.
        const attentionTs =
          (leader as { attentionTimestamp?: string | null } | null)?.attentionTimestamp ?? null;
        const messageAt =
          lastAssistantTimestamp ?? attentionTs ?? savedFeed[ws.id]?.updatedAt ?? ws.createdAt ?? null;
        const lastUserAt =
          (leader as { lastUserMessageAt?: string | null } | null)?.lastUserMessageAt ?? null;
        const storedReadAt = readMarkers[ws.id] ?? null;
        const repliedAfterMessage = Boolean(
          lastUserAt && messageAt && lastUserAt >= messageAt,
        );
        const effectiveReadAt =
          repliedAfterMessage && (!storedReadAt || lastUserAt! > storedReadAt)
            ? lastUserAt
            : storedReadAt;
        if (repliedAfterMessage && effectiveReadAt && effectiveReadAt !== storedReadAt) {
          void agendaStore.setReadMarker(ws.id, effectiveReadAt).catch(() => {});
        }
        const unread = isRunning
          ? false
          : !effectiveReadAt || (messageAt !== null && messageAt > effectiveReadAt);

        return {
          workspaceId: ws.id,
          hostId: null,
          workspaceTitle: ws.title?.trim() || ws.name || ws.projectDisplayName,
          projectDisplayName: ws.projectDisplayName,
          branch: (ws as { branch?: string | null }).branch ?? null,
          kind,
          agentId: leader?.id ?? null,
          goalNodeId,
          goalTitle,
          planProgress:
            summary && summary.total > 0 ? `${summary.done}/${summary.total}` : null,
          plan: fullPlan,
          lastUserMessage,
          lastLeaderMessage,
          lastLeaderMessageAt: lastAssistantTimestamp,
          reportSummary,
          reportScreenshots,
          updatedAt: messageAt,
          unread,
        };
      }),
    );

    // Filter out already-read live items that were explicitly cleared by the user
    // (i.e. not unread and not present in savedFeed). Newer messages (unread=true) always enter.
    const visibleLiveItems = items.filter(
      (it) => it.unread || Object.prototype.hasOwnProperty.call(savedFeed, it.workspaceId),
    );

    // Persist newly observed live Leader notifications so refreshing or Leader status
    // transitions (attention -> running -> idle) never lose the message from the feed.
    if (visibleLiveItems.length > 0) {
      await agendaStore.saveFeedItems(visibleLiveItems).catch(() => {});
    }

    const liveIds = new Set(visibleLiveItems.map((it) => it.workspaceId));
    const mergedItems: SecretaryInboxItem[] = [...visibleLiveItems];

    for (const archived of Object.values(savedFeed)) {
      if (liveIds.has(archived.workspaceId)) continue;
      const ws = activeWsById.get(archived.workspaceId);
      if (!ws) continue;
      const leader = leaderByWs.get(ws.id) ?? null;
      const summary = summaryByRoot.get(ws.id);
      const lastUserAt =
        (leader as { lastUserMessageAt?: string | null } | null)?.lastUserMessageAt ?? null;
      const storedReadAt = readMarkers[ws.id] ?? null;
      const updatedAt = archived.updatedAt;
      const repliedInWorkspace = Boolean(
        lastUserAt && updatedAt && lastUserAt >= updatedAt,
      );
      const effectiveReadAt =
        repliedInWorkspace && (!storedReadAt || lastUserAt! > storedReadAt)
          ? lastUserAt
          : storedReadAt;
      if (repliedInWorkspace && effectiveReadAt && effectiveReadAt !== storedReadAt) {
        void agendaStore.setReadMarker(ws.id, effectiveReadAt).catch(() => {});
      }
      const isArchivedRunning =
        ws.status === "running" ||
        leader?.status === "running" ||
        leader?.status === "initializing";
      const unread = isArchivedRunning
        ? false
        : !effectiveReadAt || (updatedAt !== null && updatedAt > effectiveReadAt);
      const livePlan =
        summary && summary.total > 0 ? await getActivePlan(ws.id).catch(() => null) : null;
      mergedItems.push({
        ...archived,
        workspaceTitle: ws.title?.trim() || ws.name || ws.projectDisplayName,
        agentId: leader?.id ?? archived.agentId,
        planProgress:
          summary && summary.total > 0 ? `${summary.done}/${summary.total}` : archived.planProgress,
        plan: livePlan && livePlan.nodes.length > 0 ? livePlan : archived.plan ?? null,
        unread,
      });
    }

    const runningWsSet = new Set(runningLeaders.map((r) => r.workspaceId));
    const runningById = new Map(runningLeaders.map((r) => [r.workspaceId, r]));
    const leaderRoster = await Promise.all(
      Array.from(rosterById.values(), async (entry) => {
        const running = entry.liveState === "running" ? runningById.get(entry.workspaceId) : undefined;
        const plan = summaryByRoot.has(entry.workspaceId) ? await getActivePlan(entry.workspaceId) : null;
        const updatedAt = plan && (!entry.updatedAt || plan.updatedAt > entry.updatedAt)
          ? plan.updatedAt
          : entry.updatedAt;
        return {
          ...entry,
          activityLabel: running?.activityLabel ?? null,
          startedAt: running?.startedAt ?? null,
          plan: plan?.deliveries.length ? plan : null,
          updatedAt,
        };
      }),
    );
    leaderRoster.sort((a, b) =>
      LEADER_ROSTER_PRIORITY[a.liveState] - LEADER_ROSTER_PRIORITY[b.liveState] ||
      (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""),
    );
    const mentionableLeaders = rootWorkspaces
      .map((ws) => {
        const leader = leaderByWs.get(ws.id);
        if (!leader) return null;
        return {
          workspaceId: ws.id,
          workspaceTitle: ws.title?.trim() || ws.name || ws.projectDisplayName,
          agentId: leader.id,
          running: runningWsSet.has(ws.id),
          updatedAt: leader.updatedAt ?? ws.createdAt ?? "",
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null)
      .sort((a, b) => {
        if (a.running !== b.running) return a.running ? -1 : 1;
        return b.updatedAt.localeCompare(a.updatedAt);
      })
      .map(({ updatedAt: _u, ...rest }) => rest);

    return { items: mergedItems, runningCount, runningLeaders, leaderRoster, mentionableLeaders };
  };

  server.handle(listSecretaryInboxRpc, async (_input, { paseo }) => {
    const res = await collectSecretaryInbox(paseo);
    return { items: res.items, runningCount: res.runningCount };
  });

  server.handle(getSecretaryFeedRpc, async (_input, { paseo }) => {
    const [inboxRes, secAgent, receipts, jevStatus] = await Promise.all([
      collectSecretaryInbox(paseo),
      findSecretaryAgent(paseo),
      agendaStore.getReceipts(),
      jevRouter.getStatus(),
    ]);

    const secretaryMessages: SecretaryChatMessage[] = [];
    let secretaryStatus: "not_started" | "idle" | "running" | "error" = "not_started";
    let secretaryActivityLabel: string | null = null;
    if (secAgent) {
      secretaryStatus =
        secAgent.status === "running" || secAgent.status === "initializing"
          ? "running"
          : secAgent.status === "error"
            ? "error"
            : "idle";
      try {
        const tl = await paseo.agents
          .ref(secAgent.id)
          .timeline.refetch({ direction: "tail", limit: 30, wholeTurns: true });
        const entries =
          (tl as { entries?: readonly { seq?: number; timestamp?: string; item?: unknown }[] })
            ?.entries ?? [];
        if (secretaryStatus === "running") {
          secretaryActivityLabel = describeRunningActivity(entries, true);
        }
        for (let i = 0; i < entries.length; i++) {
          const entry = entries[i];
          const message = readTimelineMessage(entry);
          if (!message) continue;
          const { role, text, timestamp } = message;
          secretaryMessages.push({
            id: `sec_${role === "user" ? "u" : "a"}_${entry?.seq ?? i}`,
            role,
            text: role === "assistant" && text.length > 16000 ? `${text.slice(0, 16000)}…` : text,
            timestamp,
          });
        }
      } catch {
        // Ignore timeline errors
      }
    }

    return {
      inboxItems: inboxRes.items,
      secretaryMessages,
      secretaryAgentId: secAgent?.id ?? null,
      secretaryStatus,
      secretaryActivityLabel,
      receipts,
      runningLeaders: inboxRes.runningLeaders,
      leaderRoster: inboxRes.leaderRoster,
      mentionableLeaders: inboxRes.mentionableLeaders,
      runningCount: inboxRes.runningCount,
      jevStatus,
    };
  });

  server.handle(sendSecretaryMessageRpc, async ({ message, images, explicitTarget, forceSecretary }, { paseo }) => {
    const cleanImages = images && images.length > 0 ? images : undefined;
    const effectiveText = message.trim() || (cleanImages ? "[图片]" : "");
    if (!effectiveText) {
      throw new Error("消息不能为空");
    }

    // Layer 0: Explicit force-secretary (e.g., Jev correction button "改发给秘书")
    if (forceSecretary) {
      const secId = await ensureSecretaryAgent(paseo);
      const sessionMode = await getSavedSecretaryModeId();
      await paseo.agents.ref(secId).send(effectiveText, {
        ...(sessionMode ? { sessionMode } : {}),
        ...(cleanImages ? { images: cleanImages } : {}),
      });
      return {
        routedTo: "secretary" as const,
        via: "quote" as const,
        targetWorkspaceId: null,
        targetTitle: null,
        secretaryAgentId: secId,
        confidence: 1,
        latencyMs: 0,
        jevError: null,
      };
    }

    // Layer 1: Explicit @mention / quote-reply (0ms, zero model calls)
    if (explicitTarget) {
      await paseo.agents.ref(explicitTarget.agentId).send(effectiveText, {
        ...(cleanImages ? { images: cleanImages } : {}),
      });
      await agendaStore
        .setReadMarker(explicitTarget.workspaceId, new Date().toISOString())
        .catch(() => {});
      await agendaStore
        .appendReceipt({
          text: cleanImages
            ? `${effectiveText}${effectiveText === "[图片]" ? "" : ` [${cleanImages.length} 张图片]`}`
            : effectiveText,
          targetWorkspaceId: explicitTarget.workspaceId,
          targetTitle: explicitTarget.workspaceTitle,
          via: "quote",
          confidence: 1,
          latencyMs: 0,
        })
        .catch(() => {});
      return {
        routedTo: "leader" as const,
        via: "quote" as const,
        targetWorkspaceId: explicitTarget.workspaceId,
        targetTitle: explicitTarget.workspaceTitle,
        secretaryAgentId: null,
        confidence: 1,
        latencyMs: 0,
        jevError: null,
      };
    }

    // Layer 2: Jev System One policy router — ONLY run when there are visible UNREAD Leader cards on screen.
    // If no unread Leader cards exist, skip Jev completely (0ms) and route directly to Secretary Agent.
    const inboxRes = await collectSecretaryInbox(paseo);
    const routeCandidates = inboxRes.items
      .filter((it): it is SecretaryInboxItem & { agentId: string } => it.unread && Boolean(it.agentId))
      .map((it) => ({
        workspaceId: it.workspaceId,
        agentId: it.agentId,
        workspaceTitle: it.workspaceTitle,
        goalTitle: it.goalTitle,
        branch: it.branch,
        kind: it.kind,
        unread: it.unread,
        snippet:
          it.reportSummary || it.lastLeaderMessage || it.goalTitle || it.workspaceTitle,
      }));

    const decision = await jevRouter.routeMessage(effectiveText, routeCandidates);
    if (decision.target === "leader") {
      await paseo.agents.ref(decision.agentId).send(effectiveText, {
        ...(cleanImages ? { images: cleanImages } : {}),
      });
      await agendaStore
        .setReadMarker(decision.workspaceId, new Date().toISOString())
        .catch(() => {});
      await agendaStore
        .appendReceipt({
          text: cleanImages
            ? `${effectiveText}${effectiveText === "[图片]" ? "" : ` [${cleanImages.length} 张图片]`}`
            : effectiveText,
          targetWorkspaceId: decision.workspaceId,
          targetTitle: decision.workspaceTitle,
          via: "jev",
          confidence: decision.confidence,
          latencyMs: decision.latencyMs,
        })
        .catch(() => {});
      return {
        routedTo: "leader" as const,
        via: "jev" as const,
        targetWorkspaceId: decision.workspaceId,
        targetTitle: decision.workspaceTitle,
        secretaryAgentId: null,
        confidence: decision.confidence,
        latencyMs: decision.latencyMs,
        jevError: null,
      };
    }

    // Layer 3: Dedicated hidden Secretary Agent
    const secId = await ensureSecretaryAgent(paseo);
    const sessionMode = await getSavedSecretaryModeId();
    await paseo.agents.ref(secId).send(effectiveText, {
      ...(sessionMode ? { sessionMode } : {}),
      ...(cleanImages ? { images: cleanImages } : {}),
    });
    return {
      routedTo: "secretary" as const,
      via: decision.via,
      targetWorkspaceId: null,
      targetTitle: null,
      secretaryAgentId: secId,
      confidence: decision.confidence,
      latencyMs: decision.latencyMs,
      jevError: decision.error ?? null,
    };
  });

  server.handle(updateJevConfigRpc, async (input) => {
    const jevStatus = await jevRouter.saveConfig(input);
    return { jevStatus };
  });

  server.handle(getSecretaryModelCatalogRpc, async (_input, { paseo }) => {
    return getSecretaryModelCatalog(paseo);
  });

  server.handle(updateSecretaryModelRpc, async (input, { paseo }) => {
    return updateSecretaryModel(paseo, input);
  });

  // ─── Inject Tools & Protocol: Secretary vs Leader Sessions ───────────────
  const removeOpenHook = server.addHook("agent.open.before", async ({ request }, { paseo }) => {
    const dreamToken = request.labels[MEMORY_DREAM_LABEL];
    if (dreamToken) {
      if (!request.background || request.purpose !== "interactive") return;
      const tools = memoryDream.toolsFor(dreamToken, request.agentId);
      if (!tools.length) return;
      const existingNames = new Set(request.tools.map((tool) => tool.name));
      const additions = [...memoryLookupTools, ...tools].filter((tool) => !existingNames.has(tool.name));
      return {
        ...request,
        tools: [...request.tools, ...additions],
      };
    }
    scheduledPaseo = paseo;

    // 0) Dedicated Secretary Agent (background, labeled paseo.role=secretary)
    if (request.labels?.[SECRETARY_ROLE_LABEL] === SECRETARY_ROLE_VALUE) {
      const existingNames = new Set(request.tools.map((t) => t.name));
      const additions = secretaryTools.filter((t) => !existingNames.has(t.name));
      const promptVersion = request.labels[SECRETARY_SAVED_PROMPT_LABEL];
      const needsDispatchGuidance = promptVersion === "true";
      const needsTaskContextGuidance = needsDispatchGuidance || promptVersion === "2";
      const hasLegacyPrompt = needsTaskContextGuidance || promptVersion === "3";
      const needsLeaderMessageGuidance = hasLegacyPrompt || promptVersion === "4";
      const savedPrompt = needsLeaderMessageGuidance || promptVersion === SECRETARY_SAVED_PROMPT_VERSION;
      return {
        ...request,
        tools: [...request.tools, ...additions],
        appendSystemPrompt: [
          ...(request.appendSystemPrompt ?? []),
          // A reload may replay the original "create" request for a live session.
          ...(needsDispatchGuidance ? [SECRETARY_DISPATCH_GUIDANCE] : []),
          ...(needsTaskContextGuidance ? [SECRETARY_TASK_CONTEXT_GUIDANCE] : []),
          ...(hasLegacyPrompt ? [SECRETARY_MEMORY_READ_GUIDANCE] : []),
          ...(needsLeaderMessageGuidance ? [SECRETARY_LEADER_MESSAGE_GUIDANCE] : []),
          ...(!savedPrompt ? [buildSecretarySystemPrompt()] : []),
        ],
      };
    }

    // 1) Must be a foreground interactive session bound to a workspace
    if (request.purpose !== "interactive" || request.background || !request.workspaceId) {
      return;
    }
    // 2) Exclude any child agent / Worker spawned by a parent agent
    if (request.labels["paseo.parent-agent-id"]) {
      return;
    }
    // 3) Exclude any agent running inside a child worktree / sub-workspace of a task
    const workspacesRes = await paseo.workspaces.list().catch(() => ({ entries: [] }));
    const currentWs = workspacesRes.entries.find((ws) => ws.id === request.workspaceId)
      ?? await paseo.workspaces.ref(request.workspaceId).refresh().catch(() => null);
    if (
      currentWs &&
      (currentWs.parentWorkspaceId || readTaskParentWorkspaceId(currentWs.metadata))
    ) {
      return;
    }

    const cfgRes = await paseo.config.get().catch(() => null);
    const officialProfiles: readonly OfficialAgentProfile[] = Array.isArray(
      (cfgRes?.config as { agentProfiles?: unknown } | undefined)?.agentProfiles,
    )
      ? ((cfgRes!.config as { agentProfiles: OfficialAgentProfile[] }).agentProfiles)
      : [];
    const dynamicPrompt = buildLeaderSystemPrompt(officialProfiles);

    const existingNames = new Set(request.tools.map((t) => t.name));
    const leaderTools = currentWs && isSecretaryRootWorkspace(currentWs)
      ? [...planTools, leaderMessageSecretaryTool]
      : planTools;
    const additions = leaderTools.filter((t) => !existingNames.has(t.name));
    return {
      ...request,
      tools: [...request.tools, ...additions],
      appendSystemPrompt: [
        ...(request.appendSystemPrompt ?? []),
        dynamicPrompt,
      ],
    };
  });

  return async () => {
    stopped = true;
    clearTimeout(dreamStartup);
    clearInterval(dreamInterval);
    clearInterval(taskSyncInterval);
    await memoryDream.close();
    await Promise.all(ticks.values());
    removeOpenHook();
  };
}
