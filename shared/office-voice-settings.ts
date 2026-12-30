import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const officeVoiceSettings = defineSettings({
  id: "office-voice",
  scope: "host",
  version: 1,
  schema: z.object({
    provider: z.enum(["online", "local"]).default("online"),
  }),
});
