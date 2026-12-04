import type { PluginServerContext } from "@getpaseo/plugin/server";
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
import { TaskPlanStore } from "./server/plan-store";
import { AgendaStore } from "./server/agenda-store";
import { JevPolicyRouter } from "./server/jev-router";
import {
  createSecretaryAgentTools,
  ensureSecretaryAgent,
  findSecretaryAgent,
  SECRETARY_ROLE_LABEL,
  SECRETARY_ROLE_VALUE,
  SECRETARY_SYSTEM_PROMPT,
} from "./server/secretary-agent";
import {
  buildLeaderSystemPrompt,
  createPlanAgentTools,
  resolveTaskRootWorkspaceId,
  type OfficialAgentProfile,
} from "./server/plan-agent-tools";
import {
  deletePlanNodeRpc,
  getPlanRpc,
  readReportImageRpc,
  reviewGoalRpc,
  toggleCriterionRpc,
  updateNodeStatusRpc,
  upsertPlanNodesRpc,
  watchAllPlanSummariesSubscription,
  watchPlanSubscription,
} from "./shared/plan-contracts";
import {
  clearReadInboxRpc,
  deleteAgendaItemRpc,
  getSecretaryFeedRpc,
  listAgendaRpc,
  listSecretaryInboxRpc,
  markInboxReadRpc,
  replyToLeaderRpc,
  sendSecretaryMessageRpc,
  type SecretaryChatMessage,
  type SecretaryInboxItem,
  type SecretaryInboxKind,
  updateJevConfigRpc,
  upsertAgendaItemRpc,
  watchAgendaSubscription,
} from "./shared/secretary-contracts";

const store = new PinnedTargetStore();
const planStore = new TaskPlanStore();
const agendaStore = new AgendaStore();
const jevRouter = new JevPolicyRouter();
const planTools = createPlanAgentTools(planStore);
const secretaryTools = createSecretaryAgentTools(agendaStore, planStore);
const TASK_PARENT_META_KEY = "paseo.taskParentWorkspaceId";
const TASK_BUCKET_META_KEY = "paseo.taskBucket";

function extractTimelineText(item: unknown): string | null {
  if (!item || typeof item !== "object") return null;
  const obj = item as Record<string, unknown>;
  if (typeof obj.text === "string" && obj.text.trim()) return obj.text.trim();
  if (typeof obj.content === "string" && obj.content.trim()) return obj.content.trim();
  if (typeof obj.message === "string" && obj.message.trim()) return obj.message.trim();
  if (Array.isArray(obj.parts)) {
    const joined = obj.parts
      .map((p) => (p && typeof p === "object" && typeof (p as { text?: unknown }).text === "string" ? (p as { text: string }).text : ""))
      .filter(Boolean)
      .join("\n")
      .trim();
    if (joined) return joined;
  }
  return null;
}

function readTimelineType(item: unknown): string {
  if (!item || typeof item !== "object") return "";
  const obj = item as Record<string, unknown>;
  return typeof obj.type === "string" ? obj.type : "";
}

function sanitizeBranchSlug(raw: string): string {
  const slug = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9/_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || `wt-${Date.now().toString(36)}`;
}

function readTaskParentWorkspaceId(metadata: unknown): string | null {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) {
    return null;
  }
  const value = (metadata as Record<string, unknown>)[TASK_PARENT_META_KEY];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

const GROUP_PRIORITY: Record<TargetGroup, number> = {
  current: 0,
  subagent: 1,
  manual: 2,
};

