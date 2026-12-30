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
