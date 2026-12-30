import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  OFFICE_IMAGE_HEIC_DECODE_ERROR,
  OFFICE_IMAGE_HTML_CHUNK_CHARS,
  OFFICE_IMAGE_MAX_COUNT,
  OFFICE_IMAGE_MAX_SINGLE_BYTES,
  OFFICE_IMAGE_MAX_TOTAL_BYTES,
  buildNativePickerHtml,
  compressImageIfNeeded,
  createChunkedImageReceiver,
  estimateDecodedBase64Bytes,
  extractClipboardImageFiles,
  extractFileListImages,
  fnv1a32,
  isExternalDraftReset,
  isInputFocusedForPaste,
  isValidBase64,
  normalizeImageMimeType,
  normalizeInputImageMimeType,
  readBlobAsDataUrl,
  stripDataUrlPrefix,
  validateAndMergeOfficeImages,
} from "../client/office-image-utils.ts";

function makeBase64OfDecodedBytes(byteCount) {
  return Buffer.alloc(byteCount, 0x61).toString("base64");
}

test("normalizeImageMimeType supports PNG/JPEG/WebP/GIF and rejects unsupported types", () => {
  assert.equal(normalizeImageMimeType("image/png"), "image/png");
  assert.equal(normalizeImageMimeType("image/jpg"), "image/jpeg");
  assert.equal(normalizeImageMimeType("IMAGE/JPEG"), "image/jpeg");
  assert.equal(normalizeImageMimeType("image/webp"), "image/webp");
  assert.equal(normalizeImageMimeType("image/gif"), "image/gif");
  assert.equal(normalizeImageMimeType("application/octet-stream", "photo.JPG"), "image/jpeg");
  assert.equal(normalizeImageMimeType("", "anim.WebP"), "image/webp");
  assert.equal(normalizeImageMimeType("image/svg+xml", "fake.png"), null);
  assert.equal(normalizeImageMimeType("image/heic", "pic.heic"), null);
  assert.equal(normalizeImageMimeType("text/plain", "notes.txt"), null);
});

test("stripDataUrlPrefix, isValidBase64, and estimateDecodedBase64Bytes work accurately", () => {
  const b64 = makeBase64OfDecodedBytes(10);
  const stripped = stripDataUrlPrefix(`data:image/png;base64,${b64}`);
  assert.equal(stripped.mimeType, "image/png");
  assert.equal(stripped.data, b64);
  assert.equal(isValidBase64(stripped.data), true);
  assert.equal(estimateDecodedBase64Bytes(stripped.data), 10);

  assert.equal(isValidBase64("not-base64!"), false);
  assert.equal(isValidBase64(""), false);
  assert.equal(estimateDecodedBase64Bytes("YQ=="), 1);
  assert.equal(estimateDecodedBase64Bytes("YWI="), 2);
  assert.equal(estimateDecodedBase64Bytes("YWJj"), 3);
});

test("validateAndMergeOfficeImages enforces 6-image count, 2MiB single, 4MiB total, and strips data URL prefix", () => {
  const small = makeBase64OfDecodedBytes(64);
  const res1 = validateAndMergeOfficeImages([], [
    { data: `data:image/png;base64,${small}`, mimeType: "image/png" },
  ]);
  assert.equal(res1.error, null);
  assert.equal(res1.added, 1);
  assert.equal(res1.images[0].data, small);
  assert.equal(res1.images[0].data.startsWith("data:"), false);

  // Max 6 count
  const seven = Array.from({ length: 7 }, () => ({ data: small, mimeType: "image/png" }));
  const resCount = validateAndMergeOfficeImages([], seven);
  assert.equal(resCount.images.length, OFFICE_IMAGE_MAX_COUNT);
  assert.equal(resCount.added, OFFICE_IMAGE_MAX_COUNT);
  assert.match(resCount.error, /最多/);

  // Single image > 2 MiB rejected
  const overSingle = makeBase64OfDecodedBytes(OFFICE_IMAGE_MAX_SINGLE_BYTES + 1);
  const resSingle = validateAndMergeOfficeImages([], [
    { data: overSingle, mimeType: "image/jpeg" },
  ]);
  assert.equal(resSingle.added, 0);
  assert.match(resSingle.error, /单张/);

  // Total > 4 MiB rejected while keeping earlier images
  const oneAndHalfMiB = makeBase64OfDecodedBytes(Math.floor(1.5 * 1024 * 1024));
  const resTotal = validateAndMergeOfficeImages(
    [
      { data: oneAndHalfMiB, mimeType: "image/jpeg" },
      { data: oneAndHalfMiB, mimeType: "image/jpeg" },
    ],
    [{ data: oneAndHalfMiB, mimeType: "image/jpeg" }],
  );
  assert.equal(resTotal.images.length, 2);
  assert.equal(resTotal.added, 0);
  assert.match(resTotal.error, /总大小/);

  // Unsupported MIME rejected
  const resBadMime = validateAndMergeOfficeImages([], [
    { data: small, mimeType: "image/svg+xml" },
  ]);
  assert.equal(resBadMime.added, 0);
  assert.match(resBadMime.error, /仅支持/);
});

