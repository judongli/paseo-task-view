import { createHash } from "node:crypto";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

// Real screenshots the Leader mentions by local path. The path is read once,
// when the document is shown; the browser only ever asks for an opaque id.
const MAX_BYTES = 12 * 1024 * 1024;
const LOCAL_IMAGE = /(!\[(?:\\.|[^\]\\])*\]\()(\/[^)\s]+\.(?:png|jpe?g|webp|gif))(\))/gi;
const ID = /^[a-f0-9]{16}$/;

function sniff(buf: Buffer): string | undefined {
  if (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf.length > 12 && buf.toString("latin1", 0, 4) === "RIFF" && buf.toString("latin1", 8, 12) === "WEBP") return "image/webp";
  if (buf.length > 6 && /^GIF8[79]a/.test(buf.toString("latin1", 0, 6))) return "image/gif";
}

export function officeMedia(dir = path.join(tmpdir(), "paseo-office-media")) {
  async function register(file: string) {
    const info = await stat(file);
    if (!info.isFile() || info.size > MAX_BYTES) throw new Error("unusable image");
    const buf = await readFile(file);
    const mime = sniff(buf);
    if (!mime) throw new Error("not an image");
    const id = createHash("sha256").update(buf).digest("hex").slice(0, 16);
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, id), buf);
    return id;
  }

  // Rewrites `![alt](/abs/path.png)` to `![alt](media:<id>)`. A path that can't
  // be used becomes media:missing so the board shows a placeholder, not a hole.
  async function rewrite(markdown: string) {
    const paths = new Set(Array.from(markdown.matchAll(LOCAL_IMAGE), m => m[2]));
    const ids = new Map<string, string>();
    await Promise.all(Array.from(paths, async file => {
      ids.set(file, await register(file).catch(() => "missing"));
    }));
    return markdown.replace(LOCAL_IMAGE, (_, head, file, tail) => `${head}media:${ids.get(file)}${tail}`);
  }

  async function read(id: string) {
    if (!ID.test(id)) throw new Error("unknown media");
    const buf = await readFile(path.join(dir, id));
    const mime = sniff(buf);
    if (!mime) throw new Error("unknown media");
    return { dataUrl: `data:${mime};base64,${buf.toString("base64")}` };
  }

  return { rewrite, read };
}

export const sharedOfficeMedia = officeMedia();
