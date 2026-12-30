import { officeTeamRpc, officeTeamsRpc } from "./shared/office-teams";
import { officeTeam, officeTeams } from "./server/office-teams";
import { officeVoice } from "./server/office-voice";
import { officeVoiceRpc } from "./shared/office-voice";
import { officeVoiceSettings } from "./shared/office-voice-settings";
import { Office } from "./server/office";
import { sharedOfficeMedia } from "./server/office-media";
import { officeMediaRpc, officeMediaChunkRpc } from "./shared/office-media";
import { createOfficeStreamHandler } from "./server/office-stream";
import { officeGetRpc, officeSendRpc, officeSendNowRpc, officeStopRpc, officeRecoverRpc, officeDismissFailedRpc } from "./shared/office";
import { officeStreamSubscription } from "./shared/office-stream";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import type { PaseoApi } from "@getpaseo/client";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { KnowledgeSchedule } from "./server/memory-knowledge-schedule";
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
import { OfficeAcceptance } from "./server/office-acceptance";
import { officeAcceptanceListRpc, officeAcceptancePreviewRpc, officeAcceptanceCommitRpc } from "./shared/office-acceptance";
import { RouteStore } from "./server/route-store";
import { digestOpenThings, getLeaderOverviewRpc } from "./shared/overview-contracts";
import {
  recordTaskMapDigestSent,
  taskMapAttachmentForNextMessage,
  taskMapAttachmentForRelay,
} from "./server/task-map-attachment";
import { backfillTaskMapLeaders, isLeaderWorkspace, syncTaskMapMetadata } from "./server/task-map-leader";
import { taskMapDigestRpc, taskMapDigestSentRpc, taskMapSearchRpc } from "./shared/task-map-contracts";
import { AgendaStore } from "./server/agenda-store";
import { MemoDocStore, promoteMemoTask, syncMemoChecklist, upsertAgendaItem } from "./server/memo-store";
import { browseMemoryRpc } from "./shared/project-memory";
import { createMemoryBrowser } from "./server/browse-memory";
import { isDreamScheduleDue, MemoryStore } from "./server/memory-store";
import { MEMORY_DREAM_LABEL, MemoryDream, protectKnowledgeTool } from "./server/memory-dream";
import { watchdogInterval } from "./server/secretary-watchdog";
import { leaderAlarmWorkspace, leaderFollowupService } from "./server/leader-followup-paseo";
import { secretaryPlansRpc } from "./shared/secretary-plans";
import { secretaryFollowupService } from "./server/secretary-followup-paseo";
import { connectLocalDreamPaseo } from "./server/local-dream-paseo";
import { questionsByWorkspace, respondToQuestion } from "./server/secretary-questions";
import { runReflow, TaskReflow } from "./server/task-reflow";
import { readLeaderTurn, readTimelineMessage, readTimelineType, type LeaderTurnBlock } from "./server/timeline-utils";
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
  createSecretaryMemoryTools,
  ensureSecretaryAgent,
  findSecretaryAgent,
  getSavedSecretaryModeId,
  getSecretaryModelCatalog,
  handoffSecretarySession,
  SECRETARY_DISPATCH_GUIDANCE,
  SECRETARY_FOLLOWUP_GUIDANCE,
  SECRETARY_LEADER_MESSAGE_GUIDANCE,
  SECRETARY_MEMORY_READ_GUIDANCE,
  SECRETARY_SAVED_PROMPT_LABEL,
  SECRETARY_SAVED_PROMPT_VERSION,
  SECRETARY_TASK_CONTEXT_GUIDANCE,
  SECRETARY_TASK_SCOPE_GUIDANCE,
  SECRETARY_TODO_DOC_GUIDANCE,
  updateSecretaryModel,
} from "./server/secretary-agent";
import {
  buildLeaderSystemPrompt,
  createPlanAgentTools,
  leaderMessageSecretaryTool,
  resolveTaskRootWorkspaceId,
} from "./server/plan-agent-tools";
import {
  getPlanRpc,
  readReportImageRpc,
  type ReportScreenshot,
  watchAllPlanSummariesSubscription,
  watchPlanSubscription,
} from "./shared/plan-contracts";
import {
  closeThingRpc,
  focusThingRpc,
  getRouteRpc,
  requireThing,
  reviewThingRpc,
  toggleStepCriterionRpc,
  watchRouteSubscription,
} from "./shared/route-contracts";
import { projectRouteBook } from "./shared/route-projection";
import {
  clearReadInboxRpc,
  deleteAgendaItemRpc,
  deleteMemoDocRpc,
  getMemoDocRpc,
  getSecretaryFeedRpc,
  getSecretaryModelCatalogRpc,
  isTaskAgentRunning,
  leaderMessageUnread,
  listAgendaRpc,
  listMemoDocsRpc,
  listSecretaryInboxRpc,
  markInboxReadRpc,
  promoteMemoTaskRpc,
  readMemoImageRpc,
  replyToLeaderRpc,
  respondSecretaryQuestionRpc,
  watchSecretaryQuestions,
  resolveTaskLiveState,
  resolveTaskRunningState,
  SECRETARY_ROLE_LABEL,
  SECRETARY_ROLE_VALUE,
  type LeaderRosterEntry,
  pendingWorkspaceIds,
  taskStatePriority,
  reconcileTaskState,
  getSecretaryTaskStatesRpc,
  compareLeaderRosterEntries,
  readTaskBucketFromMetadata,
  getTodoDocRpc,
  handoffSecretarySessionRpc,
  type RunningLeader,
  saveMemoDocRpc,
  saveMemoImageRpc,
  saveTodoDocRpc,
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
  updateSecretaryModelRpc,
  upsertAgendaItemRpc,
  watchAgendaSubscription,
  watchMemoDocsSubscription,
  watchTodoDocSubscription,
} from "./shared/secretary-contracts";