test("isInputFocusedForPaste only matches focused composer input and never hijacks other inputs or rich editor", () => {
  const input = { tagName: "TEXTAREA" };
  const other = { tagName: "INPUT" };
  const richEditor = {
    closest: (sel) => (sel === "[data-memo-rich-editor]" ? {} : null),
  };
  const win = {};
  const doc = { activeElement: input, body: {} };

  assert.equal(isInputFocusedForPaste(input, input, doc, win), true);
  assert.equal(isInputFocusedForPaste(input, doc.body, doc, win), true);
  assert.equal(isInputFocusedForPaste(input, doc, doc, win), true);
  assert.equal(isInputFocusedForPaste(input, win, doc, win), true);
  assert.equal(isInputFocusedForPaste(input, other, doc, win), false);
  assert.equal(isInputFocusedForPaste(input, richEditor, doc, win), false);

  // Unfocused composer input must NOT capture paste
  doc.activeElement = other;
  assert.equal(isInputFocusedForPaste(input, input, doc, win), false);
  assert.equal(isInputFocusedForPaste(input, doc.body, doc, win), false);

  // Native / no-DOM / null ref safety
  assert.equal(isInputFocusedForPaste(null, input, doc, win), false);
  assert.equal(isInputFocusedForPaste(input, undefined, null, undefined), false);
});

test("extractClipboardImageFiles leaves plain text paste untouched and deduplicates items/files", () => {
  const plainText = extractClipboardImageFiles({
    items: [{ kind: "string", type: "text/plain" }],
    files: [],
  });
  assert.deepEqual(plainText, { files: [], unsupported: false });

  const png = { size: 120, type: "image/png", name: "shot.png" };
  const extracted = extractClipboardImageFiles({
    items: [
      { kind: "string", type: "text/html" },
      { kind: "file", type: "image/png", getAsFile: () => png },
      { kind: "file", type: "image/svg+xml", getAsFile: () => ({ size: 50, type: "image/svg+xml", name: "a.svg" }) },
      { kind: "file", type: "image/jpeg", getAsFile: () => { throw new Error("boom"); } },
    ],
    files: [png],
  });
  assert.equal(extracted.files.length, 1);
  assert.equal(extracted.files[0].mimeType, "image/png");
  assert.equal(extracted.unsupported, true);

  const listResult = extractFileListImages([
    { size: 100, type: "", name: "pic.jpeg" },
    { size: 100, type: "application/pdf", name: "doc.pdf" },
  ]);
  assert.equal(listResult.files.length, 1);
  assert.equal(listResult.files[0].mimeType, "image/jpeg");
  assert.equal(listResult.unsupported, true);
});

