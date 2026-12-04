import { execCommand } from "@getpaseo/plugin/server";
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import type { DirEntry, GitChange } from "../shared/task-contracts";

const IGNORED_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  "target",
  ".next",
  ".turbo",
  ".cache",
  "__pycache__",
]);

const MAX_DIFF_CHARS = 80_000;
const MAX_FILE_BYTES = 120_000;

async function runGit(cwd: string, args: string[]): Promise<{ ok: boolean; stdout: string }> {
  try {
    const result = await execCommand("git", args, {
      cwd,
      timeout: 8_000,
      maxBuffer: 4 * 1024 * 1024,
    });
    return { ok: true, stdout: result.stdout };
  } catch {
    return { ok: false, stdout: "" };
  }
}

function confinePath(rootDir: string, relativePath: string): string {
  const root = path.resolve(rootDir);
  const target = path.resolve(root, relativePath);
  if (target !== root && !target.startsWith(root + path.sep)) {
    throw new Error("Path escapes the selected worktree directory.");
  }
  return target;
}

function parseNumstat(output: string, map: Map<string, { add: number; del: number }>) {
  for (const line of output.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const parts = line.split("\t");
    if (parts.length < 3) continue;
    const add = parts[0] === "-" ? 0 : Number.parseInt(parts[0], 10) || 0;
    const del = parts[1] === "-" ? 0 : Number.parseInt(parts[1], 10) || 0;
    const rawPath = parts.slice(2).join("\t").trim();
    // Handle rename format: old => new or dir/{old => new}
    const cleanPath = rawPath.includes(" => ")
      ? rawPath.replace(/\{[^{}]* => ([^{}]*)\}/g, "$1").split(" => ").pop()!.trim()
      : rawPath;
    const prev = map.get(cleanPath) ?? { add: 0, del: 0 };
    map.set(cleanPath, { add: prev.add + add, del: prev.del + del });
  }
}

export async function inspectDirectory(directory: string) {
  const resolved = path.resolve(directory);
  const fallbackName = path.basename(resolved) || resolved;
  try {
    const info = await stat(resolved);
    if (!info.isDirectory()) {
      return {
        exists: false,
        isGit: false,
        repoRoot: null,
        repoName: fallbackName,
        branch: null,
        changes: [] as GitChange[],
        totalAdditions: 0,
        totalDeletions: 0,
      };
    }
  } catch {
    return {
      exists: false,
      isGit: false,
      repoRoot: null,
      repoName: fallbackName,
      branch: null,
      changes: [] as GitChange[],
      totalAdditions: 0,
      totalDeletions: 0,
    };
  }

  const rootRes = await runGit(resolved, ["rev-parse", "--show-toplevel"]);
  if (!rootRes.ok || !rootRes.stdout.trim()) {
    return {
      exists: true,
      isGit: false,
      repoRoot: null,
      repoName: fallbackName,
      branch: null,
      changes: [] as GitChange[],
      totalAdditions: 0,
      totalDeletions: 0,
    };
  }

  const repoRoot = rootRes.stdout.trim();
  const repoName = path.basename(repoRoot) || fallbackName;

  const [branchRes, statusRes, diffUnstagedRes, diffStagedRes] = await Promise.all([
    runGit(repoRoot, ["rev-parse", "--abbrev-ref", "HEAD"]),
    runGit(repoRoot, ["status", "--porcelain=v1", "-uall"]),
    runGit(repoRoot, ["diff", "--numstat"]),
    runGit(repoRoot, ["diff", "--cached", "--numstat"]),
  ]);

  let branch = branchRes.ok ? branchRes.stdout.trim() : null;
  if (branch === "HEAD") {
    const shaRes = await runGit(repoRoot, ["rev-parse", "--short", "HEAD"]);
    branch = shaRes.ok && shaRes.stdout.trim() ? `detached@${shaRes.stdout.trim()}` : "HEAD";
  }

  const statsMap = new Map<string, { add: number; del: number }>();
  if (diffUnstagedRes.ok) parseNumstat(diffUnstagedRes.stdout, statsMap);
  if (diffStagedRes.ok) parseNumstat(diffStagedRes.stdout, statsMap);

  const changes: GitChange[] = [];
  for (const line of statusRes.stdout.split(/\r?\n/)) {
    if (line.length < 4) continue;
    const x = line[0];
    const y = line[1];
    let filePath = line.slice(3).trim();
    if (filePath.includes(" -> ")) {
      filePath = filePath.split(" -> ").pop()!.trim();
    }
    if (filePath.startsWith('"') && filePath.endsWith('"')) {
      filePath = filePath.slice(1, -1);
    }

    let status: GitChange["status"] = "M";
    if (x === "?" && y === "?") status = "?";
    else if (x === "A" || y === "A") status = "A";
    else if (x === "D" || y === "D") status = "D";
    else if (x === "R" || y === "R") status = "R";

    const st = statsMap.get(filePath) ?? { add: 0, del: 0 };
    changes.push({
      path: filePath,
      status,
      additions: st.add,
      deletions: st.del,
      staged: x !== " " && x !== "?",
    });
  }

  const totalAdditions = changes.reduce((sum, c) => sum + c.additions, 0);
  const totalDeletions = changes.reduce((sum, c) => sum + c.deletions, 0);

  return {
    exists: true,
    isGit: true,
    repoRoot,
    repoName,
    branch,
    changes: changes.slice(0, 200),
    totalAdditions,
    totalDeletions,
  };
}