const store = new PinnedTargetStore();
const planStore = new RouteStore();
const agendaStore = new AgendaStore();
const memoStore = new MemoDocStore();
const memoryDir = path.join(os.homedir(), ".paseo", "plugin-data", "paseo-task-view", "memory");
const memoryStore = new MemoryStore({ dir: memoryDir });
const memoMigration = memoStore.migrateLegacyMemos(agendaStore).catch(() => {});
// Jev auto-routing is retired; the feed keeps a fixed "off" status for contract compatibility.
const JEV_DISABLED_STATUS = {
  configured: false,
  endpoint: "",
  model: "",
  lastStatus: "untested" as const,
  lastLatencyMs: null,
  lastError: null,
};
const taskReflow = new TaskReflow();
const secretaryTools = createSecretaryAgentTools(agendaStore, planStore, memoStore, memoryStore, taskReflow)
  .map(protectKnowledgeTool);
const memoryLookupTools = createSecretaryMemoryTools(memoryStore).filter(({ name }) =>
  name === "secretary_memory_list" || name === "secretary_memory_read"
);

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
        if (name.includes("todo") || name.includes("agenda")) return "正在更新待办…";
        if (name.includes("memo")) return "正在更新随记…";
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

export default function contribute(server: PluginServerContext) {
  server.registerSettings?.(officeVoiceSettings);
  let scheduledPaseo: PaseoApi | undefined;
  const leaderAlarms = leaderFollowupService(() => scheduledPaseo, planStore);
  const followups = secretaryFollowupService(() => scheduledPaseo, planStore, Date.now, undefined, leaderAlarms.coverage,
    report => { void office.syncReports(report); });
  const watchdog = setInterval(followups.checkWatchdog, watchdogInterval);
  watchdog.unref();
  function restoreLeaderAlarms() {
    void leaderAlarms.tick().catch(() => {
      if (stopped) return;
      console.warn("Leader 闹钟恢复失败，稍后重试");
      followupStartup = setTimeout(restoreLeaderAlarms, 60_000);
      followupStartup.unref();
    });
  }
  let followupStartup = setTimeout(() => {
    void followups.tick();
    restoreLeaderAlarms();
  }, 5_000);
  followupStartup.unref();
  server.handle(secretaryPlansRpc, followups.listPlans);
  server.handle(officeVoiceRpc, officeVoice);
  server.handle(officeMediaRpc, ({ id }) => sharedOfficeMedia.read(id));
  server.handle(officeMediaChunkRpc, ({ id, offset, length }) => sharedOfficeMedia.chunk(id, offset, length));
  server.handle(officeTeamsRpc, (_, { paseo }) => officeTeams(paseo));
  server.handle(officeTeamRpc, (input, { paseo }) => officeTeam(paseo, input, id => planStore.getBook(id)));
  const officeWork = <T>(work: () => Promise<T>) =>
    leaderAlarms.foregroundWork(() => followups.foregroundWork(work));
  const office = new Office(undefined, { foregroundWork: officeWork, pendingReports: followups.pendingReports });
  function restoreOffice() {
    void office.restore(connectLocalDreamPaseo).catch(() => {
      if (stopped) return;
      console.warn("办公室队列恢复失败，将自动重试。");
      officeStartup = setTimeout(restoreOffice, 15000);
      officeStartup.unref();
    });
  }
  let officeStartup = setTimeout(restoreOffice, 1000);
  officeStartup.unref();
  server.handle(officeSendNowRpc, (input, { paseo }) => office.sendNow(paseo, input));
  server.handle(officeStopRpc, (input, { paseo }) => office.stop(paseo, input));
  server.handle(officeDismissFailedRpc, input => office.dismissFailed(input.clientId));
  server.handle(officeRecoverRpc, input => office.recover(input.clientId));
  server.handle(officeGetRpc, (_, { paseo }) => officeWork(() => office.get(paseo)));
  server.handle(officeSendRpc, (input, { paseo }) =>
    input.clientId ? office.send(paseo, input) : officeWork(() => office.send(paseo, input)));
  server.handle(officeStreamSubscription, createOfficeStreamHandler(office));
  const knowledge = new KnowledgeSchedule(memoryDir, async workspaces => {
    const { syncProjectKnowledge } = await import("./server/memory-knowledge");
    return syncProjectKnowledge({ store: memoryStore, routes: planStore, log: taskReflow, workspaces });
  });
  const memoryDream = new MemoryDream(memoryStore, { planStore, memoStore, reflow: taskReflow, knowledge });
  let stopped = false;
  type Tick = "dream" | "tasks" | "knowledge";
  const ticks = new Map<Tick, Promise<void>>();
  const tick = (kind: Tick) => {
    if (stopped || ticks.has(kind)) return;
    const now = new Date();
    const run = async (paseo: PaseoApi) => {
      if (stopped) return;
      if (kind === "knowledge") await memoryDream.tickKnowledge(paseo, now);
      else if (kind === "dream") await memoryDream.tickScheduled(paseo, now);
      else {
        const result = await memoryDream.tickTaskSync(paseo, now);
        if (result?.status === "error" && !stopped) {
          console.warn("秘书任务记忆同步未完成，将在下一次检查重试。");
        }
      }
    };
    const pending = (async () => {
      if (kind !== "tasks") {
        const schedule = await memoryStore.getDreamSchedule();
        if ((kind === "knowledge" || !isDreamScheduleDue(schedule, now)) && !await knowledge.due(schedule, now)) return;
      }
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
  // Stamp Leaders that are already running; the open hook only reaches agents when they (re)open.
  const taskMapBackfill = setTimeout(() => {
    void (async () => {
      if (stopped) return;
      if (scheduledPaseo) return void (await backfillTaskMapLeaders(scheduledPaseo));
      const connection = await connectLocalDreamPaseo();
      try {
        await backfillTaskMapLeaders(connection.paseo);
      } finally {
        await connection.close();
      }
    })().catch(() => {
      if (!stopped) console.warn("进展图待办：补写 Leader 标记失败，Leader 重开时会自动补上。");
    });
  }, 5_000);
  taskMapBackfill.unref();
  let knowledgeTimer: ReturnType<typeof setTimeout> | undefined;
  function requestKnowledge() {
    if (stopped) return;
    void knowledge.mark().catch(() => console.warn("秘书专题待更新标记保存失败。"));
    if (knowledgeTimer) return;
    knowledgeTimer = setTimeout(() => {
      knowledgeTimer = undefined;
      tick("knowledge");
    }, 30_000);
    knowledgeTimer.unref();
  }
  // Leader tools write directly to RouteStore, bypassing closeThingRpc.
  const planTools = createPlanAgentTools(planStore, taskReflow).map((tool): typeof tool => {
    if (tool.name !== "task_map_close" && tool.name !== "task_map_create") return tool;
    return { ...tool, async execute(input, context) {
      const result = await tool.execute(input, context);
      const saved = result.structuredContent as { supersededCount?: number } | undefined;
      if (!result.isError && (tool.name === "task_map_close" || (saved?.supersededCount ?? 0) > 0)) {
        requestKnowledge();
      }
      return result;
    } };
  });
  const tickDream = () => tick("dream");
  const dreamStartup = setTimeout(tickDream, 30_000);
  const dreamInterval = setInterval(tickDream, 15 * 60_000);
  const taskSyncInterval = setInterval(() => tick("tasks"), 60 * 60_000);
  dreamStartup.unref();
  dreamInterval.unref();
  taskSyncInterval.unref();

  server.handle(browseMemoryRpc, createMemoryBrowser(memoryStore, planStore, taskReflow));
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
    return input.taskSync ? memoryDream.startTaskSync(paseo) : memoryDream.run(paseo, input);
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
  server.handle(taskMapDigestRpc, async ({ workspaceId }, { paseo }) => {
    const rootId = await resolveTaskRootWorkspaceId(paseo, workspaceId);
    // Read-only: the composer may fetch this repeatedly (attach + refresh); the hash is recorded
    // only when a message actually carries the digest out (task_map.digest_sent / relay).
    const { text, digest, compressed } = await taskMapAttachmentForNextMessage(paseo, planStore, rootId);
    return { text, count: digest.count, rootId, hash: digest.hash, compressed };
  });
  server.handle(taskMapDigestSentRpc, async ({ workspaceId, hash }, { paseo }) => {
    const rootId = await resolveTaskRootWorkspaceId(paseo, workspaceId);
    return { ok: await recordTaskMapDigestSent(paseo, rootId, hash) };
  });
  server.handle(taskMapSearchRpc, async () => ({ items: [] }));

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
    const unsub = planStore.subscribe(rootId, (book) => {
      if (!signal.aborted) {
        void push({ plan: projectRouteBook(book) }).catch(() => {});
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

  server.handle(getRouteRpc, async ({ workspaceId }, { paseo }) => {
    const rootId = await resolveTaskRootWorkspaceId(paseo, workspaceId);
    return { book: await planStore.getBook(rootId) };
  });

  server.handle(watchRouteSubscription, async ({ workspaceId }, { paseo, push, signal }) => {
    const rootId = await resolveTaskRootWorkspaceId(paseo, workspaceId);
    const initial = await planStore.getBook(rootId);
    if (signal.aborted) return;
    await push({ book: initial });
    const unsub = planStore.subscribe(rootId, (book) => {
      if (!signal.aborted) void push({ book }).catch(() => {});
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

  server.handle(focusThingRpc, async ({ workspaceId, thingId }, { paseo }) => {
    const rootId = await resolveTaskRootWorkspaceId(paseo, workspaceId);
    return { book: await planStore.focusThing(rootId, thingId) };
  });

  const removeAlarmCloseHook = server.addHook("agent.close.after", async ({ agent }) =>
    leaderAlarms.sessionClosed(agent.workspaceId, agent.id));
  const removeAlarmArchiveHook = server.addHook("agent.archive.after", ({ agent }) =>
    leaderAlarms.invalidate(agent.workspaceId, agent.id));
  const removeArchiveHook = server.addHook("workspace.archive.after", ({ workspace }, { paseo }) =>
    runReflow(async () => {
      if (readTaskParentWorkspaceId(workspace.metadata)) return;
      await leaderAlarms.invalidate(workspace.id).catch(() => console.warn("归档时未能清理 Leader 闹钟"));
      const book = await planStore.getBook(workspace.id);
      if (book.taskRootWorkspaceId !== workspace.id) throw new Error("归档工作区不匹配");
      try { await taskReflow.archive(book, paseo, workspace.projectId); }
      finally { requestKnowledge(); }
    }));

  server.handle(closeThingRpc, async ({ workspaceId, ...input }, { paseo }) => {
    const rootId = await resolveTaskRootWorkspaceId(paseo, workspaceId);
    const { book } = await planStore.closeThing(rootId, input);
    requestKnowledge();
    return { book };
  });

  // Paseo dispatches plugin RPCs with { paseo } only. No agent tool,
  // chat action or legacy route handler may forward a verdict.
  const officeOnly = (): never => { throw new Error("请在办公室查看本版验收清单并明确确认。"); };
  server.handle(toggleStepCriterionRpc, officeOnly);
  server.handle(reviewThingRpc, officeOnly);
  const acceptance = new OfficeAcceptance(planStore, async (book, action, paseo) => {
    if (action.action === "manual") return;
    const { workspaceId, thingId } = action.ref;
    const saved = requireThing(book, thingId);
    const results = await Promise.allSettled([
      followups.settleAcceptance(workspaceId, thingId, action.action !== "reject", async () => {
        const latest = requireThing(await planStore.getBook(workspaceId), thingId);
        return latest.reviewId === saved.reviewId && latest.reviewStatus === saved.reviewStatus &&
          latest.closedAt === saved.closedAt;
      }),
      action.action === "supersede" ? taskReflow.decided(book, thingId, paseo) :
        taskReflow.review(book, { thingId, approved: action.action === "approve",
          comment: action.action === "reject" ? action.comment : undefined }, paseo),
    ]);
    requestKnowledge();
    for (const result of results) if (result.status === "rejected") throw result.reason;
  });
  function clientPaseo(context: { paseo: PaseoApi }) {
    if (!context.paseo || Object.keys(context).some(k => k !== "paseo")) officeOnly();
    return context.paseo;
  }
  server.handle(officeAcceptanceListRpc, (_, ctx) => acceptance.list(clientPaseo(ctx)));
  server.handle(officeAcceptancePreviewRpc, (input, ctx) => {
    clientPaseo(ctx);
    return acceptance.preview(input);
  });
  server.handle(officeAcceptanceCommitRpc, (input, ctx) => acceptance.commit(input, clientPaseo(ctx)));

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

  server.handle(getTodoDocRpc, async () => {
    await memoMigration;
    return { doc: await memoStore.getTodoDoc() };
  });

  server.handle(saveTodoDocRpc, async ({ content, baseRevision }) => {
    await memoMigration;
    return memoStore.replaceTodoDoc({ content, baseRevision });
  });

  server.handle(watchTodoDocSubscription, async (_input, { push, signal }) => {
    await memoMigration;
    if (signal.aborted) return;
    let receivedUpdate = false;
    let pendingPush = Promise.resolve();
    const unsubscribe = memoStore.subscribeTodo((doc) => {
      receivedUpdate = true;
      pendingPush = pendingPush.then(async () => {
        if (!signal.aborted) await push({ doc });
      }).catch(() => {});
    });
    try {
      const doc = await memoStore.getTodoDoc();
      if (!receivedUpdate && !signal.aborted) {
        pendingPush = pendingPush.then(async () => {
          if (!signal.aborted) await push({ doc });
        });
      }
      await new Promise<void>((resolve) => {
        if (signal.aborted) {
          resolve();
          return;
        }
        signal.addEventListener("abort", () => resolve(), { once: true });
      });
    } finally {
      unsubscribe();
      await pendingPush;
    }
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

  // Invalidate after committed mutations. Push no messages or permission contents.
  const stateListeners = new Set<() => void>();
  const notifyState = () => { for (const listener of stateListeners) listener(); };
  const unsubscribePlans = planStore.subscribeAll(notifyState);
  const unsubscribeReads = agendaStore.subscribeReadChanges(notifyState);
  const removeQuestionHook = server.addHook("agent.permission.before", async ({ request }) => {
    if (request.kind === "question") notifyState();
  });
  const removeResolutionHook = server.addHook("agent.permission.after", async () => notifyState());
  server.handle(watchSecretaryQuestions, async (_, { push, signal }) => {
    if (signal.aborted) return;
    const listener = () => { void push({}).catch(() => {}); };
    stateListeners.add(listener);
    try {
      await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }));
    } finally {
      stateListeners.delete(listener);
    }
  });
  server.handle(respondSecretaryQuestionRpc, async (input) => {
    const result = await respondToQuestion(input);
    notifyState();
    return result;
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
    // Recheck the current snapshot: an old client selection may now contain new work.
    const inbox = await collectSecretaryInbox(paseo, true);
    const pending = pendingWorkspaceIds(inbox.items);
    const selected = workspaceIds?.length ? new Set(workspaceIds) : null;
    const targetIds = inbox.items.map(i => i.workspaceId)
      .filter(id => !pending.has(id) && (!selected || selected.has(id)));
    const clearedCount = await agendaStore.clearReadFeedAndReceipts(targetIds);
    notifyState();
    return { clearedCount };
  });

  // Idle workspaces can number in the hundreds. A directory change invalidates
  // the quiet probe, but is never itself evidence of a reply.
  type Tail = { lastLeaderMessage: string | null; lastAssistantTimestamp: string | null;
    lastUserMessage: string | null; timelineUserAt: string | null; leaderTurn: LeaderTurnBlock[] };
  const quietProbes = new Map<string, { revision: string; expires: number; tail: Tail }>();
  const timelineReads = new Map<string, Promise<readonly unknown[]>>();
  async function leaderTail(paseo: PaseoApi, agentId: string) {
    const pending = timelineReads.get(agentId);
    if (pending) return pending;
    const read = paseo.agents.ref(agentId).timeline.refetch({ direction: "tail", limit: 40, wholeTurns: true })
      .then(page => page.entries ?? []);
    timelineReads.set(agentId, read);
    try {
      return await read;
    } finally {
      timelineReads.delete(agentId);
    }
  }
  function latestTimestamp(a?: string | null, b?: string | null) {
    if (!a || !b) return a || b || null;
    return Date.parse(a) >= Date.parse(b) ? a : b;
  }
  const collectSecretaryInbox = async (paseo: PaseoApi, preview = false, watching?: readonly string[]) => {
    const [workspaces, agents, summaries, readState, savedFeed] = await Promise.all([
      listSecretaryWorkspaces(paseo).catch(() => []),
      listSecretaryAgents(paseo).catch(() => []),
      planStore.listPlanSummaries(),
      agendaStore.getReadState(),
      agendaStore.getSavedFeedItems(),
    ]);

    function markerFor(id: string) {
      const value = readState[id];
      return typeof value === "string" ? value : null;
    }
    const summaryByRoot = new Map(summaries.map((s) => [s.taskRootWorkspaceId, s]));

    const leaderByWs = selectSecretaryLeaders(agents);
    const questions = questionsByWorkspace(agents);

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
      if (!a.workspaceId || a.internal || (a.background && !a.labels?.["paseo.parent-agent-id"])) continue;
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

    for (const [id, probe] of quietProbes) {
      if (probe.expires <= Date.now()) quietProbes.delete(id);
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
      leaderRunning: boolean;
      replyOnly: boolean;
      quiet: boolean;
      cached?: Tail;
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

      const liveState = questions.has(ws.id) ? "needs_input" :
        resolveTaskLiveState({ rawStatus, leader, isRunning, summary });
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
        autonomous: readTaskBucketFromMetadata(ws.metadata) === "autonomous",
      });

      // The workspace can still say "running" after the Leader finishes.
      // Probe the Leader timeline even if the host sent no attention flag.
      const replyOnly = liveState === "running" || liveState === "idle";
      const quiet = replyOnly && !isRunning && !childWsRunning && rawStatus !== "running" && !leader?.attentionTimestamp;
      if (preview && watching && quiet && !watching.includes(ws.id)) continue;
      if (leader && !quiet) quietProbes.delete(leader.id);
      if (!replyOnly || (leader && !leaderRunning)) {
        const probe = leader && quiet ? quietProbes.get(leader.id) : null;
        const cached = probe && probe.revision === leader?.updatedAt ? probe.tail : undefined;
        const kind = replyOnly ? "attention" : liveState;
        candidates.push({
          ws, kind, priority: taskStatePriority[kind],
          leader, summary, leaderRunning, replyOnly, quiet, cached,
        });
      }
    }

    const runningLeaders: RunningLeader[] = await Promise.all(
      (preview ? [] : runningCandidateWorkspaces).map(async ({ ws, leader, leaderRunning, runningWorkers }) => {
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

    function isUnread(
      workspaceId: string, leaderRunning: boolean, messageAt: string | null, lastUserAt: string | null,
    ) {
      const marker = readState[workspaceId];
      if (typeof marker === "object" && marker?.unreadAt &&
        (!lastUserAt || Date.parse(lastUserAt) < Date.parse(marker.unreadAt))) return !leaderRunning;
      const stored = markerFor(workspaceId);
      const effective = latestTimestamp(stored, lastUserAt);
      if (!preview && effective && effective !== stored && messageAt && Date.parse(effective) >= Date.parse(messageAt)) {
        void agendaStore.setReadMarker(workspaceId, effective, true).catch(() => {});
      }
      return leaderMessageUnread(leaderRunning, messageAt, effective);
    }

    const items = await Promise.all(
      candidates.map(async ({ ws, kind, leader, summary, leaderRunning, replyOnly, quiet, cached }) => {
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
        let timelineUserAt: string | null = null;
        let leaderTurn: LeaderTurnBlock[] = [];
        if (cached) {
          ({ lastLeaderMessage, lastAssistantTimestamp, lastUserMessage, timelineUserAt, leaderTurn } = cached);
        } else if (leader) {
          try {
            const entries = await leaderTail(paseo, leader.id);
            leaderTurn = readLeaderTurn(entries);
            for (let i = entries.length - 1; i >= 0; i--) {
              const message = readTimelineMessage(entries[i]);
              if (!message) continue;
              const { text, role, timestamp } = message;
              if (!lastLeaderMessage && role === "assistant") {
                lastLeaderMessage = text.length > 60000 ? `${text.slice(0, 60000)}…` : text;
                lastAssistantTimestamp = timestamp;
              } else if (!lastUserMessage && role === "user") {
                timelineUserAt = timestamp;
                lastUserMessage = text.length > 260 ? `${text.slice(0, 260)}…` : text;
              }
              if (lastLeaderMessage && lastUserMessage) break;
            }
            if (quiet && leader.updatedAt) {
              quietProbes.set(leader.id, {
                revision: leader.updatedAt, expires: Date.now() + 30_000,
                tail: { lastLeaderMessage, lastAssistantTimestamp, lastUserMessage, timelineUserAt, leaderTurn },
              });
            }
          } catch {
            // A failed read must not mask a previously saved reply.
          }
        }

        // An empty or unavailable timeline must not manufacture a notification
        // from workspace creation/activity, or shadow a saved reply.
        if (replyOnly && !lastAssistantTimestamp && !leader?.attentionTimestamp) return null;
        const saved = savedFeed[ws.id];
        if (!lastLeaderMessage && saved && (!leader || saved.agentId === leader.id)) {
          lastLeaderMessage = saved.lastLeaderMessage;
          lastAssistantTimestamp = saved.lastLeaderMessageAt ?? (saved.lastLeaderMessage ? saved.updatedAt : null);
          lastUserMessage ??= saved.lastUserMessage;
        }
        // A Worker stopping can move the workspace back to attention. Only
        // actual replies and independent review/failure events advance the clock.
        let messageAt = latestTimestamp(lastAssistantTimestamp, leader?.attentionTimestamp);
        if (kind === "pending_review" || kind === "failed") {
          for (const delivery of fullPlan?.deliveries ?? []) {
            for (const node of delivery.nodes) {
              if (node.status === kind && (!messageAt || node.updatedAt > messageAt)) messageAt = node.updatedAt;
            }
          }
          if (kind === "failed" && ws.status === "failed" && ws.statusEnteredAt &&
            (!messageAt || ws.statusEnteredAt > messageAt)) messageAt = ws.statusEnteredAt;
        }
        // Never use leader.updatedAt: it also changes on tool calls.
        messageAt ??= saved?.updatedAt ?? ws.createdAt ?? null;
        const lastUserAt = latestTimestamp(leader?.lastUserMessageAt, timelineUserAt);
        const unread = isUnread(ws.id, leaderRunning, messageAt, lastUserAt);
        if (replyOnly && !unread && !saved) return null;
        const questionCards = questions.get(ws.id);
        const unreadReply = unread && Boolean(lastLeaderMessage) &&
          (!lastAssistantTimestamp || (lastAssistantTimestamp > (markerFor(ws.id) ?? "") &&
            lastAssistantTimestamp > (lastUserAt ?? "")));
        return {
          workspaceId: ws.id,
          questionCards,
          hostId: null,
          workspaceTitle: ws.title?.trim() || ws.name || ws.projectDisplayName,
          projectDisplayName: ws.projectDisplayName,
          branch: (ws as { branch?: string | null }).branch ?? null,
          workspaceDirectory: ws.workspaceDirectory ?? null,
          kind,
          agentId: leader?.id ?? null,
          goalNodeId,
          goalTitle,
          planProgress:
            summary && summary.total > 0 ? `${summary.done}/${summary.total}` : null,
          plan: fullPlan,
          lastUserMessage,
          lastLeaderMessage,
          leaderTurn: lastLeaderMessage && leaderTurn.some((block) => block.type === "text") ? leaderTurn : [],
          lastLeaderMessageAt: lastAssistantTimestamp,
          reportSummary,
          reportScreenshots,
          updatedAt: messageAt,
          unreadReply: unreadReply || (kind === "attention" && unread),
          unread: unread || (!leaderRunning && Boolean(questionCards?.length)),
        };
      }),
    );

    // Filter out already-read live items that were explicitly cleared by the user
    // (i.e. not unread and not present in savedFeed). Newer messages (unread=true) always enter.
    const visibleLiveItems = items.filter(
      (it): it is NonNullable<typeof it> => it !== null &&
        (it.kind !== "attention" || it.unread || Object.prototype.hasOwnProperty.call(savedFeed, it.workspaceId)),
    );

    // Persist newly observed live Leader notifications so refreshing or Leader status
    // transitions (attention -> running -> idle) never lose the message from the feed.
    if (!preview && visibleLiveItems.length > 0) {
      // A pending form is live session state, never a historical message or a read marker.
      const messages = visibleLiveItems.filter(it => !it.questionCards?.length || it.unreadReply);
      await agendaStore.saveFeedItems(messages.map(({ questionCards, unreadReply, ...item }) =>
        questionCards?.length ? { ...item, kind: "attention" as const } : item
      )).catch(() => {});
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
      const replyAt = archived.kind === "attention" ? archived.updatedAt : archived.lastLeaderMessageAt;
      const unread = !!replyAt && isUnread(ws.id, isTaskAgentRunning(leader?.status), replyAt, lastUserAt);
      const livePlan =
        !preview && summary && summary.total > 0 ? await getActivePlan(ws.id).catch(() => null) : null;
      mergedItems.push({
        ...archived,
        kind: "attention",
        unreadReply: unread && (archived.kind === "attention" || Boolean(archived.lastLeaderMessage &&
          (archived.lastLeaderMessageAt ?? archived.updatedAt ?? "") > (markerFor(ws.id) ?? ""))),
        workspaceTitle: ws.title?.trim() || ws.name || ws.projectDisplayName,
        agentId: leader?.id ?? archived.agentId,
        planProgress:
          summary && summary.total > 0 ? `${summary.done}/${summary.total}` : archived.planProgress,
        plan: livePlan && livePlan.nodes.length > 0 ? livePlan : archived.plan ?? null,
        unread,
      });
    }

    // Apply the read decision even for cleared cards (no inbox entry).
    // A historical review/question must never turn back into live work.
    const unreadIds = new Set(mergedItems.filter(item => item.unread).map(item => item.workspaceId));
    for (const entry of rosterById.values()) {
      entry.liveState = reconcileTaskState(entry.liveState, entry.runningAgentCount > 0, unreadIds.has(entry.workspaceId));
    }
    if (preview) {
      return {
        items: mergedItems.map(item => ({ ...item, plan: null, reportScreenshots: [] })),
        runningCount, runningLeaders: [], leaderRoster: [...rosterById.values()], mentionableLeaders: [],
      };
    }
    const runningWsSet = new Set(runningLeaders.map((r) => r.workspaceId));
    const runningById = new Map(runningLeaders.map((r) => [r.workspaceId, r]));
    const leaderRoster = await Promise.all(
      Array.from(rosterById.values(), async (entry) => {
        const running = runningById.get(entry.workspaceId);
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
    leaderRoster.sort(compareLeaderRosterEntries);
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

  server.handle(getSecretaryTaskStatesRpc, async (_input, { paseo }) => {
    const { leaderRoster } = await collectSecretaryInbox(paseo, true);
    return { states: leaderRoster.map(({ workspaceId, liveState, runningAgentCount, runningWorkerCount }) =>
      ({ workspaceId, liveState, runningAgentCount, runningWorkerCount })) };
  });

  server.handle(getLeaderOverviewRpc, async (_input, { paseo }) => {
    const { leaderRoster } = await collectSecretaryInbox(paseo);
    const leaders = await Promise.all(leaderRoster.map(async ({ plan: _plan, ...entry }) => {
      const book = await planStore.getBook(entry.workspaceId).catch(() => null);
      return { entry, ...(book ? digestOpenThings(book) : { things: [], focusThingId: null }) };
    }));
    return { leaders };
  });

  server.handle(listSecretaryInboxRpc, async ({ preview, watching }, { paseo }) => {
    const res = await collectSecretaryInbox(paseo, preview, watching ?? []);
    return { items: res.items, runningCount: res.runningCount };
  });

  server.handle(getSecretaryFeedRpc, async (_input, { paseo }) => {
    const [inboxRes, secAgent, receipts] = await Promise.all([
      collectSecretaryInbox(paseo),
      findSecretaryAgent(paseo),
      agendaStore.getReceipts(),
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
          if (role === "user" && /^\[secretary-followup:[0-9a-f-]{36}\](?:\s|$)/i.test(text)) continue;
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
      jevStatus: JEV_DISABLED_STATUS,
    };
  });

  server.handle(sendSecretaryMessageRpc, async ({ message, images, explicitTarget, forceSecretary, isRedirect }, { paseo }) => {
    const cleanImages = images && images.length > 0 ? images : undefined;
    const effectiveText = message.trim() || (cleanImages ? "[图片]" : "");
    if (!effectiveText) {
      throw new Error("消息不能为空");
    }

    // Deterministic 0ms routing: an explicit target (the Leader currently in view, or an
    // @-picked one) goes straight to that Leader; everything else goes to the Secretary.
    if (explicitTarget && !forceSecretary) {
      // The Leader gets the same task-map todo as the native composer attachment.
      const todo = await taskMapAttachmentForRelay(paseo, planStore, explicitTarget.workspaceId)
        .then((attachment) => attachment.text)
        .catch(() => "");
      await paseo.agents.ref(explicitTarget.agentId).send(effectiveText + todo, {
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

    const secId = await followups.foregroundWork(async () => {
      const id = await ensureSecretaryAgent(paseo);
      const sessionMode = await getSavedSecretaryModeId();
      await paseo.agents.ref(id).send(effectiveText, {
        ...(sessionMode ? { sessionMode } : {}),
        ...(cleanImages ? { images: cleanImages } : {}),
      });
      return id;
    });
    return {
      routedTo: "secretary" as const,
      via: forceSecretary ? ("quote" as const) : ("fallback" as const),
      targetWorkspaceId: null,
      targetTitle: null,
      secretaryAgentId: secId,
      confidence: 1,
      latencyMs: 0,
      jevError: null,
    };
  });

  server.handle(getSecretaryModelCatalogRpc, async (_input, { paseo }) => {
    return getSecretaryModelCatalog(paseo);
  });

  server.handle(updateSecretaryModelRpc, async (input, { paseo }) => {
    return followups.foregroundWork(() => updateSecretaryModel(paseo, input));
  });

  server.handle(handoffSecretarySessionRpc, async (_input, { paseo }) => {
    return followups.foregroundWork(() => handoffSecretarySession(paseo));
  });

  // ─── Inject Tools & Protocol: Secretary vs Leader Sessions ───────────────
  // agent.open.before cannot change metadata, so Leaders are stamped once they exist.
  const removeTaskMapCreateHook = server.addHook("agent.create.after", async ({ agent }, { paseo }) => {
    scheduledPaseo = paseo;
    await syncTaskMapMetadata(paseo, agent).catch(() => {});
  });
  const dedicatedTools = [...secretaryTools, followups.tool];
  const reservedNames = new Set([
    ...dedicatedTools, ...planTools, leaderMessageSecretaryTool, leaderAlarms.tool,
  ].map(tool => tool.name));
  const leaderGuidance = buildLeaderSystemPrompt();
  const upgradeNotice = "以下新版职责取代旧版秘书提示，包括仅派活、默认不互发消息、办公室一律禁用工具和派活模式三选一等限制。v15 取代 v11–14 的跟进规则。旧版要求调用 action=work、维护手册或共享自主预约的指令一律失效，不再执行。每件未交差事项独立 schedule，到期聚焦本批，需要老板时立即 report，明确决定或暂停后 resolve。进展图按现行协议处理，遵守当前回合的场景协议，保留老板的设置和授权边界。";
  const secretaryGuidance = new Set([
    buildSecretarySystemPrompt(), SECRETARY_DISPATCH_GUIDANCE, SECRETARY_TASK_CONTEXT_GUIDANCE,
    SECRETARY_MEMORY_READ_GUIDANCE, SECRETARY_TODO_DOC_GUIDANCE, SECRETARY_LEADER_MESSAGE_GUIDANCE,
    SECRETARY_FOLLOWUP_GUIDANCE, SECRETARY_TASK_SCOPE_GUIDANCE, upgradeNotice,
  ]);
  const removeOpenHook = server.addHook("agent.open.before", async ({ request: incoming }, { paseo }) => {
    // Rebind tools on replay. Never trust inherited implementations, even by name.
    const dreamToken = incoming.labels[MEMORY_DREAM_LABEL];
    const secretary = incoming.labels[SECRETARY_ROLE_LABEL] === SECRETARY_ROLE_VALUE;
    const hasParent = incoming.labels["paseo.parent-agent-id"] ||
      ("parentAgentId" in incoming && incoming.parentAgentId);
    const interactiveRoot = incoming.background && incoming.purpose === "interactive" && !hasParent;
    // During creation the handoff successor is not yet in the directory.
    const candidate = secretary && !dreamToken && interactiveRoot && !!incoming.agentId;
    const incumbent = candidate && incoming.reason !== "create"
      ? await findSecretaryAgent(paseo, { strict: true }).catch(() => null)
      : null;
    const dedicated = candidate && (incoming.reason === "create" ||
      (incumbent?.background && incumbent.id === incoming.agentId));
    // Remove the exact injected block even when a host joined it to other instructions.
    const stripGuidance = (text: string) => {
      const rest = text.replaceAll(leaderGuidance, "");
      if (dedicated) return rest;
      return secretaryGuidance.has(rest) ? "" : rest.replaceAll(SECRETARY_FOLLOWUP_GUIDANCE, "");
    };
    const prompts = incoming.appendSystemPrompt?.map(stripGuidance);
    const changed = prompts?.some((text, i) => text !== incoming.appendSystemPrompt?.[i]);
    const cleaned = changed || incoming.tools.some(t => reservedNames.has(t.name))
      ? {
          ...incoming,
          tools: incoming.tools.filter(t => !reservedNames.has(t.name)),
          ...(changed ? { appendSystemPrompt: prompts?.filter(Boolean) } : {}),
        }
      : undefined;
    const request = cleaned ?? incoming;
    if (dreamToken) {
      if (!interactiveRoot) return cleaned;
      const tools = memoryDream.toolsFor(dreamToken, request.agentId);
      if (!tools.length) return cleaned;
      const existingNames = new Set(request.tools.map((tool) => tool.name));
      const lookups = memoryLookupTools.map((tool): typeof tool => ({
        ...tool,
        async execute(input, context) {
          const { agent } = context;
          if (!agent?.background || agent.parentAgentId || agent.id !== request.agentId ||
              !memoryDream.toolsFor(dreamToken, agent.id).length) {
            return { isError: true, text: "记忆整理会话已失效。" };
          }
          return tool.execute(input, context);
        },
      }));
      const additions = [...lookups, ...tools].filter((tool) => !existingNames.has(tool.name));
      return { ...request, tools: [...request.tools, ...additions] };
    }
    scheduledPaseo = paseo;

    // 0) Dedicated Secretary Agent (background, labeled paseo.role=secretary)
    if (secretary) {
      if (!dedicated) return request;
      const promptVersion = request.labels[SECRETARY_SAVED_PROMPT_LABEL];
      const guidance = promptVersion === SECRETARY_SAVED_PROMPT_VERSION ? [] : [
        upgradeNotice,
        ...(["true", "2", "3", "4", "5"].includes(promptVersion) ? [SECRETARY_TODO_DOC_GUIDANCE] : []),
        buildSecretarySystemPrompt(),
      ];
      // A reload may replay "create" with earlier additions.
      const existing = request.appendSystemPrompt ?? [];
      return {
        ...request,
        tools: [...request.tools, ...dedicatedTools],
        appendSystemPrompt: [...existing, ...guidance.filter((part) => !existing.includes(part))],
      };
    }

    // 1) Must be a foreground interactive session bound to a workspace
    if (request.purpose !== "interactive" || request.background || !request.workspaceId) {
      return cleaned;
    }
    // 2) Exclude any child agent / Worker spawned by a parent agent
    if (hasParent) {
      return cleaned;
    }
    // 3) Exclude any agent running inside a child worktree / sub-workspace of a task
    const workspacesRes = await paseo.workspaces.list().catch(() => ({ entries: [] }));
    const currentWs = workspacesRes.entries.find((ws) => ws.id === request.workspaceId)
      ?? await paseo.workspaces.ref(request.workspaceId).refresh().catch(() => null);
    if (!isLeaderWorkspace(currentWs)) {
      return cleaned;
    }

    const leaderTools = currentWs && isSecretaryRootWorkspace(currentWs)
      ? [...planTools, leaderMessageSecretaryTool, ...(leaderAlarmWorkspace(currentWs) ? [leaderAlarms.tool] : [])]
      : planTools;
    return {
      ...request,
      tools: [...request.tools, ...leaderTools],
      appendSystemPrompt: [...(request.appendSystemPrompt ?? []), leaderGuidance],
    };
  });

  return async () => {
    stopped = true;
    clearTimeout(officeStartup);
    await office.close();
    clearTimeout(dreamStartup);
    clearTimeout(knowledgeTimer);
    clearTimeout(taskMapBackfill);
    clearInterval(dreamInterval);
    clearInterval(taskSyncInterval);
    clearTimeout(followupStartup);
    clearInterval(watchdog);
    await Promise.all([followups.close(), leaderAlarms.close()]);
    await memoryDream.close();
    await Promise.all(ticks.values());
    await knowledge.idle();
    removeQuestionHook();
    removeResolutionHook();
    unsubscribePlans();
    unsubscribeReads();
    stateListeners.clear();
    removeAlarmCloseHook();
    removeAlarmArchiveHook();
    removeArchiveHook();
    removeOpenHook();
    removeTaskMapCreateHook();
  };
}