test("compressImageIfNeeded compresses oversized images iteratively and keeps small images or GIFs intact", async () => {
  const small = makeBase64OfDecodedBytes(1024);
  const kept = await compressImageIfNeeded({ data: small, mimeType: "image/png" });
  assert.equal(kept.data, small);
  assert.equal(kept.mimeType, "image/png");

  // GIF under 2MiB stays animated GIF
  const gif1MiB = makeBase64OfDecodedBytes(1024 * 1024);
  let canvasCreated = false;
  const keptGif = await compressImageIfNeeded(
    { data: gif1MiB, mimeType: "image/gif" },
    {
      createCanvas: () => {
        canvasCreated = true;
        return null;
      },
      createImage: () => null,
    },
  );
  assert.equal(canvasCreated, false);
  assert.equal(keptGif.mimeType, "image/gif");

  // Large PNG > 2 MiB gets compressed via canvas steps
  const hugePng = makeBase64OfDecodedBytes(OFFICE_IMAGE_MAX_SINGLE_BYTES + 200_000);
  const compactJpeg = makeBase64OfDecodedBytes(180_000);
  const seenQualities = [];
  const compressed = await compressImageIfNeeded(
    { data: hugePng, mimeType: "image/png" },
    {
      createCanvas: () => ({
        width: 0,
        height: 0,
        getContext: () => ({ drawImage() {} }),
        toDataURL(_mime, quality) {
          seenQualities.push(quality);
          // First attempt still too large, second attempt fits
          const out =
            seenQualities.length === 1
              ? makeBase64OfDecodedBytes(OFFICE_IMAGE_MAX_SINGLE_BYTES + 10_000)
              : compactJpeg;
          return `data:image/jpeg;base64,${out}`;
        },
      }),
      createImage: () => {
        const img = {
          onload: null,
          onerror: null,
          naturalWidth: 3200,
          naturalHeight: 2400,
          set src(_v) {
            queueMicrotask(() => img.onload?.());
          },
        };
        return img;
      },
    },
  );
  assert.equal(seenQualities.length, 2);
  assert.equal(compressed.mimeType, "image/jpeg");
  assert.equal(compressed.data, compactJpeg);

  // No DOM / native environment returns safely without throwing
  const noDom = await compressImageIfNeeded({ data: hugePng, mimeType: "image/png" });
  assert.equal(noDom.data, hugePng);
});

test("isExternalDraftReset distinguishes draft clear/switch from self-emit or single removal", () => {
  const imgA = { data: makeBase64OfDecodedBytes(30), mimeType: "image/png" };
  const imgB = { data: makeBase64OfDecodedBytes(45), mimeType: "image/jpeg" };
  const emitted = [imgA, imgB];

  // Self-emitted update is not a reset
  assert.equal(isExternalDraftReset([imgA], emitted, emitted), false);
  // Deleting one image in the same draft is not a reset
  assert.equal(isExternalDraftReset([imgA, imgB], [imgA], null), false);
  // Clearing draft externally IS a reset
  assert.equal(isExternalDraftReset([imgA], [], null), true);
  // Switching to a completely different draft's images IS a reset
  assert.equal(isExternalDraftReset([imgA], [imgB], null), true);
  // Empty -> empty is not a reset
  assert.equal(isExternalDraftReset([], [], null), false);
});

test("createChunkedImageReceiver reassembles chunks, verifies checksum/token, and revokes batches on reset", () => {
  const token = "tok-123";
  const received = [];
  const errors = [];
  const busyStates = [];
  const receiver = createChunkedImageReceiver(token, {
    onImage: (img) => received.push(img),
    onError: (err) => errors.push(err),
    onBusyChange: (b) => busyStates.push(b),
  });

  // Wrong token is ignored completely (no global hijacking)
  assert.equal(
    receiver.handleMessage({ kind: "office-img:error", token: "other-token", message: "hack" }),
    false,
  );
  assert.equal(errors.length, 0);

  // Valid multi-chunk transfer
  const payload = makeBase64OfDecodedBytes(OFFICE_IMAGE_HTML_CHUNK_CHARS + 500);
  const totalChunks = Math.ceil(payload.length / OFFICE_IMAGE_HTML_CHUNK_CHARS);
  assert.ok(totalChunks >= 2);

  receiver.handleMessage({ kind: "office-img:busy", token, busy: true });
  receiver.handleMessage({
    kind: "office-img:start",
    token,
    batchId: "b1",
    index: 0,
    mimeType: "image/webp",
    totalChunks,
    totalChars: payload.length,
  });
  for (let seq = 0; seq < totalChunks; seq++) {
    receiver.handleMessage({
      kind: "office-img:chunk",
      token,
      batchId: "b1",
      index: 0,
      seq,
      data: payload.slice(
        seq * OFFICE_IMAGE_HTML_CHUNK_CHARS,
        (seq + 1) * OFFICE_IMAGE_HTML_CHUNK_CHARS,
      ),
    });
  }
  receiver.handleMessage({
    kind: "office-img:end",
    token,
    batchId: "b1",
    index: 0,
    checksum: fnv1a32(payload),
  });
  receiver.handleMessage({ kind: "office-img:busy", token, busy: false });

  assert.deepEqual(busyStates, [true, false]);
  assert.equal(errors.length, 0);
  assert.equal(received.length, 1);
  assert.equal(received[0].mimeType, "image/webp");
  assert.equal(received[0].data, payload);

  // Corrupted checksum is rejected
  const small = makeBase64OfDecodedBytes(32);
  receiver.handleMessage({
    kind: "office-img:start",
    token,
    batchId: "b2",
    index: 0,
    mimeType: "image/png",
    totalChunks: 1,
    totalChars: small.length,
  });
  receiver.handleMessage({
    kind: "office-img:chunk",
    token,
    batchId: "b2",
    index: 0,
    seq: 0,
    data: small,
  });
  receiver.handleMessage({
    kind: "office-img:end",
    token,
    batchId: "b2",
    index: 0,
    checksum: fnv1a32(small) ^ 1,
  });
  assert.equal(received.length, 1);
  assert.match(errors.at(-1), /校验失败/);

  // Draft reset revokes in-flight batchId so remaining images in the same batch cannot leak
  receiver.handleMessage({
    kind: "office-img:start",
    token,
    batchId: "b3",
    index: 0,
    mimeType: "image/png",
    totalChunks: 1,
    totalChars: small.length,
  });
  receiver.reset();
  // Next image from revoked batch b3 is silently ignored
  receiver.handleMessage({
    kind: "office-img:start",
    token,
    batchId: "b3",
    index: 1,
    mimeType: "image/png",
    totalChunks: 1,
    totalChars: small.length,
  });
  receiver.handleMessage({
    kind: "office-img:chunk",
    token,
    batchId: "b3",
    index: 1,
    seq: 0,
    data: small,
  });
  receiver.handleMessage({
    kind: "office-img:end",
    token,
    batchId: "b3",
    index: 1,
    checksum: fnv1a32(small),
  });
  assert.equal(received.length, 1);
});

