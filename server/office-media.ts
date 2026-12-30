import { createHash } from "node:crypto";
import { copyFile, mkdir, open, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

// Real files the Leader mentions by local path (screenshots, recordings, HTML demos).
// A path is read once, when the document is shown; the browser only asks for an opaque id.
const MAX_IMAGE = 12 * 1024 * 1024;
const MAX_HTML = 2 * 1024 * 1024;
const MAX_INLINE_IMAGE = 1024 * 1024;
const MAX_VIDEO = 200 * 1024 * 1024;
const VIDEO_MIME: Record<string, string> = { mp4: "video/mp4", mov: "video/quicktime", webm: "video/webm" };
const FILE_REF = /(!\[(?:\\.|[^\]\\])*\]\()(\/[^)\s]+\.(?:png|jpe?g|webp|gif|mp4|mov|webm))(\))/gi;
const HTML_SRC = /^( {0,3}`{3,}html\b[^\n]*?\bsrc=)(\/\S+?\.html?)(?=\s|$)/gim;
const HTML_IMAGE = /((?:src=|url\()(["']?))(\/[^"')\s]+\.(?:png|jpe?g|webp|gif))\2/gi;
const REF = /^[a-f0-9]{16}(?:\.(?:html|mp4|mov|webm))?$/;

function sniff(buf: Buffer): string | undefined {
  if (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf.length > 12 && buf.toString("latin1", 0, 4) === "RIFF" && buf.toString("latin1", 8, 12) === "WEBP") return "image/webp";
  if (buf.length > 6 && /^GIF8[79]a/.test(buf.toString("latin1", 0, 6))) return "image/gif";
}

function sniffVideo(head: Buffer): boolean {
  return head.toString("latin1", 4, 8) === "ftyp" || (head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3);
}

const digest = (data: string | Buffer) => createHash("sha256").update(data).digest("hex").slice(0, 16);

export function officeMedia(dir = path.join(tmpdir(), "paseo-office-media")) {
  async function put(name: string, data: Buffer | string) {
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, name), data);
    return name;
  }

  async function image(file: string) {
    const info = await stat(file);
    if (!info.isFile() || info.size > MAX_IMAGE) throw new Error("unusable image");
    const buf = await readFile(file);
    if (!sniff(buf)) throw new Error("not an image");
    return put(digest(buf), buf);
  }

  async function video(file: string) {
    const info = await stat(file);
    if (!info.isFile() || info.size > MAX_VIDEO) throw new Error("unusable video");
    const handle = await open(file, "r");
    const head = Buffer.alloc(12);
    await handle.read(head, 0, 12, 0).finally(() => handle.close());
    if (!sniffVideo(head)) throw new Error("not a video");
    const name = `${digest(`${file}:${info.size}:${info.mtimeMs}`)}${path.extname(file).toLowerCase()}`;
    await mkdir(dir, { recursive: true });
    await copyFile(file, path.join(dir, name));
    return name;
  }

  async function html(file: string) {
    const info = await stat(file);
    if (!info.isFile() || info.size > MAX_HTML) throw new Error("unusable html");
    let text = await readFile(file, "utf8");
    const files = new Set(Array.from(text.matchAll(HTML_IMAGE), m => m[3]));
    const urls = new Map<string, string>();
    await Promise.all(Array.from(files, async f => {
      const buf = await readFile(f).catch(() => undefined);
      const mime = buf && buf.length <= MAX_INLINE_IMAGE ? sniff(buf) : undefined;
      if (buf && mime) urls.set(f, `data:${mime};base64,${buf.toString("base64")}`);
    }));
    text = text.replace(HTML_IMAGE, (whole, head, quote, f) => urls.has(f) ? `${head}${urls.get(f)}${quote}` : whole);
    return put(`${digest(text)}.html`, text);
  }

  const register = (file: string) =>
    (/\.(?:mp4|mov|webm)$/i.test(file) ? video(file) : image(file)).catch(() => "missing");

  // `![alt](/abs/x.png|mp4)` and ```html src=/abs/x.html become media:<ref>. A file that
  // can't be used becomes media:missing so the board shows a placeholder, not a hole.
  async function rewrite(markdown: string) {
    const files = new Set(Array.from(markdown.matchAll(FILE_REF), m => m[2]));
    const pages = new Set(Array.from(markdown.matchAll(HTML_SRC), m => m[2]));
    const refs = new Map<string, string>();
    await Promise.all([
      ...Array.from(files, async f => refs.set(f, await register(f))),
      ...Array.from(pages, async f => refs.set(f, await html(f).catch(() => "missing"))),
    ]);
    return markdown
      .replace(FILE_REF, (_, head, f, tail) => `${head}media:${refs.get(f)}${tail}`)
      .replace(HTML_SRC, (_, head, f) => `${head}media:${refs.get(f)}`);
  }

  function locate(ref: string) {
    if (!REF.test(ref)) throw new Error("unknown media");
    return path.join(dir, ref);
  }

  // Images and HTML are small enough to send whole.
  async function read(ref: string) {
    const file = locate(ref);
    if (ref.endsWith(".html")) return { dataUrl: `data:text/html;base64,${(await readFile(file)).toString("base64")}` };
    if (path.extname(ref)) throw new Error("use chunk");
    const buf = await readFile(file);
    const mime = sniff(buf);
    if (!mime) throw new Error("unknown media");
    return { dataUrl: `data:${mime};base64,${buf.toString("base64")}` };
  }

  // Video goes over in offset slices; the browser stitches them into one blob.
  async function chunk(ref: string, offset: number, length: number) {
    const mime = VIDEO_MIME[path.extname(ref).slice(1)];
    if (!mime) throw new Error("unknown media");
    const file = locate(ref);
    const { size } = await stat(file);
    const handle = await open(file, "r");
    const buf = Buffer.alloc(Math.max(0, Math.min(length, size - offset)));
    await handle.read(buf, 0, buf.length, offset).finally(() => handle.close());
    return { data: buf.toString("base64"), size, mime };
  }

  return { rewrite, read, chunk };
}

export const sharedOfficeMedia = officeMedia();
