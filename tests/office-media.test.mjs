import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { officeMedia } from "../server/office-media.ts";

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 7)]);

function setup() {
  const dir = mkdtempSync(path.join(tmpdir(), "office-media-"));
  const file = (name, data) => { const p = path.join(dir, name); writeFileSync(p, data); return p; };
  return { dir, file, media: officeMedia(path.join(dir, "store")) };
}

test("local absolute image paths become stable media ids and read back as data URLs", async () => {
  const { file, media } = setup();
  const a = file("a.png", PNG);
  const out = await media.rewrite(`# 标题\n\n![前](${a})\n正文 ![x](https://e.com/x.png)`);
  const id = /!\[前\]\(media:([a-f0-9]{16})\)/.exec(out)?.[1];
  assert.ok(id, out);
  assert.match(out, /!\[x\]\(https:\/\/e\.com\/x\.png\)/);
  assert.equal((await media.rewrite(`![前](${a})`)), `![前](media:${id})`);
  const { dataUrl } = await media.read(id);
  assert.equal(dataUrl, `data:image/png;base64,${PNG.toString("base64")}`);
});

test("non-image, oversized, fake-signature and missing files never leak; id lookup rejects traversal", async () => {
  const { file, media } = setup();
  const txt = file("secret.png", Buffer.from("not really a png at all"));
  const dir = file("notes.txt", "hello");
  const big = file("big.png", Buffer.concat([PNG, Buffer.alloc(13 * 1024 * 1024)]));
  const out = await media.rewrite(`![a](${txt}) ![b](${dir}) ![c](${big}) ![d](/no/such.png)`);
  assert.equal(out.match(/media:missing/g).length, 3);
  assert.match(out, /\(.*notes\.txt\)/);
  await assert.rejects(media.read("../../etc/passwd"));
  await assert.rejects(media.read("missing"));
});

const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypisom"), Buffer.alloc(40, 1)]);

test("local video paths register as id.ext and stream back in offset chunks", async () => {
  const { file, media } = setup();
  const v = file("rec.mp4", Buffer.concat([MP4, Buffer.alloc(100, 9)]));
  const out = await media.rewrite(`![录屏](${v})`);
  const ref = /\(media:([a-f0-9]{16}\.mp4)\)/.exec(out)?.[1];
  assert.ok(ref, out);
  const total = MP4.length + 100;
  const a = await media.chunk(ref, 0, 64);
  assert.equal(a.size, total);
  assert.equal(a.mime, "video/mp4");
  assert.equal(Buffer.from(a.data, "base64").length, 64);
  const parts = [Buffer.from(a.data, "base64")];
  while (parts.reduce((n, p) => n + p.length, 0) < total) {
    const at = parts.reduce((n, p) => n + p.length, 0);
    parts.push(Buffer.from((await media.chunk(ref, at, 64)).data, "base64"));
  }
  assert.equal(Buffer.concat(parts).length, total);
  assert.equal((await media.chunk(ref, total, 64)).data, "");
  await assert.rejects(media.read(ref));
  const bogus = file("fake.mp4", Buffer.from("definitely not a movie, just text"));
  assert.match(await media.rewrite(`![x](${bogus})`), /media:missing/);
});

test("html fence with src= is registered; local images inside are inlined as data URLs", async () => {
  const { file, media } = setup();
  const img = file("logo.png", PNG);
  const page = file("demo.html", `<h1 id="t">Hi</h1><img src="${img}"><img src="/no/where.png">`);
  const out = await media.rewrite(`正文\n\n\`\`\`html id=demo src=${page}\n\`\`\`\n`);
  const ref = /```html id=demo src=media:([a-f0-9]{16}\.html)\n/.exec(out)?.[1];
  assert.ok(ref, out);
  const { dataUrl } = await media.read(ref);
  assert.ok(dataUrl.startsWith("data:text/html;base64,"));
  const html = Buffer.from(dataUrl.split(",")[1], "base64").toString();
  assert.ok(html.includes(`src="data:image/png;base64,${PNG.toString("base64")}"`));
  assert.ok(html.includes('src="/no/where.png"'));
  assert.match(await media.rewrite("```html src=/no/such.html\n```"), /src=media:missing/);
  assert.equal(await media.rewrite("```html\n<b>inline</b>\n```"), "```html\n<b>inline</b>\n```");
});