test("buildNativePickerHtml is CSP-safe, fixed-height, escapes token, and uses window.parent.postMessage", () => {
  const html = buildNativePickerHtml({ token: "tok</script><img onerror=1>", size: 28 });
  assert.ok(html.includes('type="file"'));
  assert.ok(html.includes("multiple"));
  assert.ok(html.includes("window.parent.postMessage"));
  assert.ok(html.includes("width:28px;height:28px"));
  assert.ok(!html.includes("</script><img"));
  assert.ok(!html.includes("http://") && !html.includes("https://"));
  assert.ok(!html.includes("onclick=") && !html.includes("onchange="));
  assert.ok(!html.includes("<form"));
  assert.ok(!html.includes("createObjectURL"));
});

test("readBlobAsDataUrl handles reader errors and throws gracefully", async () => {
  const ok = await readBlobAsDataUrl({ size: 4 }, () => {
    const reader = {
      result: null,
      onload: null,
      onerror: null,
      onabort: null,
      readAsDataURL() {
        this.result = "data:image/png;base64,YQ==";
        this.onload?.();
      },
    };
    return reader;
  });
  assert.equal(ok, "data:image/png;base64,YQ==");

  const failed = await readBlobAsDataUrl({ size: 4 }, () => ({
    result: null,
    onload: null,
    onerror: null,
    onabort: null,
    readAsDataURL() {
      throw new Error("read failed");
    },
  }));
  assert.equal(failed, null);
});

test("office-image-input.tsx obeys native safety, 0.20.2 HtmlFrame contract, 0.18 compatibility, and testID contract", () => {
  const source = readFileSync(
    new URL("../client/office-image-input.tsx", import.meta.url),
    "utf8",
  );
  assert.equal(OFFICE_IMAGE_HTML_CHUNK_CHARS, 128 * 1024);
  assert.ok(source.includes("export function OfficeImageInput"));
  assert.ok(source.includes('testID="office-image-pick"'));
  assert.ok(source.includes("@getpaseo/plugin/client/ui"));
  assert.ok(source.includes("HtmlFrame"));
  assert.ok(source.includes("autoHeight={false}"));
  assert.ok(source.includes("scrollEnabled={false}"));
  // HostHtmlFrame must not receive an invalid style prop
  const htmlFrameCall = source.match(/<HostHtmlFrame\s[\s\S]*?\/>/)?.[0] ?? "";
  assert.ok(htmlFrameCall.length > 0);
  assert.ok(!/\bstyle\s*=/.test(htmlFrameCall));
  // No nonexistent Expo modules
  assert.ok(!source.includes("expo-image-picker"));
  assert.ok(!source.includes("expo-document-picker"));
  assert.ok(!source.includes("expo-file-system"));
  // No bare DOM global access outside globalThis wrapper
  assert.ok(
    !/\bdocument\./.test(
      source
        .replace(/browser\.document\./g, "")
        .replace(/currentBrowser\.document\./g, ""),
    ),
  );
  assert.ok(!/\bwindow\./.test(source));
  assert.ok(!/\blocalStorage\b/.test(source));
  assert.ok(!/\bnavigator\./.test(source));
});

