export type FileLinkTarget = { path: string; lineStart?: number };

const EXTERNAL = /^(?:https?|mailto|tel|sms|data|javascript|ftp|wss?|blob|about|vscode|paseo):/i;

function normalize(path: string): string {
  const out: string[] = [];
  for (const part of path.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") out.pop();
    else out.push(part);
  }
  return out.join("/");
}

/**
 * Turns a Markdown link target into a file for the host preview, or null when it is
 * an ordinary link. Paths inside the Leader's workspace become workspace-relative.
 */
export function resolveFileLink(rawHref: string, workspaceDirectory: string | null | undefined): FileLinkTarget | null {
  let href = rawHref.trim();
  if (!href || href.startsWith("#") || href.startsWith("//")) return null;
  if (href.startsWith("file://")) href = href.slice("file://".length);
  else if (EXTERNAL.test(href)) return null;

  let lineStart: number | undefined;
  const hash = /#L(\d+)(?:-L?\d+)?$/.exec(href);
  if (hash) { lineStart = Number(hash[1]); href = href.slice(0, hash.index); }
  else {
    const colon = /:(\d+)(?::\d+)?$/.exec(href);
    if (colon) { lineStart = Number(colon[1]); href = href.slice(0, colon.index); }
  }
  href = href.split("?")[0];
  try { href = decodeURI(href); } catch { /* keep the raw path */ }
  if (!href || href.endsWith("/")) return null;

  const root = workspaceDirectory ? `/${normalize(workspaceDirectory)}` : null;
  let relative: string;
  if (href.startsWith("/")) {
    const abs = `/${normalize(href)}`;
    if (root && abs.startsWith(`${root}/`)) relative = abs.slice(root.length + 1);
    else return { path: abs, ...(lineStart ? { lineStart } : {}) };
  } else {
    if (!root) return null;
    relative = normalize(href);
    if (!relative || href.startsWith("..")) {
      const abs = `/${normalize(`${root}/${href}`)}`;
      return { path: abs, ...(lineStart ? { lineStart } : {}) };
    }
  }
  return { path: relative, ...(lineStart ? { lineStart } : {}) };
}
