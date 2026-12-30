import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const officeMediaRpc = defineRpc({
  name: "office.media",
  input: z.object({ id: z.string().min(1).max(32) }).strict(),
  output: z.object({ dataUrl: z.string() }),
});
