import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const gitChangeSchema = z.object({
  path: z.string(),
  status: z.enum(["M", "A", "D", "R", "?"]),
  additions: z.number(),
  deletions: z.number(),
  staged: z.boolean(),
});
export type GitChange = z.infer<typeof gitChangeSchema>;

export const targetGroupSchema = z.enum(["current", "subagent", "manual"]);
export type TargetGroup = z.infer<typeof targetGroupSchema>;

export const explorerTargetSchema = z.object({
  directory: z.string(),
  label: z.string(),
  repoName: z.string(),
  branch: z.string().nullable(),
  isGit: z.boolean(),
  exists: z.boolean(),
  totalAdditions: z.number(),
  totalDeletions: z.number(),
  changeCount: z.number(),
  changes: z.array(gitChangeSchema),
  group: targetGroupSchema,
  workspaceId: z.string().nullable(),
  canDetach: z.boolean(),
});
export type ExplorerTarget = z.infer<typeof explorerTargetSchema>;

export const listTargetsRpc = defineRpc({
  name: "explorer.list_targets",
  input: z.object({
    workspaceId: z.string().min(1),
  }),
  output: z.object({
    targets: z.array(explorerTargetSchema),
  }),
});

export const attachTargetRpc = defineRpc({
  name: "explorer.attach_target",
  input: z.object({
    workspaceId: z.string().min(1),
    mode: z.enum(["existing", "new-worktree"]),
    projectPath: z.string().min(1),
    projectId: z.string().optional(),
    branchName: z.string().trim().optional(),
    baseBranch: z.string().trim().optional(),
  }),
  output: z.object({
    directory: z.string(),
    workspaceId: z.string().nullable(),
  }),
});

export const detachTargetRpc = defineRpc({
  name: "explorer.detach_target",
  input: z.object({
    workspaceId: z.string().min(1),
    directory: z.string().min(1),
  }),
  output: z.object({
    ok: z.boolean(),
  }),
});

export const readDiffRpc = defineRpc({
  name: "git.read_diff",
  input: z.object({
    directory: z.string().min(1),
    filePath: z.string().min(1),
    status: z.enum(["M", "A", "D", "R", "?"]),
  }),
  output: z.object({
    diff: z.string(),
    truncated: z.boolean(),
  }),
});

export const dirEntrySchema = z.object({
  name: z.string(),
  relativePath: z.string(),
  isDirectory: z.boolean(),
  size: z.number().nullable(),
});
export type DirEntry = z.infer<typeof dirEntrySchema>;

export const listDirectoryRpc = defineRpc({
  name: "fs.list_directory",
  input: z.object({
    directory: z.string().min(1),
    relativePath: z.string().default(""),
  }),
  output: z.object({
    relativePath: z.string(),
    entries: z.array(dirEntrySchema),
  }),
});

export const readFileRpc = defineRpc({
  name: "fs.read_file",
  input: z.object({
    directory: z.string().min(1),
    relativePath: z.string().min(1),
  }),
  output: z.object({
    relativePath: z.string(),
    content: z.string(),
    isBinary: z.boolean(),
    truncated: z.boolean(),
    size: z.number(),
  }),
});
