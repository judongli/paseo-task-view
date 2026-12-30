import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Office } from "../server/office.ts";
import {
  OFFICE_MAX_IMAGE_BYTES,
  OFFICE_MAX_IMAGES,
  OFFICE_MAX_IMAGES_TOTAL_BYTES,
  officeEntrySchema,
  officeImageAttachmentSchema,
  officeSendRpc,
  officeStateSchema,
} from "../shared/office.ts";

const PNG_HEADER = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG_HEADER = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
const WEBP_HEADER = Buffer.from("RIFF\x24\x00\x00\x00WEBPVP8 ", "latin1");
const GIF89_HEADER = Buffer.from("GIF89a\x01\x00\x01\x00", "latin1");
const GIF87_HEADER = Buffer.from("GIF87a\x01\x00\x01\x00", "latin1");

function makeImage(mimeType, header, totalBytes = Math.max(header.length, 32), fill = 0x42) {
  const buf = Buffer.alloc(totalBytes, fill);
  header.copy(buf, 0);
  return { mimeType, data: buf.toString("base64") };
}

const PNG = makeImage("image/png", PNG_HEADER, 48, 0x11);
const JPEG = makeImage("image/jpeg", JPEG_HEADER, 48, 0x22);
const WEBP = makeImage("image/webp", WEBP_HEADER, 48, 0x33);
const GIF = makeImage("image/gif", GIF89_HEADER, 48, 0x44);
const GIF87 = makeImage("image/gif", GIF87_HEADER, 48, 0x55);

const direct = "请文档目录导航负责人来讲方案";
const invitation = (consent = direct, id = "L") => ({
  text: "我来邀请。",
  invite: { id, consent, invitation: "请直接开讲", background: "评审新方案" },
});

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "office-img-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "room.json");
  let room = new Office(file);
  const agents = [
    { id: "S", labels: { "paseo.role": "secretary" } },
    { id: "L", workspaceId: "w" },
    { id: "B", workspaceId: "b" },
  ];
  const workspaces = [{ id: "w", title: "文档目录导航" }, { id: "b", title: "打包" }];
  const sends = [];
  const page = { entries: [], agent: { status: "idle" } };
  const host = {
    workspaces: { list: async () => ({ entries: workspaces }) },
    agents: {
      list: async () => ({ entries: agents.map(agent => ({ agent })) }),
      ref: id => ({
        send: async (text, options) => {
          sends.push({ id, text, options });
          if (host.fail) throw new Error("transport failure");
          page.agentId = id;
          page.entries = [{
            turnId: options.messageId + "-turn",
            item: { type: "user_message", text, clientMessageId: options.messageId },
          }];
        },
        timeline: { refetch: async () => page },
      }),
    },
  };
  const get = () => room.get(host);
  const submit = input => room.send(host, input);
  const data = () => JSON.parse(sends.at(-1).text.split("\n").at(-1));
  const answer = (payload, ts) => {
    const round = sends.at(-1).options.messageId;
    page.entries.push({
      turnId: round + "-turn",
      ...(ts ? { timestamp: ts } : {}),
      item: {
        type: "assistant_message",
        text: "\n\n---\n\n" + JSON.stringify({ round, ...payload }),
      },
    });
  };
  const reply = payload => {
    answer(payload);
    return get();
  };
  return {
    file,
    submit,
    restart: () => { room = new Office(file); },
    host,
    agents,
    workspaces,
    sends,
    page,
    get,
    data,
    answer,
    reply,
  };
}

