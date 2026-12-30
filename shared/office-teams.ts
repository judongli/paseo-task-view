import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

const team = z.object({
  id: z.string(),
  name: z.string(),
  active: z.boolean(),
  title: z.string(),
  previous: z.string(),
  current: z.string(),
  acceptance: z.string(),
  next: z.string(),
  workers: z.array(z.object({
    unavailable: z.enum(["unassigned", "missing"]).optional(),
    id: z.string(), name: z.string(), active: z.boolean(), task: z.string(),
  })),
});

export type OfficeTeam = z.infer<typeof team>;

const root = z.object({
  workspaceId: z.string(), name: z.string(), familyIds: z.array(z.string()),
});
export type OfficeRoot = z.infer<typeof root>;

export const officeTeamsRpc = defineRpc({
  name: "office.teams",
  input: z.object({}),
  output: z.object({ roots: z.array(root) }),
});

export const officeTeamRpc = defineRpc({
  name: "office.team",
  input: z.object({
    workspaceId: z.string().min(1), leaderId: z.string().min(1), workerIds: z.array(z.string().min(1)),
  }),
  output: z.object({ team: team.nullable(), incomplete: z.boolean() }),
});
