import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { secretaryImageAttachmentSchema } from "./secretary-contracts";

// Normalize wire nulls without widening the types used by the board.
function optional<T extends z.ZodType>(schema: T) {
  return schema.nullable().transform(value => value ?? undefined).optional();
}

export const OFFICE_MAX_IMAGES = 6;
export const OFFICE_MAX_IMAGE_BYTES = 2 * 1024 * 1024;
export const OFFICE_MAX_IMAGES_TOTAL_BYTES = 4 * 1024 * 1024;
export const OFFICE_IMAGE_MIME_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"] as const;
export type OfficeImageMimeType = (typeof OFFICE_IMAGE_MIME_TYPES)[number];

const MAX_OFFICE_IMAGE_BASE64_LENGTH = Math.ceil(OFFICE_MAX_IMAGE_BYTES / 3) * 4;
const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const BASE64_LOOKUP = new Int8Array(128).fill(-1);
for (let i = 0; i < BASE64_ALPHABET.length; i++) {
  BASE64_LOOKUP[BASE64_ALPHABET.charCodeAt(i)] = i;
}

function decodeBase64Char(code: number): number {
  return code < 128 ? BASE64_LOOKUP[code] : -1;
}

function inspectOfficeImageBase64(data: string): { byteLength: number; header: Uint8Array } | null {
  const len = data.length;
  if (len < 4 || (len & 3) !== 0) return null;
  let padding = 0;
  if (data.charCodeAt(len - 1) === 61) {
    padding = data.charCodeAt(len - 2) === 61 ? 2 : 1;
  }
  const dataEnd = len - padding;
  for (let i = 0; i < dataEnd; i++) {
    if (decodeBase64Char(data.charCodeAt(i)) < 0) return null;
  }
  if (padding === 1 && (decodeBase64Char(data.charCodeAt(len - 2)) & 0x03) !== 0) return null;
  if (padding === 2 && (decodeBase64Char(data.charCodeAt(len - 3)) & 0x0f) !== 0) return null;
  const byteLength = (len / 4) * 3 - padding;
  if (byteLength <= 0) return null;

  const headerLen = Math.min(byteLength, 12);
  const header = new Uint8Array(headerLen);
  let out = 0;
  for (let i = 0; i < len && out < headerLen; i += 4) {
    const a = decodeBase64Char(data.charCodeAt(i));
    const b = decodeBase64Char(data.charCodeAt(i + 1));
    const c = i + 2 < dataEnd ? decodeBase64Char(data.charCodeAt(i + 2)) : 0;
    const d = i + 3 < dataEnd ? decodeBase64Char(data.charCodeAt(i + 3)) : 0;
    const triple = (a << 18) | (b << 12) | (c << 6) | d;
    header[out++] = (triple >> 16) & 0xff;
    if (out < headerLen) header[out++] = (triple >> 8) & 0xff;
    if (out < headerLen) header[out++] = triple & 0xff;
  }
  return { byteLength, header };
}

function isOfficeImageMimeType(value: string): value is OfficeImageMimeType {
  return (OFFICE_IMAGE_MIME_TYPES as readonly string[]).includes(value);
}

function matchesOfficeImageSignature(header: Uint8Array, byteLength: number, mimeType: OfficeImageMimeType): boolean {
  switch (mimeType) {
    case "image/png":
      return byteLength >= 8
        && header[0] === 0x89 && header[1] === 0x50 && header[2] === 0x4e && header[3] === 0x47
        && header[4] === 0x0d && header[5] === 0x0a && header[6] === 0x1a && header[7] === 0x0a;
    case "image/jpeg":
      return byteLength >= 3
        && header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff;
    case "image/webp":
      return byteLength >= 12
        && header[0] === 0x52 && header[1] === 0x49 && header[2] === 0x46 && header[3] === 0x46
        && header[8] === 0x57 && header[9] === 0x45 && header[10] === 0x42 && header[11] === 0x50;
    case "image/gif":
      return byteLength >= 6
        && header[0] === 0x47 && header[1] === 0x49 && header[2] === 0x46 && header[3] === 0x38
        && (header[4] === 0x37 || header[4] === 0x39) && header[5] === 0x61;
  }
}

export const officeImageAttachmentSchema = secretaryImageAttachmentSchema.strict().superRefine((image, ctx) => {
  if (!isOfficeImageMimeType(image.mimeType)) {
    ctx.addIssue({ code: "custom", path: ["mimeType"], message: "仅支持 PNG、JPEG、WebP 或 GIF 图片" });
    return;
  }
  if (image.data.length > MAX_OFFICE_IMAGE_BASE64_LENGTH) {
    ctx.addIssue({ code: "custom", path: ["data"], message: "单张图片不能超过 2 MiB" });
    return;
  }
  const decoded = inspectOfficeImageBase64(image.data);
  if (!decoded) {
    ctx.addIssue({ code: "custom", path: ["data"], message: "图片 base64 格式无效" });
    return;
  }
  if (decoded.byteLength > OFFICE_MAX_IMAGE_BYTES) {
    ctx.addIssue({ code: "custom", path: ["data"], message: "单张图片不能超过 2 MiB" });
    return;
  }
  if (!matchesOfficeImageSignature(decoded.header, decoded.byteLength, image.mimeType)) {
    ctx.addIssue({ code: "custom", path: ["mimeType"], message: "图片签名与声明的格式不符" });
  }
});
export type OfficeImageAttachment = z.infer<typeof officeImageAttachmentSchema>;