test("officeSendRpc validates image formats, signatures, count, decoded size limits, empty send and prepare", () => {
  // Valid formats: png, jpeg, webp, gif (89a & 87a), pure image with text="" and whitespace
  const parsed = officeSendRpc.input.parse({
    text: "   ",
    target: "secretary",
    images: [PNG, JPEG, WEBP, GIF, GIF87, PNG],
  });
  assert.equal(parsed.text, "");
  assert.equal(parsed.images.length, OFFICE_MAX_IMAGES);

  // Wire null for images with non-empty text normalizes to undefined
  assert.equal(officeSendRpc.input.parse({ text: "你好", target: "secretary", images: null }).images, undefined);

  // Empty send rejected
  assert.throws(() => officeSendRpc.input.parse({ text: "", target: "secretary" }));
  assert.throws(() => officeSendRpc.input.parse({ text: "   ", target: "secretary" }));
  assert.throws(() => officeSendRpc.input.parse({ text: "", target: "secretary", images: null }));
  assert.throws(() => officeSendRpc.input.parse({ text: "有字", target: "secretary", images: [] }));
  assert.throws(() => officeSendRpc.input.parse({ text: "", target: "secretary", images: [] }));

  // Count limit (> 6)
  assert.throws(() => officeSendRpc.input.parse({
    text: "",
    target: "secretary",
    images: [PNG, PNG, PNG, PNG, PNG, PNG, PNG],
  }));

  // Prepare with images forbidden
  assert.throws(() => officeSendRpc.input.parse({
    text: "继续备讲",
    target: "L",
    prepare: "entry-1",
    images: [PNG],
  }));

  // Unsupported MIME types
  for (const mimeType of ["image/svg+xml", "image/bmp", "application/octet-stream"]) {
    assert.throws(() => officeImageAttachmentSchema.parse({ mimeType, data: PNG.data }));
  }

  // Signature mismatches & truncated headers
  assert.throws(() => officeImageAttachmentSchema.parse({ mimeType: "image/jpeg", data: PNG.data }));
  assert.throws(() => officeImageAttachmentSchema.parse({ mimeType: "image/png", data: JPEG.data }));
  assert.throws(() => officeImageAttachmentSchema.parse({ mimeType: "image/webp", data: GIF.data }));
  assert.throws(() => officeImageAttachmentSchema.parse({ mimeType: "image/gif", data: WEBP.data }));
  assert.throws(() => officeImageAttachmentSchema.parse({
    mimeType: "image/png",
    data: Buffer.from("not-an-image").toString("base64"),
  }));
  assert.throws(() => officeImageAttachmentSchema.parse({
    mimeType: "image/png",
    data: PNG_HEADER.subarray(0, 7).toString("base64"),
  }));
  assert.throws(() => officeImageAttachmentSchema.parse({
    mimeType: "image/webp",
    data: WEBP_HEADER.subarray(0, 11).toString("base64"),
  }));

  // Invalid base64 (data URI, whitespace, bad length, non-canonical trailing bits, extra fields)
  assert.throws(() => officeImageAttachmentSchema.parse({
    mimeType: "image/png",
    data: `data:image/png;base64,${PNG.data}`,
  }));
  assert.throws(() => officeImageAttachmentSchema.parse({
    mimeType: "image/png",
    data: `${PNG.data.slice(0, 8)}\n${PNG.data.slice(8)}`,
  }));
  assert.throws(() => officeImageAttachmentSchema.parse({
    mimeType: "image/png",
    data: PNG.data.slice(0, -1),
  }));
  assert.throws(() => officeImageAttachmentSchema.parse({
    mimeType: "image/jpeg",
    data: Buffer.from([0xff, 0xd8, 0xff, 0x00]).toString("base64").slice(0, -3) + "B==",
  }));
  assert.throws(() => officeImageAttachmentSchema.parse({ ...PNG, extra: "nope" }));

  // Exact single-image 2 MiB boundary vs 2 MiB + 1 byte (same base64 length!)
  const exact2MiB = makeImage("image/png", PNG_HEADER, OFFICE_MAX_IMAGE_BYTES, 0x7a);
  const over2MiB = makeImage("image/png", PNG_HEADER, OFFICE_MAX_IMAGE_BYTES + 1, 0x7a);
  assert.equal(exact2MiB.data.length, over2MiB.data.length);
  assert.doesNotThrow(() => officeSendRpc.input.parse({ text: "", target: "secretary", images: [exact2MiB] }));
  assert.throws(() => officeSendRpc.input.parse({ text: "", target: "secretary", images: [over2MiB] }));

  // Exact total 4 MiB boundary vs over 4 MiB
  assert.doesNotThrow(() => officeSendRpc.input.parse({
    text: "",
    target: "secretary",
    images: [exact2MiB, exact2MiB],
  }));
  assert.throws(() => officeSendRpc.input.parse({
    text: "",
    target: "secretary",
    images: [exact2MiB, exact2MiB, PNG],
  }));
  const onePointFiveMiB = makeImage("image/jpeg", JPEG_HEADER, Math.floor(OFFICE_MAX_IMAGES_TOTAL_BYTES / 3) + 1024, 0x6b);
  assert.throws(() => officeSendRpc.input.parse({
    text: "",
    target: "secretary",
    images: [onePointFiveMiB, onePointFiveMiB, onePointFiveMiB],
  }));

  // OfficeEntry imageCount schema
  assert.equal(officeEntrySchema.parse({ id: "1", role: "user", name: "我", text: "[附带 2 张图片]", imageCount: 2 }).imageCount, 2);
  assert.equal(officeEntrySchema.parse({ id: "1", role: "user", name: "我", text: "你好", imageCount: null }).imageCount, undefined);
  assert.throws(() => officeEntrySchema.parse({ id: "1", role: "user", name: "我", text: "你好", imageCount: 0 }));
});