test("HEIC/HEIF transcodes to JPEG when decodable and prompts JPEG fallback when undecodable", async () => {
  assert.equal(normalizeInputImageMimeType("image/heic"), "image/heic");
  assert.equal(normalizeInputImageMimeType("image/heif"), "image/heif");
  assert.equal(normalizeInputImageMimeType("application/octet-stream", "IMG_001.HEIC"), "image/heic");
  assert.equal(normalizeImageMimeType("image/heic"), null);

  const rawHeic = makeBase64OfDecodedBytes(1200);
  const jpegOut = makeBase64OfDecodedBytes(900);

  const transcoded = await compressImageIfNeeded(
    { data: rawHeic, mimeType: "image/heic" },
    {
      createCanvas: () => ({
        width: 0,
        height: 0,
        getContext: () => ({ drawImage() {} }),
        toDataURL: () => `data:image/jpeg;base64,${jpegOut}`,
      }),
      createImage: () => {
        const img = {
          onload: null,
          onerror: null,
          naturalWidth: 1000,
          naturalHeight: 800,
          set src(_v) {
            queueMicrotask(() => img.onload?.());
          },
        };
        return img;
      },
    },
  );
  assert.equal(transcoded.error, undefined);
  assert.equal(transcoded.mimeType, "image/jpeg");
  assert.equal(transcoded.data, jpegOut);

  const undecodable = await compressImageIfNeeded(
    { data: rawHeic, mimeType: "image/heif" },
    {
      createCanvas: () => null,
      createImage: () => {
        const img = {
          onload: null,
          onerror: null,
          naturalWidth: 0,
          naturalHeight: 0,
          set src(_v) {
            queueMicrotask(() => img.onerror?.());
          },
        };
        return img;
      },
    },
  );
  assert.equal(undecodable.data, "");
  assert.equal(undecodable.error, OFFICE_IMAGE_HEIC_DECODE_ERROR);
  assert.match(undecodable.error, /JPEG/);
});

test("createChunkedImageReceiver watchdog clears busy and revokes transfer if bridge drops", async () => {
  const token = "tok-watchdog";
  const busyStates = [];
  const errors = [];
  const received = [];
  const receiver = createChunkedImageReceiver(
    token,
    {
      onImage: (img) => received.push(img),
      onError: (err) => errors.push(err),
      onBusyChange: (b) => busyStates.push(b),
    },
    { busyTimeoutMs: 40 },
  );

  receiver.handleMessage({ kind: "office-img:busy", token, busy: true });
  receiver.handleMessage({
    kind: "office-img:start",
    token,
    batchId: "hung-batch",
    index: 0,
    mimeType: "image/png",
    totalChunks: 2,
    totalChars: 200,
  });
  assert.deepEqual(busyStates, [true]);

  await new Promise((r) => setTimeout(r, 80));

  assert.deepEqual(busyStates, [true, false]);
  assert.equal(receiver.pendingCount(), 0);
  assert.equal(received.length, 0);
  assert.match(errors.at(-1), /超时|中断/);
});

