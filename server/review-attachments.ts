import type { PaseoAgent } from "@getpaseo/client";
import { isSecretaryLeader } from "./secretary-directory";
import { randomUUID } from "node:crypto";
import { lstat, mkdir, open, unlink } from "node:fs/promises";
import path from "node:path";
import { crc32 } from "node:zlib";
import { type ReviewImage, reviewImagesSchema } from "../shared/plan-contracts";
import type { Thing } from "../shared/route-contracts";

const extensions = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp" };

function validDimensions(width: number, height: number) {
  return width > 0 && height > 0 && width <= 16_384 && height <= 16_384 && width * height <= 40_000_000;
}

// Check container structure without expanding user-supplied compressed pixel data.
function validPng(data: Buffer): boolean {
  if (data.length < 45 || data.toString("hex", 0, 8) !== "89504e470d0a1a0a") return false;
  if (!validDimensions(data.readUInt32BE(16), data.readUInt32BE(20))) return false;
  let pixels = false;
  for (let offset = 8; offset + 12 <= data.length;) {
    const size = data.readUInt32BE(offset);
    const kind = data.toString("latin1", offset + 4, offset + 8);
    const end = offset + 8 + size;
    if (end + 4 > data.length || crc32(data.subarray(offset + 4, end)) !== data.readUInt32BE(end)) return false;
    if (offset === 8 && (kind !== "IHDR" || size !== 13)) return false;
    if (kind === "IDAT" && size) pixels = true;
    if (kind === "IEND") return pixels && size === 0 && end + 4 === data.length;
    offset = end + 4;
  }
  return false;
}

function validJpeg(data: Buffer): boolean {
  if (data.length < 16 || data.readUInt16BE(0) !== 0xffd8 || data.readUInt16BE(data.length - 2) !== 0xffd9) return false;
  let frame = false;
  for (let offset = 2; offset + 4 <= data.length;) {
    if (data[offset++] !== 0xff) return false;
    while (data[offset] === 0xff) offset++;
    const marker = data[offset++];
    if (offset + 2 > data.length) return false;
    const length = data.readUInt16BE(offset);
    if (length < 2 || offset + length > data.length) return false;
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      if (length < 11 || !validDimensions(data.readUInt16BE(offset + 5), data.readUInt16BE(offset + 3))) return false;
      frame = true;
    }
    if (marker === 0xda) return frame && length >= 8 && offset + length < data.length - 2;
    offset += length;
  }
  return false;
}

function validGif(data: Buffer): boolean {
  if (data.length < 14 || !["GIF87a", "GIF89a"].includes(data.toString("latin1", 0, 6))) return false;
  if (!validDimensions(data.readUInt16LE(6), data.readUInt16LE(8))) return false;
  const tableBytes = (packed: number) => packed & 128 ? 6 << (packed & 7) : 0;
  let frame = false;
  for (let offset = 13 + tableBytes(data[10]); offset < data.length;) {
    const block = data[offset++];
    if (block === 0x3b) return frame && offset === data.length;
    if (block === 0x2c) {
      if (offset + 10 > data.length || !validDimensions(data.readUInt16LE(offset + 4), data.readUInt16LE(offset + 6))) return false;
      offset += 9 + tableBytes(data[offset + 8]);
      const codeSize = data[offset++];
      if (codeSize < 2 || codeSize > 8 || !data[offset]) return false;
      frame = true;
    } else if (block === 0x21) {
      offset++; // Extension label
    } else return false;
    while (data[offset]) offset += 1 + data[offset];
    offset++; // Sub-block terminator
  }
  return false;
}

function validWebp(data: Buffer, frame = false): boolean {
  if (!frame && (data.length < 20 || data.toString("latin1", 0, 4) !== "RIFF" ||
    data.readUInt32LE(4) !== data.length - 8 || data.toString("latin1", 8, 12) !== "WEBP")) return false;
  let pixels = false;
  for (let offset = frame ? 0 : 12; offset < data.length;) {
    if (offset + 8 > data.length) return false;
    const tag = data.toString("latin1", offset, offset + 4);
    const size = data.readUInt32LE(offset + 4);
    const start = offset + 8;
    offset = start + size + (size & 1);
    if (offset > data.length) return false;
    if (tag === "VP8 ") {
      if (size <= 10 || data.readUIntBE(start + 3, 3) !== 0x9d012a ||
        !validDimensions(data.readUInt16LE(start + 6) & 0x3fff, data.readUInt16LE(start + 8) & 0x3fff)) return false;
      pixels = true;
    } else if (tag === "VP8L") {
      if (size <= 5 || data[start] !== 0x2f) return false;
      const bits = data.readUInt32LE(start + 1);
      if (!validDimensions(1 + (bits & 0x3fff), 1 + ((bits >>> 14) & 0x3fff))) return false;
      pixels = true;
    } else if (tag === "VP8X" || tag === "ANMF") {
      const animated = tag === "ANMF";
      const dimensions = start + (animated ? 6 : 4);
      if (frame || size < (animated ? 16 : 10) ||
        !validDimensions(1 + data.readUIntLE(dimensions, 3), 1 + data.readUIntLE(dimensions + 3, 3))) return false;
      if (animated) {
        if (!validWebp(data.subarray(start + 16, start + size), true)) return false;
        pixels = true;
      }
    }
  }
  return pixels;
}

const validators = { "image/png": validPng, "image/jpeg": validJpeg, "image/gif": validGif, "image/webp": validWebp };

// Keep attachments only when the matching rejection and its paths commit together.
export async function withReviewAttachments<T>(
  directory: string,
  images: ReviewImage[],
  save: (paths: string[]) => Promise<T>,
): Promise<T> {
  const files = reviewImagesSchema.parse(images).map(({ mimeType, data }) => {
    const bytes = Buffer.from(data, "base64");
    if (bytes.toString("base64") !== data || !validators[mimeType](bytes)) {
      throw new Error("打回图片格式、尺寸或内容无效，请检查图片与声明的类型是否一致。");
    }
    return { bytes, file: path.resolve(directory, `${randomUUID()}.${extensions[mimeType]}`) };
  });
  if (!files.length) return save([]);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  if (!(await lstat(directory)).isDirectory()) throw new Error("打回图片目录不可用。");
  const paths: string[] = [];
  try {
    for (const { bytes, file } of files) {
      const handle = await open(file, "wx", 0o600);
      paths.push(file);
      try {
        await handle.writeFile(bytes);
      } finally {
        await handle.close();
      }
    }
    return await save(paths);
  } catch (error) {
    await Promise.allSettled(paths.map((file) => unlink(file)));
    throw error;
  }
}

// The stored reason includes the user's comment followed by the server-generated paths.
export function buildReviewFeedbackMessage(thing: Pick<Thing, "id" | "title" | "failureReason" | "rejectionImagePaths">) {
  return [
    `事「${thing.title}」（thingId: ${thing.id}）已被打回，请在原授权范围内根据以下反馈${thing.rejectionImagePaths?.length ? "和附图" : ""}继续修改。`,
    thing.failureReason,
  ].join("\n");
}

// Legacy submissions have no author. Never guess between conversations when sending feedback.
export function reviewRecipient(agents: PaseoAgent[], rootId: string, authorId?: string | null) {
  const matches = agents.filter((agent) =>
    agent.id !== "secretary" && agent.workspaceId === rootId && (!authorId || authorId === agent.id) &&
    isSecretaryLeader(agent) && !agent.archivedAt && agent.status !== "closed" &&
    !("parentAgentId" in agent && agent.parentAgentId)
  );
  return matches.length === 1 ? matches[0].id : undefined;
}
