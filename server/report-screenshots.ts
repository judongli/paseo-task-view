import { stat, open } from "node:fs/promises";
import path from "node:path";
import type { ReportScreenshot, ScreenshotFocus } from "../shared/plan-contracts";

const ALLOWED_IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif"]);

const MIN_FOCUS_SIZE = 0.005;
const WIDE_FOCUS_WIDTH = 0.6;
const WIDE_FOCUS_PX_THRESHOLD = 600;
const IMAGE_HEADER_READ_BYTES = 65536;

function parseImageWidth(buf: Buffer): number | null {
  // PNG: 8-byte signature + IHDR chunk (width at offset 16, UInt32BE)
  if (
    buf.length >= 24 &&
    buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 &&
    buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a &&
    buf.toString("ascii", 12, 16) === "IHDR"
  ) {
    const w = buf.readUInt32BE(16);
    return w > 0 ? w : null;
  }

  // GIF: "GIF87a" or "GIF89a" (width at offset 6, UInt16LE)
  if (
    buf.length >= 10 &&
    (buf.toString("ascii", 0, 6) === "GIF87a" || buf.toString("ascii", 0, 6) === "GIF89a")
  ) {
    const w = buf.readUInt16LE(6);
    return w > 0 ? w : null;
  }

  // WebP: "RIFF" + size + "WEBP" + VP8/VP8L/VP8X chunk
  if (
    buf.length >= 30 &&
    buf.toString("ascii", 0, 4) === "RIFF" &&
    buf.toString("ascii", 8, 12) === "WEBP"
  ) {
    const chunk = buf.toString("ascii", 12, 16);
    if (chunk === "VP8 " && buf[23] === 0x9d && buf[24] === 0x01 && buf[25] === 0x2a) {
      const w = buf.readUInt16LE(26) & 0x3fff;
      return w > 0 ? w : null;
    }
    if (chunk === "VP8L" && buf[20] === 0x2f) {
      const w = (buf.readUInt32LE(21) & 0x3fff) + 1;
      return w > 0 ? w : null;
    }
    if (chunk === "VP8X") {
      const w = (buf[24]! | (buf[25]! << 8) | (buf[26]! << 16)) + 1;
      return w > 0 ? w : null;
    }
  }

  // JPEG: SOI (FF D8) followed by marker segments until SOF0..SOF15 (excluding DHT/DAC/JPG)
  if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let offset = 2;
    while (offset < buf.length - 1) {
      if (buf[offset] !== 0xff) return null;
      while (offset < buf.length && buf[offset] === 0xff) offset++;
      if (offset >= buf.length) return null;
      const marker = buf[offset++]!;
      if (marker === 0xd9 || marker === 0xda) return null; // EOI / SOS
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue;
      if (offset + 2 > buf.length) return null;
      const segLen = buf.readUInt16BE(offset);
      if (segLen < 2) return null;
      const isSof =
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf);
      if (isSof) {
        if (offset + 7 > buf.length) return null;
        const w = buf.readUInt16BE(offset + 5);
        return w > 0 ? w : null;
      }
      offset += segLen;
    }
  }

  return null;
}

async function readImageWidth(filePath: string): Promise<number | null> {
  let handle: Awaited<ReturnType<typeof open>> | null = null;
  try {
    handle = await open(filePath, "r");
    const buf = Buffer.alloc(IMAGE_HEADER_READ_BYTES);
    const { bytesRead } = await handle.read(buf, 0, IMAGE_HEADER_READ_BYTES, 0);
    return parseImageWidth(buf.subarray(0, bytesRead));
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => {});
  }
}

export interface ScreenshotInput {
  path: string;
  caption?: string | null;
  criterionIds?: readonly string[];
  focus?: ScreenshotFocus | null;
}

export function normalizeStringList(items?: readonly string[]): string[] {
  if (!items?.length) return [];
  return items.map((item) => item.trim()).filter((item) => item.length > 0);
}

function normalizeScreenshotCriterionIds(
  rawIds: readonly string[] | undefined,
  validCriterionIds: ReadonlySet<string>,
  label: string,
  warnings: string[],
): string[] {
  if (!rawIds?.length) return [];
  const kept: string[] = [];
  const seen = new Set<string>();
  const unknown: string[] = [];
  for (const raw of rawIds) {
    const id = raw.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    if (validCriterionIds.has(id)) {
      kept.push(id);
    } else {
      unknown.push(id);
    }
  }
  if (unknown.length > 0) {
    warnings.push(
      `截图「${label}」包含不存在于该节点验收标准的 criterionIds：${unknown.join(", ")}，已丢弃。`,
    );
  }
  return kept;
}

function normalizeScreenshotFocus(
  focus: ScreenshotFocus | null | undefined,
  label: string,
  warnings: string[],
  imgPxW: number | null = null,
): ScreenshotFocus | null {
  if (focus == null) return null;
  const { x: rawX, y: rawY, w: rawW, h: rawH } = focus;
  if (
    !Number.isFinite(rawX) ||
    !Number.isFinite(rawY) ||
    !Number.isFinite(rawW) ||
    !Number.isFinite(rawH)
  ) {
    warnings.push(`截图「${label}」的 focus 包含非有限数值，已忽略并置为 null。`);
    return null;
  }
  const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
  const x = clamp01(rawX);
  const y = clamp01(rawY);
  let w = clamp01(rawW);
  let h = clamp01(rawH);
  if (x + w > 1) w = Math.max(0, 1 - x);
  if (y + h > 1) h = Math.max(0, 1 - y);
  if (w <= MIN_FOCUS_SIZE || h <= MIN_FOCUS_SIZE) {
    warnings.push(`截图「${label}」的 focus 宽高过小（≤ ${MIN_FOCUS_SIZE}）或无效，已忽略并置为 null。`);
    return null;
  }
  if (x !== rawX || y !== rawY || w !== rawW || h !== rawH) {
    warnings.push(
      `截图「${label}」的 focus 超出 [0,1] 范围，已归一化为 { x: ${x}, y: ${y}, w: ${w}, h: ${h} }。`,
    );
  }
  if (w > WIDE_FOCUS_WIDTH && (imgPxW == null || w * imgPxW > WIDE_FOCUS_PX_THRESHOLD)) {
    warnings.push(
      `截图「${label}」的 focus 宽度占 ${Math.round(w * 100)}%，前端显示可能过小，建议框更小的元素或改用 element 截图。`,
    );
  }
  return { x, y, w, h };
}

export async function validateReportScreenshot(
  item: ScreenshotInput,
  validCriterionIds: ReadonlySet<string>,
  warnings: string[],
): Promise<ReportScreenshot> {
  const absPath = path.resolve(item.path.trim());
  if (!ALLOWED_IMAGE_EXTS.has(path.extname(absPath).toLowerCase())) {
    throw new Error(`截图仅支持 png/jpg/webp/gif 格式：${absPath}`);
  }
  const info = await stat(absPath).catch(() => null);
  if (!info) throw new Error(`截图文件不存在：${absPath}`);
  if (!info.isFile()) throw new Error(`截图不是有效文件：${absPath}`);
  const caption = item.caption?.trim() ?? "";
  const label = caption || path.basename(absPath);
  const criterionIds = normalizeScreenshotCriterionIds(item.criterionIds, validCriterionIds, label, warnings);
  const imgPxW = item.focus != null ? await readImageWidth(absPath) : null;
  const focus = normalizeScreenshotFocus(item.focus, label, warnings, imgPxW);
  return { path: absPath, caption, criterionIds, focus };
}