export default function contribute(server: PluginServerContext) {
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

  server.handle(upsertPlanNodesRpc, async ({ workspaceId, title, summary, nodes }, { paseo }) => {
    const rootId = await resolveTaskRootWorkspaceId(paseo, workspaceId);
    const plan = await planStore.upsertNodes(rootId, { title, summary, nodes });
    return { plan };
  });

  server.handle(
    toggleCriterionRpc,
    async ({ workspaceId, nodeId, criterionId, passed, evidence }, { paseo }) => {
      const rootId = await resolveTaskRootWorkspaceId(paseo, workspaceId);
      const plan = await planStore.toggleCriterion(rootId, {
        nodeId,
        criterionId,
        passed,
        evidence,
      });
      return { plan };
    },
  );

  server.handle(
    updateNodeStatusRpc,
    async ({ workspaceId, nodeId, status, reason }, { paseo }) => {
      const rootId = await resolveTaskRootWorkspaceId(paseo, workspaceId);
      const plan = await planStore.updateNodeStatus(rootId, { nodeId, status, reason });
      return { plan };
    },
  );

  server.handle(
    reviewGoalRpc,
    async ({ workspaceId, nodeId, approved, comment }, { paseo }) => {
      const rootId = await resolveTaskRootWorkspaceId(paseo, workspaceId);
      const plan = await planStore.reviewGoal(rootId, { nodeId, approved, comment });
      await agendaStore.setReadMarker(rootId, new Date().toISOString()).catch(() => {});
      if (approved) {
        await agendaStore.markDoneByWorkspaceId(rootId).catch(() => {});
      }
      return { plan };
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

  server.handle(deletePlanNodeRpc, async ({ workspaceId, nodeId }, { paseo }) => {
    const rootId = await resolveTaskRootWorkspaceId(paseo, workspaceId);
    const plan = await planStore.removeNodes(rootId, [nodeId]);
    return { plan };
  });

  // ─── Secretary Agenda & Inbox RPCs ────────────────────────────────────────
  server.handle(listAgendaRpc, async () => {
    const agenda = await agendaStore.getAgenda();
    return { agenda };
  });

  server.handle(watchAgendaSubscription, async (_input, { push, signal }) => {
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
    return agendaStore.upsertItem(input);
  });

  server.handle(deleteAgendaItemRpc, async ({ id }) => {
    const agenda = await agendaStore.deleteItem(id);
    return { agenda };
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
    const [workspacesRes, agentsRes, summaries, readMarkers, savedFeed] = await Promise.all([
      paseo.workspaces.list().catch(() => ({ entries: [] })),
      paseo.agents.list().catch(() => ({ entries: [] })),
      planStore.listPlanSummaries(),
      agendaStore.getReadMarkers(),
      agendaStore.getSavedFeedItems(),
    ]);

    const summaryByRoot = new Map(summaries.map((s) => [s.taskRootWorkspaceId, s]));

    // Map each workspace to its primary foreground Leader agent (most recently updated, no parent-agent-id)
    const leaderByWs = new Map<string, (typeof agentsRes.entries)[number]["agent"]>();
    for (const entry of agentsRes.entries) {
      const a = entry.agent;
      if (a.background || !a.workspaceId) continue;
      if (a.labels?.["paseo.parent-agent-id"]) continue;
      if (a.labels?.[SECRETARY_ROLE_LABEL] === SECRETARY_ROLE_VALUE) continue;
      const prev = leaderByWs.get(a.workspaceId);
      if (!prev || (a.updatedAt ?? "") > (prev.updatedAt ?? "")) {
        leaderByWs.set(a.workspaceId, a);
      }
    }

    const rootWorkspaces = workspacesRes.entries.filter((ws) => {
      if (ws.background) return false;
      if (ws.parentWorkspaceId || readTaskParentWorkspaceId(ws.metadata)) return false;
      const meta = ws.metadata as Record<string, unknown> | null | undefined;
      const bucket = meta?.[TASK_BUCKET_META_KEY];
      if (bucket === "completed" || bucket === "paused") return false;
      return true;
    });

    let runningCount = 0;
    const candidates: {
      ws: (typeof rootWorkspaces)[number];
      kind: SecretaryInboxKind;
      priority: number;
      leader: (typeof agentsRes.entries)[number]["agent"] | null;
      summary: (typeof summaries)[number] | undefined;
    }[] = [];

    for (const ws of rootWorkspaces) {
      const summary = summaryByRoot.get(ws.id);
      const leader = leaderByWs.get(ws.id) ?? null;
      const rawStatus = ws.status;
      if (rawStatus === "running" || leader?.status === "running" || (summary?.inProgress ?? 0) > 0) {
        runningCount++;
      }

      let kind: SecretaryInboxKind | null = null;
      let priority = 99;

      if (summary?.goalStatus === "pending_review") {
        kind = "pending_review";
        priority = 0;
      } else if (rawStatus === "needs_input" || leader?.attentionReason === "permission") {
        kind = "needs_input";
        priority = 1;
      } else if (rawStatus === "failed" || leader?.status === "error" || (summary?.failed ?? 0) > 0) {
        kind = "failed";
        priority = 2;
      } else if (rawStatus === "attention" || leader?.requiresAttention) {
        kind = "attention";
        priority = 3;
      }

      if (kind) {
        candidates.push({ ws, kind, priority, leader, summary });
      }
    }

    candidates.sort((a, b) => {
      if (a.priority !== b.priority) return a.priority - b.priority;
      const aTime = a.leader?.updatedAt ?? a.ws.createdAt ?? "";
      const bTime = b.leader?.updatedAt ?? b.ws.createdAt ?? "";
      return bTime.localeCompare(aTime);
    });

    const items: SecretaryInboxItem[] = await Promise.all(
      candidates.map(async ({ ws, kind, leader, summary }) => {
        let goalNodeId: string | null = null;
        let goalTitle: string | null = summary?.goalTitle ?? null;
        let reportSummary: string | null = null;
        let reportScreenshots: { path: string; caption: string }[] = [];
        let fullPlan: Awaited<ReturnType<typeof planStore.getPlan>> | null = null;

        if ((summary && summary.total > 0) || kind === "pending_review") {
          const loaded = await planStore.getPlan(ws.id);
          if (loaded.nodes.length > 0) {
            fullPlan = loaded;
            const goalNode = loaded.nodes.find((n) => n.role === "goal") ?? null;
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
        let lastUserMessage: string | null = null;
        if (leader) {
          try {
            const tl = await paseo.agents
              .ref(leader.id)
              .timeline.refetch({ direction: "tail", limit: 6, wholeTurns: true });
            const entries = (tl as { entries?: readonly { item?: unknown }[] })?.entries ?? [];
            for (let i = entries.length - 1; i >= 0; i--) {
              const item = entries[i]?.item;
              const t = readTimelineType(item);
              const text = extractTimelineText(item);
              if (!text) continue;
              if (!lastLeaderMessage && (t === "assistant_message" || t === "assistant")) {
                lastLeaderMessage = text.length > 16000 ? `${text.slice(0, 16000)}…` : text;
              } else if (!lastUserMessage && (t === "user_message" || t === "user")) {
                lastUserMessage = text.length > 260 ? `${text.slice(0, 260)}…` : text;
              }
              if (lastLeaderMessage && lastUserMessage) break;
            }
          } catch {
            // Timeline may be unavailable
          }
        }

        const updatedAt = leader?.updatedAt ?? ws.createdAt ?? null;
        const lastUserAt =
          (leader as { lastUserMessageAt?: string | null } | null)?.lastUserMessageAt ?? null;
        const storedReadAt = readMarkers[ws.id] ?? null;
        // Scenario 3: if user already replied directly in the Leader's original workspace
        // after the Leader's message, automatically treat it as read!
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
        const unread = !effectiveReadAt || (updatedAt !== null && updatedAt > effectiveReadAt);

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
          reportSummary,
          reportScreenshots,
          updatedAt,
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

    const activeWsById = new Map(rootWorkspaces.map((ws) => [ws.id, ws]));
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
      const unread = !effectiveReadAt || (updatedAt !== null && updatedAt > effectiveReadAt);
      const livePlan =
        summary && summary.total > 0 ? await planStore.getPlan(ws.id).catch(() => null) : null;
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

    return { items: mergedItems, runningCount };
  };

  server.handle(listSecretaryInboxRpc, async (_input, { paseo }) => {
    return collectSecretaryInbox(paseo);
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
        for (let i = 0; i < entries.length; i++) {
          const entry = entries[i];
          const item = entry?.item;
          const t = readTimelineType(item);
          const text = extractTimelineText(item);
          if (!text) continue;
          const rawTs =
            (item && typeof item === "object" && typeof (item as { timestamp?: unknown }).timestamp === "string"
              ? (item as { timestamp: string }).timestamp
              : entry?.timestamp) ?? null;
          if (t === "user_message" || t === "user") {
            secretaryMessages.push({
              id: `sec_u_${entry?.seq ?? i}`,
              role: "user",
              text,
              timestamp: rawTs,
            });
          } else if (t === "assistant_message" || t === "assistant") {
            secretaryMessages.push({
              id: `sec_a_${entry?.seq ?? i}`,
              role: "assistant",
              text: text.length > 16000 ? `${text.slice(0, 16000)}…` : text,
              timestamp: rawTs,
            });
          }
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
      receipts,
      runningCount: inboxRes.runningCount,
      jevStatus,
    };
  });

  server.handle(sendSecretaryMessageRpc, async ({ message, explicitTarget, forceSecretary }, { paseo }) => {
    // Layer 0: Explicit force-secretary (e.g., Jev correction button "改发给秘书")
    if (forceSecretary) {
      const secId = await ensureSecretaryAgent(paseo);
      await paseo.agents.ref(secId).send(message);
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

    // Layer 1: Explicit quote-reply (0ms, zero model calls)
    if (explicitTarget) {
      await paseo.agents.ref(explicitTarget.agentId).send(message);
      await agendaStore
        .setReadMarker(explicitTarget.workspaceId, new Date().toISOString())
        .catch(() => {});
      await agendaStore
        .appendReceipt({
          text: message,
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

    // Layer 2: Jev System One policy router (~100-500ms)
    const inboxRes = await collectSecretaryInbox(paseo);
    const routeCandidates = inboxRes.items
      .filter((it): it is SecretaryInboxItem & { agentId: string } => Boolean(it.agentId))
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

    const decision = await jevRouter.routeMessage(message, routeCandidates);
    if (decision.target === "leader") {
      await paseo.agents.ref(decision.agentId).send(message);
      await agendaStore
        .setReadMarker(decision.workspaceId, new Date().toISOString())
        .catch(() => {});
      await agendaStore
        .appendReceipt({
          text: message,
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
    await paseo.agents.ref(secId).send(message);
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

  // ─── Inject Tools & Protocol: Secretary vs Leader Sessions ───────────────
  const removeOpenHook = server.addHook("agent.open.before", async ({ request }, { paseo }) => {
    // 0) Dedicated Secretary Agent (background, labeled paseo.role=secretary)
    if (request.labels?.[SECRETARY_ROLE_LABEL] === SECRETARY_ROLE_VALUE) {
      const existingNames = new Set(request.tools.map((t) => t.name));
      const additions = secretaryTools.filter((t) => !existingNames.has(t.name));
      return {
        ...request,
        tools: [...request.tools, ...additions],
        appendSystemPrompt: [
          ...(request.appendSystemPrompt ?? []),
          SECRETARY_SYSTEM_PROMPT,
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
    const currentWs = workspacesRes.entries.find((ws) => ws.id === request.workspaceId);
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
    const additions = planTools.filter((t) => !existingNames.has(t.name));
    return {
      ...request,
      tools: [...request.tools, ...additions],
      appendSystemPrompt: [
        ...(request.appendSystemPrompt ?? []),
        dynamicPrompt,
      ],
    };
  });

  return () => {
    removeOpenHook();
  };
}
