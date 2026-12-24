import { z } from "zod";

export const dispatchModeSchema = z.enum(["execute", "propose", "research"]);

export const dispatchRules: Record<z.infer<typeof dispatchModeSchema>, string> = {
  execute: "查证后直接答复，明确的小操作办完就回报，都不建图。途中发现需要改东西或有取舍，先和用户聊方案。",
  propose: "先出带预览的方案，用户点头后再执行。",
  research: "先做简短调研，与用户讨论定方案后走 propose 流程。",
};