test("secretary receives pure-image and text+image without persisting base64 or leaking to invited leader", async t => {
  const f = await fixture(t);

  // 1. Pure-image message to secretary
  const sent = await f.submit({ text: "", target: "secretary", images: [PNG, JPEG] });
  officeStateSchema.parse(sent);
  assert.equal(sent.busy, true);
  assert.equal(f.sends.length, 1);
  assert.equal(f.sends[0].id, "S");
  assert.equal(f.sends[0].options.activeTurnBehavior, "queue");
  assert.deepEqual(f.sends[0].options.images, [PNG, JPEG]);

  // Pure-image entry is distinguishable in state via imageCount and not duplicated in missed
  const userEntry = sent.entries.at(-1);
  assert.equal(userEntry.role, "user");
  assert.equal(userEntry.text, "");
  assert.equal(userEntry.imageCount, 2);
  assert.deepEqual(f.data().missed, []);
  assert.equal(f.data().text, "");
  assert.equal(f.data().imageCount, 2);

  // No base64 in prompt, returned state, or persisted disk file
  const disk = await readFile(f.file, "utf8");
  for (const surface of [f.sends[0].text, JSON.stringify(sent), disk]) {
    assert.ok(!surface.includes(PNG.data));
    assert.ok(!surface.includes(JPEG.data));
  }

  // Pure-image message cannot authorize an invitation
  const rejectedInvite = await f.reply(invitation(""));
  assert.ok(rejectedInvite.error);
  assert.equal(rejectedInvite.leader, null);
  assert.equal(f.sends.length, 1);

  // 2. Text + image with direct invite: images go ONLY to secretary, not to leader opening
  await f.submit({ text: direct, target: "secretary", images: [WEBP] });
  assert.equal(f.sends.at(-1).id, "S");
  assert.deepEqual(f.sends.at(-1).options.images, [WEBP]);
  assert.equal(f.data().direct.id, "L");
  await f.reply(invitation(direct));

  assert.equal(f.sends.at(-1).id, "L");
  assert.equal(f.sends.at(-1).options.images, undefined);
  assert.ok(!f.sends.at(-1).text.includes(WEBP.data));
  assert.ok(!(await readFile(f.file, "utf8")).includes(WEBP.data));
});

test("leader image delivery preserves progress, reference, preparation and resume without leaking images", async t => {
  const f = await fixture(t);
  await f.submit({ text: direct, target: "secretary" });
  await f.reply(invitation(direct));

  const steps = [{ text: "第一段" }, { text: "第二段" }];
  const markdown = "# 方案\n细节";
  const shown = await f.reply({
    text: "开讲",
    action: { kind: "show", title: "方案", markdown, steps, more: true },
  });
  const source = shown.entries.at(-1).id;

  // Prepare with images is rejected and never dispatches
  await assert.rejects(() => f.submit({ text: "继续备讲", target: "L", prepare: source, images: [PNG] }));
  assert.equal(f.sends.length, 2);

  // Start silent preparation normally (without images)
  const prep = await f.submit({ text: "继续备讲", target: "L", prepare: source });
  assert.equal(prep.preparing, source);
  assert.equal(f.sends.at(-1).options.images, undefined);

  // Send pure-image + reference + progress to Leader
  const asked = await f.submit({
    text: "",
    target: "L",
    reference: "图1",
    progress: { source, index: 1 },
    images: [GIF],
  });
  assert.equal(asked.busy, true);
  assert.equal(asked.preparing, source);
  assert.equal(f.sends.at(-1).id, "L");
  assert.deepEqual(f.sends.at(-1).options.images, [GIF]);
  assert.equal(f.data().reference, "图1");
  assert.equal(f.data().progress.index, 1);
  assert.equal(f.data().imageCount, 1);
  assert.equal(asked.entries.at(-1).imageCount, 1);
  assert.equal(asked.entries.at(-1).text, "引用：图1");
  assert.ok(!f.sends.at(-1).text.includes(GIF.data));

  await f.reply({ text: "看到了" });

  // Leader leaves -> automatic resume to secretary carries no images, missed retains imageCount
  await f.submit({ text: "可以结束了", target: "L" });
  const left = await f.reply({ text: "好的告辞", leave: true });
  assert.equal(left.leader, null);
  assert.equal(f.sends.at(-1).id, "S");
  assert.equal(f.sends.at(-1).options.images, undefined);
  const missedImg = f.data().missed.find(e => e.imageCount === 1);
  assert.ok(missedImg);
  assert.ok(missedImg.text.includes("引用：图1"));
  assert.ok(!f.sends.at(-1).text.includes(GIF.data));
});