const coordinate = z.number().min(0).max(1);
const mark = optional(z.enum(["point", "circle", "underline"])).catch(undefined);
export const officeStepSchema = z.object({
  text: z.string().trim().min(1),
  anchor: optional(z.string().trim().min(1).max(300)).catch(undefined),
  label: optional(z.string().max(300)).catch(undefined),
  x: optional(coordinate).catch(undefined),
  y: optional(coordinate).catch(undefined),
  mark,
}).transform(step => {
  if ((step.x === undefined) !== (step.y === undefined)) {
    delete step.x;
    delete step.y;
  }
  return step;
});
export type OfficeStep = z.infer<typeof officeStepSchema>;

// Ignore malformed items without losing the rest of the talk.
const steps = z.unknown().transform(value => {
  if (!Array.isArray(value)) return;
  const valid: OfficeStep[] = [];
  for (const item of value) {
    const result = officeStepSchema.safeParse(item);
    if (result.success) valid.push(result.data);
  }
  return valid.length ? valid : undefined;
});

export const officeActionSchema = z.object({
  kind: z.enum(["show", "point", "hide"]),
  markdown: optional(z.string().max(16000)),
  title: optional(z.string().max(200)),
  anchor: optional(z.string().max(300)),
  x: optional(coordinate),
  y: optional(coordinate),
  label: optional(z.string().max(300)),
  mark,
  steps: steps.optional(),
  more: optional(z.boolean()).catch(undefined),
});
export type OfficeAction = z.infer<typeof officeActionSchema>;

export const officeEntrySchema = z.object({
  clientId: optional(z.string()),
  id: z.string(),
  role: z.enum(["user", "secretary", "leader", "system"]),
  name: z.string(),
  text: z.string(),
  imageCount: optional(z.number().int().positive()),
  action: optional(officeActionSchema),
});
export type OfficeEntry = z.infer<typeof officeEntrySchema>;

const officeQueueItem = z.object({
  clientId: z.string(), target: z.string(), text: z.string(), imageCount: z.number().int().nonnegative(),
});

export const officeStateSchema = z.object({
  leader: z.object({ id: z.string(), name: z.string() }).nullable(),
  entries: z.array(officeEntrySchema),
  busy: z.boolean(),
  proposalId: optional(z.string()),
  revision: optional(z.number().int().nonnegative()),
  queue: optional(z.array(officeQueueItem)),
  failed: optional(z.array(officeQueueItem.extend({ error: z.string() }))),
  pendingRound: optional(z.string()),
  preparing: optional(z.string()),
  error: optional(z.string()),
});
export type OfficeState = z.infer<typeof officeStateSchema>;

export const officeGetRpc = defineRpc({
  name: "office.get",
  input: z.object({}),
  output: officeStateSchema,
});

export const officeSendRpc = defineRpc({
  name: "office.send",
  input: z.object({
    proposalId: optional(z.string().min(1).max(512)),
    clientId: z.string().min(1).max(512).regex(/\S/).optional(),
    text: z.string().trim().max(8000),
    target: z.string().min(1).max(512),
    prepare: optional(z.string().min(1).max(512)),
    progress: optional(z.object({
      source: z.string().min(1).max(512),
      index: z.number().int().nonnegative(),
    }).strict()),
    reference: optional(z.string().max(4000)),
    images: optional(z.array(officeImageAttachmentSchema).min(1).max(OFFICE_MAX_IMAGES)),
  }).strict().superRefine((value, ctx) => {
    const images = value.images;
    if (!value.text && !images?.length) {
      ctx.addIssue({ code: "custom", path: ["text"], message: "消息内容和图片不能同时为空" });
    }
    if (value.prepare && images?.length) {
      ctx.addIssue({ code: "custom", path: ["images"], message: "备讲请求不能附带图片" });
    }
    if (images?.length) {
      let totalBytes = 0;
      for (const image of images) {
        const decoded = inspectOfficeImageBase64(image.data);
        if (decoded) totalBytes += decoded.byteLength;
      }
      if (totalBytes > OFFICE_MAX_IMAGES_TOTAL_BYTES) {
        ctx.addIssue({ code: "custom", path: ["images"], message: "附带图片总大小不能超过 4 MiB" });
      }
    }
  }),
  output: officeStateSchema,
});

// Explicit user action only. Warn before invoking that this interrupts the
// recipient's active turn and ends the office's previous wait.
export const officeSendNowRpc = defineRpc({
  name: "office.send-now",
  input: z.object({ clientId: z.string().min(1).max(512).regex(/\S/) }).strict(),
  output: officeStateSchema,
});

export const officeStopRpc = defineRpc({
  name: "office.stop",
  input: z.object({ round: z.string().min(1) }).strict(),
  output: officeStateSchema,
});

export const officeRecoverRpc = defineRpc({
  name: "office.recover",
  input: z.object({ clientId: z.string().min(1) }).strict(),
  output: officeSendRpc.input,
});

// Acknowledge only after the client has copied the full draft.
export const officeDismissFailedRpc = defineRpc({
  name: "office.dismiss-failed",
  input: z.object({ clientId: z.string().min(1) }).strict(),
  output: officeStateSchema,
});
