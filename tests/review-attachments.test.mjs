import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rename, rm, stat, symlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { RouteStore } from "../server/route-store.ts";
import { buildReviewFeedbackMessage, reviewRecipient } from "../server/review-attachments.ts";
import { reviewImagesSchema } from "../shared/plan-contracts.ts";

// One-pixel images, each encoded by its corresponding codec.
const png = { mimeType: "image/png", data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR42mNgAAAAAgAB5Sfe/AAAAABJRU5ErkJggg==" };
const jpeg = { mimeType: "image/jpeg", data: "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACP/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AP7//2Q==" };
const gif = { mimeType: "image/gif", data: "R0lGODdhAQABAIEAAAAAAAAAAAAAAAAAACwAAAAAAQABAAAIBAABBAQAOw==" };
const webp = { mimeType: "image/webp", data: "UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAUAmJaQAA3AA/v02aAA=" };
const images = [png, jpeg, gif, webp];
const rootId = "task";
const submission = {
  criteriaResults: [{ id: "preview", passed: false, evidence: "Preview available." }],
  report: { summary: "Ready for review." },
};

async function fixture(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "review-images-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = new RouteStore(directory);
  await store.createThing(rootId, {
    title: "Preview",
    goal: "Render a preview",
    acceptanceCriteria: [{ id: "preview", kind: "manual", text: "Check layout" }],
    steps: [{ id: "build", title: "Preview renders", handoff: "A rendered preview" }],
  });
  await store.stepAction(rootId, { stepId: "build", action: "complete", summary: "Rendered." });
  const { book: plan, thing } = await store.submitReview(rootId, submission, "author");
  const input = { reviewId: thing.reviewId, approved: false, images };
  return { store, plan, input, directory, assets: path.join(directory, "review-attachments") };
}

test("rejection stores private image files, persists paths only, and clears references on resubmission", async (t) => {
  const { store, input, directory, assets } = await fixture(t);
  const rejected = await store.reviewThing(rootId, { ...input, comment: "  Fix spacing  " });
  const [node] = rejected.things;
  assert.equal(node.reviewStatus, "rejected");
  assert.equal(node.reviewAgentId, "author");
  const paths = node.rejectionImagePaths;
  assert.equal(paths.length, images.length);
  assert.equal(new Set(paths).size, images.length);
  assert.deepEqual(node.failureReason.split("\n"), ["Fix spacing", ...paths]);
  for (const [i, filename] of paths.entries()) {
    assert.ok(path.isAbsolute(filename));
    assert.equal(path.dirname(filename), assets);
    assert.match(path.basename(filename), /^[0-9a-f-]{36}\.(png|jpg|gif|webp)$/);
    assert.equal(await readFile(filename, "base64"), images[i].data);
    if (process.platform !== "win32") assert.equal((await stat(filename)).mode & 0o077, 0);
  }
  const persisted = await readFile(path.join(directory, rootId + ".json"), "utf8");
  for (const { data } of images) assert.ok(!persisted.includes(data));
  const reloaded = new RouteStore(directory);
  assert.deepEqual(await reloaded.getBook(rootId), rejected);
  const { thing } = await reloaded.submitReview(rootId, submission);
  assert.deepEqual(thing.rejectionImagePaths, []);
  assert.equal(thing.failureReason, null);
  assert.equal(thing.reviewStatus, "pending");
});

test("review images are limited by type, canonical base64, count, per-file bytes and combined bytes", () => {
  const maximum = { ...png, data: "A".repeat(4 * 1024 * 1024) };
  for (const invalid of [
    [...images, png], [{ ...png, mimeType: "image/svg+xml" }], [{ ...png, data: png.data + "!!" }],
    [{ ...png, data: maximum.data + "AAAA" }], [maximum, maximum, gif],
  ]) assert.equal(reviewImagesSchema.safeParse(invalid).success, false);
});

test("stale or approved reviews and malformed images create no files or state change", async (t) => {
  const { store, plan, input, directory } = await fixture(t);
  await assert.rejects(store.reviewThing(rootId, { ...input, reviewId: "stale" }), /reviewId/);
  await assert.rejects(store.reviewThing(rootId, { ...input, approved: true }), /验收通过/);
  const giant = Buffer.from(gif.data, "base64");
  giant.writeUInt16LE(65535, 6);
  for (const invalid of [
    { ...png, mimeType: "image/jpeg" },
    { ...gif, data: giant.toString("base64") },
    ...images.map(({ mimeType, data }) => ({ mimeType, data: Buffer.from(data, "base64").subarray(0, -4).toString("base64") })),
  ]) {
    await assert.rejects(store.reviewThing(rootId, { ...input, images: [png, invalid] }), /图片/);
  }
  assert.deepEqual(await readdir(directory), [rootId + ".json"]);
  assert.deepEqual(await store.getBook(rootId), plan);
});

test("rejection refuses a symlinked image directory and rolls back files on plan persistence failure", async (t) => {
  const { store, plan, input, directory, assets } = await fixture(t);
  const outside = path.join(directory, "outside");
  await mkdir(outside);
  await symlink(outside, assets, "dir");
  await assert.rejects(store.reviewThing(rootId, input), /目录/);
  assert.deepEqual(await readdir(outside), []);
  await rm(assets);
  // Block the atomic plan rename after the image writes have already completed.
  const destination = path.join(directory, rootId + ".json");
  await rename(destination, destination + ".original");
  await mkdir(destination);
  await assert.rejects(store.reviewThing(rootId, input));
  assert.deepEqual(await readdir(assets), []);
  assert.deepEqual(await store.getBook(rootId), plan);
});

test("Leader receives thing context, optional feedback and ordered absolute paths without inline data", async (t) => {
  for (const comment of [undefined, "Please check contrast"]) {
    const { store, input } = await fixture(t);
    const { things: [thing] } = await store.reviewThing(rootId, { ...input, comment });
    const message = buildReviewFeedbackMessage(thing);
    const [header, feedback, ...paths] = message.split("\n");
    for (const label of [thing.id, thing.title]) assert.ok(header.includes(label));
    assert.equal(feedback, comment ?? "用户打回修改");
    assert.deepEqual(paths, thing.rejectionImagePaths);
    for (const image of images) assert.ok(!message.includes(image.data));
  }
});

test("review images go only to the submitting Leader or an unambiguous legacy recipient", () => {
  const author = { workspaceId: rootId, id: "author" };
  const agents = [author, { ...author, id: "other", updatedAt: "2026-01-01" }];
  assert.equal(reviewRecipient(agents, rootId, "author"), "author");
  assert.equal(reviewRecipient(agents, rootId), undefined);
  assert.equal(reviewRecipient(agents, rootId, "missing"), undefined);
  assert.equal(reviewRecipient([author, { ...author, id: "worker", labels: { "paseo.parent-agent-id": "author" } }], rootId), "author");
  assert.equal(reviewRecipient([author], "different", "author"), undefined);
});