test("single @secretary aside with images sends only to secretary while leader stays present", async t => {
  const f = await fixture(t);
  await f.submit({ text: direct, target: "secretary" });
  await f.reply(invitation(direct));
  await f.reply({ text: "方案已就绪" });

  // Single @secretary aside with pure image while Leader L is present
  const aside = await f.submit({ text: "", target: "secretary", images: [WEBP] });
  assert.equal(aside.leader.id, "L");
  assert.equal(aside.busy, true);
  assert.equal(f.sends.at(-1).id, "S");
  assert.deepEqual(f.sends.at(-1).options.images, [WEBP]);
  assert.deepEqual(f.data().session, { workspaceId: "w", agentId: "L" });
  assert.match(f.sends.at(-1).text, /主谈.*不得邀请/);
  assert.ok(!f.sends.at(-1).text.includes(WEBP.data));
  assert.equal(aside.entries.at(-1).imageCount, 1);

  await f.reply({ text: "已核对图片" });

  // Next turn back to Leader L has no images option, and sees the aside with imageCount in missed
  await f.submit({ text: "继续讲下一节", target: "L" });
  assert.equal(f.sends.at(-1).id, "L");
  assert.equal(f.sends.at(-1).options.images, undefined);
  const missedAside = f.data().missed.find(e => e.role === "user" && e.imageCount === 1);
  assert.ok(missedAside);
  assert.ok(!f.sends.at(-1).text.includes(WEBP.data));
});

test("send failures, invalid targets and expired-round recovery keep state clean without base64", async t => {
  const f = await fixture(t);

  // Wrong target with images does not send or append entry
  const wrongTarget = await f.submit({ text: "", target: "L", images: [PNG] });
  assert.ok(wrongTarget.error);
  assert.equal(f.sends.length, 0);
  assert.equal(wrongTarget.entries.length, 0);

  // Transport failure with images clears busy, sets error, persists no base64
  f.host.fail = true;
  const failed = await f.submit({ text: "看图", target: "secretary", images: [PNG] });
  assert.equal(failed.busy, false);
  assert.ok(failed.error);
  assert.equal(failed.entries.at(-1).imageCount, 1);
  assert.ok(!(await readFile(f.file, "utf8")).includes(PNG.data));
  f.host.fail = false;

  // Busy rejection while round is pending does not send images
  await f.submit({ text: "", target: "secretary", images: [JPEG] });
  const busy = await f.submit({ text: "", target: "secretary", images: [PNG] });
  assert.ok(busy.error);
  assert.equal(f.sends.length, 2);

  // Expired round recovery still matches promptDigest after restart
  const disk = JSON.parse(await readFile(f.file, "utf8"));
  const since = Date.now() - 11 * 60_000;
  disk.pending.since = since;
  await writeFile(f.file, JSON.stringify(disk));
  f.answer({ text: "已收到图片" }, new Date(since + 1000).toISOString());
  f.restart();
  const recovered = await f.get();
  officeStateSchema.parse(recovered);
  assert.equal(recovered.busy, false);
  assert.equal(recovered.entries.at(-1).text, "已收到图片");
  assert.ok(!(await readFile(f.file, "utf8")).includes(JPEG.data));
});
