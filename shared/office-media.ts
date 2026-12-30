import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const officeMediaRpc = defineRpc({
  name: "office.media",
  input: z.object({ id: z.string().min(1).max(32) }).strict(),
  output: z.object({ dataUrl: z.string() }),
});

export const officeMediaChunkRpc = defineRpc({
  name: "office.media-chunk",
  input: z.object({ id: z.string().min(1).max(32), offset: z.number().int().nonnegative(), length: z.number().int().positive() }).strict(),
  output: z.object({ data: z.string(), size: z.number(), mime: z.string() }),
});