test("real buildNativePickerHtml runs in isolated sandboxed iframe and bridges multi-chunk image + HEIC fallback to receiver", () => {
  const token = "e2e-sandbox-tok";
  const html = buildNativePickerHtml({
    token,
    size: 28,
    chunkChars: OFFICE_IMAGE_HTML_CHUNK_CHARS,
  });

  // Run Playwright in an isolated Node process with an ephemeral loopback host page
  // hosting the real buildNativePickerHtml inside `<iframe sandbox="allow-scripts" srcdoc="...">`.
  const runnerScript = `
const http = require("node:http");
const { chromium } = require("./prototype/office-preview/node_modules/playwright");
const input = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
const escapeAttr = (s) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
(async () => {
  const hostHtml = \`<!doctype html>
<html>
<body style="margin:0;padding:16px">
  <div style="width:28px;height:28px;overflow:hidden">
    <iframe id="picker-frame" sandbox="allow-scripts" srcdoc="\${escapeAttr(input.html)}" style="width:28px;height:28px;border:0;display:block"></iframe>
  </div>
  <script>
    window.__msgs = [];
    window.addEventListener("message", (event) => {
      window.__msgs.push({ origin: event.origin, data: event.data });
    });
  </script>
</body>
</html>\`;
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(hostHtml);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    const pageErrors = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await page.goto("http://127.0.0.1:" + port);

    const frame = page.frameLocator("#picker-frame");
    await frame.locator("#file").waitFor({ state: "attached" });

    // Generate a real > 130 KiB PNG (PRNG noise so PNG stays > 128 KiB base64 and spans >= 2 chunks)
    const pngBase64 = await page.evaluate(() => {
      const c = document.createElement("canvas");
      c.width = 240;
      c.height = 240;
      const ctx = c.getContext("2d");
      const imgData = ctx.createImageData(240, 240);
      let s = 0x12345678;
      for (let i = 0; i < imgData.data.length; i += 4) {
        s ^= s << 13; s ^= s >>> 17; s ^= s << 5;
        imgData.data[i] = s & 255;
        imgData.data[i + 1] = (s >>> 8) & 255;
        imgData.data[i + 2] = (s >>> 16) & 255;
        imgData.data[i + 3] = 255;
      }
      ctx.putImageData(imgData, 0, 0);
      return c.toDataURL("image/png").split(",")[1];
    });

    await frame.locator("#file").setInputFiles({
      name: "noisy.png",
      mimeType: "image/png",
      buffer: Buffer.from(pngBase64, "base64"),
    });

    await page.waitForFunction(() =>
      window.__msgs.some((m) => m.data && m.data.kind === "office-img:busy" && m.data.busy === false),
    );
    const pngCount = await page.evaluate(() => window.__msgs.length);

    // Select an undecodable HEIC file in the same sandboxed iframe
    await frame.locator("#file").setInputFiles({
      name: "iphone-photo.heic",
      mimeType: "image/heic",
      buffer: Buffer.from("000000186674797068656963000000006d69663168656963", "hex"),
    });

    await page.waitForFunction((offset) =>
      window.__msgs.slice(offset).some((m) => m.data && m.data.kind === "office-img:busy" && m.data.busy === false),
      pngCount,
    );

    const allMsgs = await page.evaluate(() => window.__msgs);
    process.stdout.write(JSON.stringify({
      pngBase64,
      origins: allMsgs.map((m) => m.origin),
      pngMessages: allMsgs.slice(0, pngCount).map((m) => m.data),
      heicMessages: allMsgs.slice(pngCount).map((m) => m.data),
      pageErrors,
    }));
  } finally {
    await browser.close();
    server.close();
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
`;

  const stdout = execFileSync("node", ["-e", runnerScript], {
    input: JSON.stringify({ html }),
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  const { pngBase64, origins, pngMessages, heicMessages, pageErrors } = JSON.parse(stdout);

  assert.deepEqual(pageErrors, []);
  // Sandboxed iframe posts from opaque "null" origin
  assert.ok(origins.length > 0 && origins.every((o) => o === "null"));
  assert.ok(
    pngBase64.length > OFFICE_IMAGE_HTML_CHUNK_CHARS,
    `Expected test PNG base64 (${pngBase64.length}) > 128 KiB (${OFFICE_IMAGE_HTML_CHUNK_CHARS})`,
  );

  const chunkMessages = pngMessages.filter((m) => m?.kind === "office-img:chunk");
  assert.ok(chunkMessages.length >= 2, `Expected >= 2 chunks, got ${chunkMessages.length}`);
  for (const c of chunkMessages) {
    assert.ok(c.data.length <= OFFICE_IMAGE_HTML_CHUNK_CHARS);
  }

  const received = [];
  const errors = [];
  const busyStates = [];
  const receiver = createChunkedImageReceiver(token, {
    onImage: (img) => received.push(img),
    onError: (err) => errors.push(err),
    onBusyChange: (b) => busyStates.push(b),
  });

  for (const msg of pngMessages) {
    assert.equal(receiver.handleMessage(msg), true);
  }
  assert.equal(errors.length, 0);
  assert.deepEqual(busyStates, [true, false]);
  assert.equal(received.length, 1);
  assert.equal(received[0].mimeType, "image/png");
  assert.equal(received[0].data, pngBase64);

  const merged = validateAndMergeOfficeImages([], received);
  assert.equal(merged.error, null);
  assert.equal(merged.added, 1);

  for (const msg of heicMessages) {
    assert.equal(receiver.handleMessage(msg), true);
  }
  assert.equal(received.length, 1);
  assert.equal(errors.at(-1), OFFICE_IMAGE_HEIC_DECODE_ERROR);
  assert.deepEqual(busyStates, [true, false, true, false]);
});