export async function readGitDiff(
  directory: string,
  filePath: string,
  status: GitChange["status"],
): Promise<{ diff: string; truncated: boolean }> {
  const resolved = path.resolve(directory);
  const rootRes = await runGit(resolved, ["rev-parse", "--show-toplevel"]);
  const baseDir = rootRes.ok && rootRes.stdout.trim() ? rootRes.stdout.trim() : resolved;
  const safeAbs = confinePath(baseDir, filePath);

  if (status === "?") {
    try {
      const buf = await readFile(safeAbs);
      if (buf.subarray(0, 1024).includes(0)) {
        return { diff: `@@ 新建二进制文件 (${buf.length} bytes) @@`, truncated: false };
      }
      const text = buf.subarray(0, MAX_FILE_BYTES).toString("utf8");
      const lines = text.split(/\r?\n/);
      const formatted = [
        `--- /dev/null`,
        `+++ b/${filePath}`,
        `@@ -0,0 +1,${lines.length} @@`,
        ...lines.map((l) => `+${l}`),
      ].join("\n");
      const truncated = buf.length > MAX_FILE_BYTES || formatted.length > MAX_DIFF_CHARS;
      return {
        diff: formatted.slice(0, MAX_DIFF_CHARS),
        truncated,
      };
    } catch (err) {
      return {
        diff: `无法读取新文件：${err instanceof Error ? err.message : String(err)}`,
        truncated: false,
      };
    }
  }

  // Try git diff HEAD first (covers both staged and unstaged changes together)
  let res = await runGit(baseDir, ["diff", "HEAD", "--", filePath]);
  if (!res.ok || !res.stdout.trim()) {
    const unstaged = await runGit(baseDir, ["diff", "--", filePath]);
    const staged = await runGit(baseDir, ["diff", "--cached", "--", filePath]);
    const combined = [staged.stdout, unstaged.stdout].filter(Boolean).join("\n").trim();
    res = { ok: true, stdout: combined };
  }

  const raw = res.stdout.trim() || "(无文本差异或已恢复)";
  const truncated = raw.length > MAX_DIFF_CHARS;
  return {
    diff: truncated ? raw.slice(0, MAX_DIFF_CHARS) : raw,
    truncated,
  };
}

export async function listDirectoryEntries(
  directory: string,
  relativePath: string,
): Promise<{ relativePath: string; entries: DirEntry[] }> {
  const cleanRel = relativePath.replace(/^\/+|\/+$/g, "");
  const target = confinePath(directory, cleanRel);
  const dirents = await readdir(target, { withFileTypes: true });
  const entries: DirEntry[] = [];

  for (const d of dirents) {
    if (d.isDirectory() && IGNORED_DIRS.has(d.name)) continue;
    const childRel = cleanRel ? `${cleanRel}/${d.name}` : d.name;
    let size: number | null = null;
    if (!d.isDirectory()) {
      try {
        const st = await stat(path.join(target, d.name));
        size = st.size;
      } catch {
        size = null;
      }
    }
    entries.push({
      name: d.name,
      relativePath: childRel,
      isDirectory: d.isDirectory(),
      size,
    });
  }

  entries.sort((a, b) => {
    if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  return {
    relativePath: cleanRel,
    entries: entries.slice(0, 300),
  };
}

export async function readFilePreview(
  directory: string,
  relativePath: string,
): Promise<{
  relativePath: string;
  content: string;
  isBinary: boolean;
  truncated: boolean;
  size: number;
}> {
  const cleanRel = relativePath.replace(/^\/+/, "");
  const target = confinePath(directory, cleanRel);
  const info = await stat(target);
  if (!info.isFile()) {
    throw new Error("Target is not a file.");
  }
  const buf = await readFile(target);
  const sample = buf.subarray(0, 2048);
  const isBinary = sample.includes(0);
  if (isBinary) {
    return {
      relativePath: cleanRel,
      content: "",
      isBinary: true,
      truncated: false,
      size: info.size,
    };
  }
  const truncated = buf.length > MAX_FILE_BYTES;
  const content = buf.subarray(0, MAX_FILE_BYTES).toString("utf8");
  return {
    relativePath: cleanRel,
    content,
    isBinary: false,
    truncated,
    size: info.size,
  };
}
