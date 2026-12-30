import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

const key = z.string().regex(/^[a-f0-9]{24}$/);
const id = z.string().min(1).max(256).regex(/^[^/\\\x00-\x1f]+$/);
const offset = z.number().int().min(0).max(16_777_216).optional();
const context = z.union([z.strictObject({ workspaceId: id }), z.strictObject({ leaderId: id })]);
const input = z.discriminatedUnion("view", [
  z.strictObject({ view: z.literal("index"), context: context.optional(), offset }),
  z.strictObject({ view: z.literal("overview"), projectKey: key, section: z.enum(["knowledge", "history"]).optional(), keyword: z.string().trim().min(1).max(100).optional(), offset }),
  z.strictObject({ view: z.literal("source"), projectKey: key, sourceId: key, section: z.literal("knowledge").optional(), offset }),
]);
const page = { nextOffset: z.number().int().nonnegative().nullable() };
const project = z.object({
  projectKey: key, name: z.string(), tasks: z.number(), topics: z.number(), current: z.boolean(), global: z.boolean(),
});
const row = z.object({
  sourceId: key, kind: z.string(), title: z.string(), stage: z.string(), at: z.string(),
  workspaceId: z.string(), thingId: z.string(), leaderId: z.string(),
  matchOffset: z.number().int().nonnegative().optional(), snippet: z.string().optional(),
  reviewId: z.string().optional(),
  supersededBy: z.string().optional(), supersedes: z.string().optional(),
});
const output = z.discriminatedUnion("view", [
  z.object({ view: z.literal("index"), projectCount: z.number(), items: z.array(project), ...page }),
  z.object({ view: z.literal("overview"), items: z.array(row), ...page }),
  z.object({ view: z.literal("source"), item: row, content: z.string(), location: z.string(), ...page }),
]);

export type MemoryContext = z.infer<typeof context>;
export type MemoryBrowseInput = z.infer<typeof input>;
export type MemoryProject = z.infer<typeof project>;
export type MemoryRow = z.infer<typeof row>;
export const browseMemoryRpc = defineRpc({ name: "secretary.memory.browse", input, output });
