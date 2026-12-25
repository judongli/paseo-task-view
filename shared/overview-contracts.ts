import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { leaderRosterEntrySchema } from "./secretary-contracts";
import {
  stepWaitingNotes,
  thingLedgerStatus,
  isThingAccepted,
  isThingClosed,
  stepStatusSchema,
  type RouteBook,
  type Thing,
} from "./route-contracts";

/** One thing (事) reduced to what the overview needs: no goals, reports or decisions. */
export const overviewThingSchema = z.object({
  id: z.string(),
  title: z.string(),
  status: z.enum(["advancing", "waiting", "pending_review", "paused", "ended"]),
  /** "现在怎样" */
  summary: z.string(),
  waiting: z.array(z.string()),
  steps: z.array(z.object({ title: z.string(), status: stepStatusSchema })),
});
export type OverviewThing = z.infer<typeof overviewThingSchema>;

export const overviewLeaderSchema = z.object({
  entry: leaderRosterEntrySchema.omit({ plan: true }),
  /** Open things only: closed and accepted ones are history. */
  things: z.array(overviewThingSchema),
  focusThingId: z.string().nullable(),
});
export type OverviewLeader = z.infer<typeof overviewLeaderSchema>;

/** Every Leader's roster entry plus a digest of its route book, in one read-only call. */
export const getLeaderOverviewRpc = defineRpc({
  name: "overview.get",
  input: z.object({}),
  output: z.object({ leaders: z.array(overviewLeaderSchema) }),
});

export function digestThing(thing: Thing): OverviewThing {
  return {
    id: thing.id,
    title: thing.title,
    status: thingLedgerStatus(thing),
    summary: thing.summary,
    waiting: stepWaitingNotes(thing),
    steps: thing.steps.map(({ title, status }) => ({ title, status })),
  };
}

export function digestOpenThings(book: Pick<RouteBook, "things" | "focusThingId">): {
  things: OverviewThing[];
  focusThingId: string | null;
} {
  const open = book.things.filter((thing) => !isThingClosed(thing) && !isThingAccepted(thing));
  const focus = open.find((thing) => thing.id === book.focusThingId) ?? open[0];
  return { things: open.map(digestThing), focusThingId: focus?.id ?? null };
}
