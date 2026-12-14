import assert from "node:assert/strict";
import { test } from "node:test";
import { createReviewPasteQueue, isReviewPasteTarget, reviewPasteFiles } from "../client/review-image-paste.ts";
import { MAX_REVIEW_IMAGE_BYTES, MAX_REVIEW_IMAGES, MAX_REVIEW_TOTAL_BYTES } from "../shared/plan-contracts.ts";

const png = { name: "preview.png", size: 10, type: "image/png" };

test("paste capture follows the rejection area without falling back from an unrelated event target", () => {
  const input = { tagName: "TEXTAREA" };
  const other = { tagName: "TEXTAREA" };
  const doc = { activeElement: input, body: {} };
  const area = { contains: (target) => target === input };
  assert.equal(isReviewPasteTarget(area, input, doc), true);
  assert.equal(isReviewPasteTarget(area, doc.body, doc), true);
  assert.equal(isReviewPasteTarget(area, globalThis, doc), true);
  assert.equal(isReviewPasteTarget(area, other, doc), false);
  assert.equal(isReviewPasteTarget(null, input, doc), false);
  doc.activeElement = other;
  assert.equal(isReviewPasteTarget(area, doc, doc), false);
  assert.equal(isReviewPasteTarget(area, doc.body, doc), false);
});

test("clipboard items take precedence over files and file extensions cover missing MIME metadata", () => {
  const fileItem = (file, type) => ({ kind: "file", type, getAsFile: () => file });
  const { files, unsupported } = reviewPasteFiles({
    items: [
      { kind: "string", type: "text/html" },
      fileItem(png),
      fileItem({ type: "", name: "photo.JPG" }),
      fileItem({ type: "application/octet-stream", name: "preview.WebP" }),
      fileItem({ type: "" }, "image/gif"),
      fileItem({ type: "image/svg+xml", name: "fake.png" }),
    ],
    files: [png],
  });
  assert.deepEqual(files.map(({ mimeType }) => mimeType), ["image/png", "image/jpeg", "image/webp", "image/gif"]);
  assert.equal(unsupported, true);
  const fallback = reviewPasteFiles({
    items: [fileItem(null), { kind: "file", getAsFile() { throw new Error("Unavailable"); } }],
    files: [png, { type: "", name: "image.jpeg" }],
  });
  assert.deepEqual(fallback.files.map(({ mimeType }) => mimeType), ["image/png", "image/jpeg"]);
});

function fixture() {
  const readers = [];
  const updates = [];
  const queue = createReviewPasteQueue((state) => updates.push(state), () => {
    const reader = {
      readAsDataURL() {},
      resolve(data) { this.result = "data:image/png;base64," + data; this.onload(); },
      abort() { this.aborted = true; this.onabort(); },
    };
    readers.push(reader);
    return reader;
  });
  return { queue, readers, updates, latest: () => updates.at(-1) };
}

test("text paste is untouched and concurrent reads reserve count slots while preserving paste order", () => {
  const { queue, readers, latest } = fixture();
  assert.equal(queue.paste({ items: [{ kind: "string", type: "text/plain" }] }), false);
  assert.equal(latest(), undefined);
  assert.equal(queue.paste({ files: [png, png] }), true);
  queue.paste({ files: [png, png, png] });
  assert.equal(readers.length, MAX_REVIEW_IMAGES);
  assert.equal(latest().reading, true);
  assert.match(latest().error, /最多/);
  readers[1].resolve("Yg==");
  readers[0].resolve("YQ==");
  readers[3].resolve("ZA==");
  readers[2].resolve("Yw==");
  assert.equal(latest().reading, false);
  assert.deepEqual(latest().images.map(({ data }) => data), ["YQ==", "Yg==", "Yw==", "ZA=="]);
  queue.remove(latest().images[1].id);
  assert.deepEqual(latest().images.map(({ data }) => data), ["YQ==", "Yw==", "ZA=="]);
  queue.paste({ files: [png] });
  assert.equal(readers.length, MAX_REVIEW_IMAGES + 1);
  assert.equal(latest().error, null);
});

test("byte limits apply before reads and count in-flight files; failed reads release reservations", () => {
  const { queue, readers, latest } = fixture();
  const paste = (size) => queue.paste({ files: [{ ...png, size }] });
  paste(0);
  paste(MAX_REVIEW_IMAGE_BYTES + 1);
  assert.equal(readers.length, 0);
  assert.match(latest().error, /单张/);
  paste(MAX_REVIEW_IMAGE_BYTES);
  paste(MAX_REVIEW_TOTAL_BYTES - MAX_REVIEW_IMAGE_BYTES);
  paste(1);
  assert.equal(readers.length, 2);
  assert.match(latest().error, /总大小/);
  readers[1].onerror();
  assert.match(latest().error, /读取/);
  paste(1);
  assert.equal(readers.length, 3);
});

test("busy or unmount cancels pending reads; clear also discards previews and ignores stale completions", () => {
  const { queue, readers, updates, latest } = fixture();
  queue.paste({ files: [png, png] });
  readers[0].resolve("YQ==");
  const before = updates.length;
  queue.cancelReads();
  assert.equal(readers[1].aborted, true);
  readers[1].resolve("Yg==");
  assert.equal(updates.length, before);
  queue.publish();
  assert.equal(latest().reading, false);
  assert.equal(latest().images.length, 1);
  queue.paste({ files: [png] });
  queue.clear();
  queue.paste({ files: [png] });
  readers[2].resolve("Yw==");
  assert.deepEqual(latest(), { images: [], reading: true, error: null });
  readers[3].resolve("ZA==");
  assert.deepEqual(latest().images.map(({ data }) => data), ["ZA=="]);
});
