import { createHash } from "node:crypto";
import { z } from "zod";
import { thingLedgerStatus, type RouteBook } from "../shared/route-contracts";
import { followupInput, type Batch } from "./secretary-followup";

export const leaderFollowupInput = followupInput.omit({ key: true }).extend({
  // The scheduler validates the ISO offset and calendar date. Keep the wire schema small.
  at: z.string().optional(),
  thingId: z.string().trim().min(1).optional(),
  stepId: z.string().min(1).optional(),
}).strict();

// Reconstruct keys from the live book. No second copy of the route or its status.
// A replan records a decision even if every replacement reused its old ID and title.
export function leaderTargets(book: RouteBook, workspaceId: string, agentId: string) {
  const targets = new Map<string, { thingId: string; stepId: string }>();
  if (book.taskRootWorkspaceId !== workspaceId) return targets;
  for (const thing of book.things) {
    if (thingLedgerStatus(thing) !== "advancing" || thing.supersededBy || thing.acceptedAt) continue;
    // RouteStore anchors a replan on the last retained step (null for a full
    // replacement). Only the following suffix inherits its new generation.
    const replans = new Map<string | null, number>();
    thing.decisions.forEach((decision, index) => {
      if (decision.text.startsWith("换做法：")) replans.set(decision.stepId ?? null, index);
    });
    let generation = replans.get(null) ?? -1;
    for (const step of thing.steps) {
      const stepGeneration = generation;
      generation = Math.max(generation, replans.get(step.id) ?? -1);
      if (step.status === "done") continue;
      const key = createHash("sha256").update(JSON.stringify([
        workspaceId, agentId, thing.id, thing.createdAt, stepGeneration,
        step.id, step.title, step.handoff,
        step.acceptanceCriteria.map(c => [c.id, c.text, c.kind, c.description, c.howToVerify]),
      ])).digest("hex");
      targets.set(key, { thingId: thing.id, stepId: step.id });
    }
  }
  return targets;
}

export function describeAlarms(batch: Batch, targets: ReturnType<typeof leaderTargets>) {
  return batch.flatMap(({ key, at, reason }) => {
    const target = targets.get(key);
    return target ? [{ ...target, at, reason }] : [];
  });
}
