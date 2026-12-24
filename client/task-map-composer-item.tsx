import { useCallback, useEffect, useMemo, useRef } from "react";
import { useComposer, useRpc, useSubscription, type PluginClientContext } from "@getpaseo/plugin/client";
import { watchPlanSubscription } from "../shared/plan-contracts";
import {
  readTaskMapMetadata,
  TASK_MAP_ITEM_ID,
  TASK_MAP_SOURCE_ID,
  taskMapDigestRpc,
  taskMapDigestSentRpc,
  taskMapSearchRpc,
} from "../shared/task-map-contracts";

/**
 * The attachment schema requires a valid URL, but the digest has no real page. This is a stable,
 * human-readable placeholder that names the task root whose progress map it summarises.
 */
const digestUrl = (rootId: string) => `https://paseo.local/task-map/${encodeURIComponent(rootId)}`;

interface DigestChip {
  id: string;
  hash: string | null;
}

/** The digest content hash is part of the id, so a changed todo is always a fresh attachment. */
const digestItemId = (hash?: string) => (hash ? `${TASK_MAP_ITEM_ID}:${hash.slice(0, 12)}` : TASK_MAP_ITEM_ID);

function makeAttachment(rootId: string, hash: string | undefined, text: string) {
  return {
    sourceId: TASK_MAP_SOURCE_ID,
    item: {
      id: digestItemId(hash),
      identifier: "task-map",
      title: "📋 进展图待办",
      url: digestUrl(rootId),
      text,
      resourceType: "task-map",
    },
  };
}

/** Mounted only for Leaders; swaps the sitting digest chip whenever the map revision moves. */
function TaskMapPlanWatcher({ workspaceId, onRevision }: { workspaceId: string; onRevision: () => void }) {
  const watchInput = useMemo(() => ({ workspaceId }), [workspaceId]);
  const onRevisionRef = useRef(onRevision);
  onRevisionRef.current = onRevision;
  useSubscription(
    watchPlanSubscription,
    watchInput,
    useCallback((event: { plan: { revision: number } }) => {
      if (Number.isFinite(event.plan.revision)) onRevisionRef.current();
    }, []),
  );
  return null;
}

function TaskMapComposerItem() {
  const composer = useComposer();
  const digest = useRpc(taskMapDigestRpc);
  const markSent = useRpc(taskMapDigestSentRpc);
  // Only Leaders carry this key (written by the server); everyone else gets nothing.
  const leader = composer.context === "agent"
    ? readTaskMapMetadata(composer.agent.metadata)
    : null;
  const workspaceId = leader?.workspaceId;
  const inflight = useRef(false);
  const swapping = useRef(false);
  const ownedRef = useRef<DigestChip | null>(null);

  const attach = useCallback(() => {
    if (!workspaceId || inflight.current) return;
    inflight.current = true;
    digest({ workspaceId })
      .then(({ text, rootId, hash }) => {
        composer.addAttachment(makeAttachment(rootId, hash, text));
        ownedRef.current = { id: digestItemId(hash), hash: hash ?? null };
      })
      .catch((error) => console.error("[task-map] digest failed", error))
      .finally(() => { inflight.current = false; });
  }, [composer, digest, workspaceId]);

  // Attach whenever we own no chip and none is present (first mount, or after a send cleared it).
  const attachedIds = composer.attachments
    .filter((a) => a.sourceId === TASK_MAP_SOURCE_ID)
    .map((a) => a.item.id)
    .join("\n");
  useEffect(() => {
    if (!workspaceId || ownedRef.current || attachedIds) return;
    attach();
  }, [workspaceId, attachedIds, attach]);

  // A revision bump refreshes the sitting chip in place; equal content is a no-op.
  const refresh = useCallback(() => {
    if (!workspaceId || inflight.current || swapping.current || !ownedRef.current) return;
    inflight.current = true;
    digest({ workspaceId })
      .then(({ text, rootId, hash }) => {
        const owned = ownedRef.current;
        if (!owned || hash === owned.hash) return;
        // Clear ownership first so a render between remove and add is never read as "sent".
        ownedRef.current = null;
        swapping.current = true;
        try {
          composer.removeAttachment({ sourceId: TASK_MAP_SOURCE_ID, itemId: owned.id });
          composer.addAttachment(makeAttachment(rootId, hash, text));
          ownedRef.current = { id: digestItemId(hash), hash: hash ?? null };
        } finally {
          swapping.current = false;
        }
      })
      .catch((error) => console.error("[task-map] digest refresh failed", error))
      .finally(() => { inflight.current = false; });
  }, [composer, digest, workspaceId]);

  // The host clears attachments after a send: our chip vanishing means the digest went out with a
  // message, which is the moment to record its hash so an unchanged todo can collapse next time.
  useEffect(() => {
    if (!workspaceId || swapping.current) return;
    const owned = ownedRef.current;
    if (!owned) return;
    if (attachedIds.split("\n").includes(owned.id)) return;
    ownedRef.current = null;
    if (owned.hash) void markSent({ workspaceId, hash: owned.hash }).catch(() => {});
  }, [workspaceId, attachedIds, markSent]);

  // Metadata lost its key (agent no longer a Leader): drop a leftover chip.
  useEffect(() => {
    if (workspaceId) return;
    const leftover = composer.attachments.find((a) => a.sourceId === TASK_MAP_SOURCE_ID);
    if (leftover) composer.removeAttachment({ sourceId: TASK_MAP_SOURCE_ID, itemId: leftover.item.id });
  }, [workspaceId, composer]);

  return workspaceId ? <TaskMapPlanWatcher workspaceId={workspaceId} onRevision={refresh} /> : null;
}

export function registerTaskMapComposer(client: PluginClientContext) {
  const removeSource = client.addAttachmentSource({
    id: TASK_MAP_SOURCE_ID,
    title: "进展图待办",
    icon: "ListChecks",
    pickerTitle: "进展图待办",
    searchPlaceholder: "进展图待办",
    search: taskMapSearchRpc,
  });
  const removeItem = client.addComposerItem({ id: "task-map-todo", Component: TaskMapComposerItem });
  return () => { removeItem(); removeSource(); };
}
