import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const maxVoiceBytes = 384 * 1024;
export const officeVoiceRpc = defineRpc({
  name: "office.voice",
  input: z.strictObject({
    text: z.string().max(160).trim().min(1).regex(/^[^\x00-\x08\x0b\x0c\x0e-\x1f\uD800-\uDFFF]+$/u),
  }),
  output: z.strictObject({
    audio: z.string().min(1).max(maxVoiceBytes / 3 * 4).base64(),
  }),
});
