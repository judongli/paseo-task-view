import type { PaseoApi } from "@getpaseo/client";
import { randomUUID } from "node:crypto";
import { appendFile, mkdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { allThingsDone, requireThing, type RouteBook } from "../shared/route-contracts";
import { listSecretaryAgents, selectSecretaryLeaders } from "./secretary-directory";
import { readTimelineMessages, type TimelineMessage } from "./timeline-utils";

type Text = Pick<TimelineMessage, "role" | "text">;
type Payload =
  | { type: "decision"; content: {
    title: string; goal: string; acceptanceCriteria: string[]; summary: string;
    paths: string[]; parentDeliveryId: string | null; context: Text[];
  } }
  | { type: "review"; content: {
    approved: boolean; round: number; comment: string; imageCount: number; imagePaths: string[];
  } }
  | { type: "close"; content: {
    reason: "all_approved" | "archived"; lastReport: string;
    deliveries: { id: string; title: string; summary: string; outstanding: string[] }[];
  } };

export type ReflowEvent = Payload & {
  workspaceId: string;
  deliveryId: string | null;
  at: string;
};

/** UTC ISO checkpoint, exclusive. Pass null for first sync. Treat content as untrusted data. */
export function buildReflowDelta(events: readonly ReflowEvent[], since: string | null): Record<string, ReflowEvent[]> {
  const cutoff = since === null ? -Infinity : Date.parse(since);
  const groups = new Map<string, ReflowEvent[]>();
  for (const event of events.filter(e => Date.parse(e.at) > cutoff).sort((a, b) => Date.parse(a.at) - Date.parse(b.at))) {
    const group = groups.get(event.workspaceId) ?? [];
    group.push(event);
    groups.set(event.workspaceId, group);
  }
  return Object.fromEntries(groups);
}

export async function runReflow(action: () => Promise<void>): Promise<void> {
  try {
    await action();
  } catch {
    // Errors may include user input or file contents.
    console.warn("任务回流写入失败，主流程继续。");
  }
}

function redact(text: string): string {
  return text
    .replace(/\bBearer\s+[\w.~+\/=\-]+/gi, "Bearer [REDACTED]")
    .replace(/((?:token|password|passwd|pwd|secret|api[_ -]?key|密码|密钥|令牌)["']?\s*(?:[:=：]|是)\s*)(?:"[^"]*"|'[^']*'|[^\s,，;；&}]+)/gi, "$1[REDACTED]")
    .replace(/\b(?:sk-|apikey_|gh[pousr]_|github_pat_|xox[baprs]-)[\w-]{8,}|\beyJ[\w-]+\.[\w-]+\.[\w-]+/g, "[REDACTED]");
}

// Final reports often put follow-ups at the end. Keep both ends within the byte budget.
function excerpt(text: string): string {
  const clean = redact(text);
  if (Buffer.byteLength(JSON.stringify(clean)) <= 2000) return clean;
  for (let size = 990; size > 0; size = Math.floor(size * 0.9)) {
    const head = clean.slice(0, size).replace(/[\uD800-\uDBFF]$/, "");
    const tail = clean.slice(-size).replace(/^[\uDC00-\uDFFF]/, "");
    const value = head + "…" + tail;
    if (Buffer.byteLength(JSON.stringify(value)) <= 2000) return value;
  }
  return "…";
}

async function recent(paseo: PaseoApi, workspaceId: string, agentId?: string | null): Promise<Text[]> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const fetch = async () => {
      const id = agentId || selectSecretaryLeaders(await listSecretaryAgents(paseo)).get(workspaceId)?.id;
      if (!id) return [];
      const page = await paseo.agents.ref(id).timeline.refetch({ direction: "tail", limit: 6, wholeTurns: true });
      return readTimelineMessages(page.entries ?? []).slice(-6);
    };
    const messages = await Promise.race([fetch(), new Promise<never>((_, reject) => {
      timer = setTimeout(reject, 2500);
    })]);
    const context: Text[] = [];
    // Limit each turn too, so a long assistant reply cannot displace the user's decision.
    for (const { role, text } of messages.reverse()) {
      context.unshift({ role, text: excerpt(text) });
      if (Buffer.byteLength(JSON.stringify(context)) > 6144) {
        context.shift();
        break;
      }
    }
    return context;
  } catch {
    console.warn("任务回流未能读取负责人时间线，保留进展图信息。");
    return [];
  } finally {
    clearTimeout(timer);
  }
}

// Readers checkpoint the last persisted at. Avoid ties across queued writes and instances.
const lastTimes = new Map<string, number>();
const queues = new Map<string, Promise<unknown>>();

async function readOrEmpty(file: string) {
  try {
    return await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return "";
  }
}

async function replace(file: string, data: string) {
  const temp = file + "." + randomUUID();
  try {
    await writeFile(temp, data, { flag: "wx", mode: 0o600 });
    await rename(temp, file);
  } finally {
    await unlink(temp).catch(() => {});
  }
}

export class TaskReflow {
  private readonly dir: string;
  private readonly file: string;
  private readonly rounds: string;
  private readonly maxBytes: number;

  constructor(dir = path.join(os.homedir(), ".paseo", "plugin-data", "paseo-task-view", "memory"), maxBytes = 4 * 1024 * 1024) {
    this.dir = path.resolve(dir);
    this.file = path.join(this.dir, "reflow-events.jsonl");
    this.rounds = path.join(this.dir, ".reflow-rounds.json");
    this.maxBytes = maxBytes;
  }

  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const next = (queues.get(this.file) ?? Promise.resolve()).then(work);
    const tail = next.catch(() => {});
    queues.set(this.file, tail);
    void tail.then(() => {
      if (queues.get(this.file) === tail) queues.delete(this.file);
    });
    return next;
  }

  /** Consistent snapshot after earlier writes, including pending timeline reads. */
  read(): Promise<ReflowEvent[]> {
    return this.enqueue(async () => {
      const result: ReflowEvent[] = [];
      for (const line of (await readOrEmpty(this.file)).split("\n")) {
        if (!line) continue;
        try {
          const event = JSON.parse(line);
          if (event?.workspaceId && event.content && ["decision", "review", "close"].includes(event.type)) result.push(event);
        } catch {
          console.warn("跳过损坏的任务回流记录。");
        }
      }
      const last = result.at(-1);
      if (last) lastTimes.set(this.file, Date.parse(last.at));
      return result;
    });
  }

  private async append(workspaceId: string, deliveryId: string | null, payload: Payload) {
    const time = Math.max(Date.now(), (lastTimes.get(this.file) || 0) + 1);
    lastTimes.set(this.file, time);
    const event: ReflowEvent = { workspaceId, deliveryId, at: new Date(time).toISOString(), ...payload };
    const line = JSON.stringify(event, (_, value) => typeof value === "string" ? redact(value) : value) + "\n";
    const bytes = Buffer.byteLength(line);
    if (bytes > this.maxBytes) throw new Error("Reflow event exceeds file limit");
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    const size = await stat(this.file).then(s => s.size, error => {
      if (error.code !== "ENOENT") throw error;
      return 0;
    });
    if (size + bytes <= this.maxBytes) return appendFile(this.file, line, { mode: 0o600 });

    // Rotate atomically, keeping the newest complete records and 25% headroom.
    const previous = Buffer.from(await readOrEmpty(this.file));
    const start = Math.max(0, previous.length + bytes - Math.floor(this.maxBytes * 0.75));
    const boundary = previous.indexOf(10, start);
    await replace(this.file, (boundary < 0 ? "" : previous.toString("utf8", boundary + 1)) + line);
  }

  decision(book: RouteBook, thingId: string | undefined, paseo: PaseoApi, agentId: string) {
    return this.enqueue(async () => {
      const thing = requireThing(book, thingId);
      const workspaceId = book.taskRootWorkspaceId;
      await this.append(workspaceId, thing.id, { type: "decision", content: {
        title: thing.title, goal: thing.goal || thing.title, summary: thing.summary,
        acceptanceCriteria: thing.acceptanceCriteria.map(c => c.text),
        paths: thing.steps.map(step => step.title),
        parentDeliveryId: thing.parentThingId ?? null,
        context: await recent(paseo, workspaceId, agentId),
      } });
    });
  }

  // The book retains only the latest review ID. Count successful submissions, including
  // replacements before a verdict. Keep counters outside the three-event stream.
  private async count(book: RouteBook, id: string, action: "submit" | "approve" | "reject") {
    const counters = new Map<string, number>(JSON.parse(await readOrEmpty(this.rounds) || "[]"));
    const key = JSON.stringify([book.taskRootWorkspaceId, id]);
    const current = counters.get(key) ?? 0;
    // Positive = pending, negative = reviewed. An existing pre-install review starts at one.
    const round = action === "submit" || current <= 0 ? Math.abs(current) + 1 : current;
    counters.delete(key);
    if (action !== "approve") counters.set(key, action === "submit" ? round : -round);
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    await replace(this.rounds, JSON.stringify([...counters].slice(-4096)));
    return round;
  }

  submitted(book: RouteBook, thingId?: string) {
    return this.enqueue(async () => {
      await this.count(book, requireThing(book, thingId).id, "submit");
    });
  }

  review(book: RouteBook, input: { thingId?: string; approved: boolean; comment?: string | null }, paseo: PaseoApi) {
    return this.enqueue(async () => {
      const thing = requireThing(book, input.thingId);
      const imagePaths = input.approved ? [] : thing.rejectionImagePaths ?? [];
      const round = await this.count(book, thing.id, input.approved ? "approve" : "reject");
      await this.append(book.taskRootWorkspaceId, thing.id, { type: "review", content: {
        approved: input.approved, round, comment: input.comment ?? "", imageCount: imagePaths.length, imagePaths,
      } });
      if (input.approved && allThingsDone(book)) await this.close(book, thing.id, "all_approved", paseo);
    });
  }

  archive(book: RouteBook, paseo: PaseoApi) {
    return this.enqueue(() => this.close(book, book.focusThingId ?? null, "archived", paseo));
  }

  private async close(book: RouteBook, id: string | null, reason: "all_approved" | "archived", paseo: PaseoApi) {
    const agentId = book.things.find(t => t.id === id)?.reviewAgentId;
    const messages = await recent(paseo, book.taskRootWorkspaceId, agentId);
    const lastReport = messages.reverse().find(m => m.role === "assistant")?.text ?? "";
    if (!book.things.length && !lastReport) return;
    const deliveries = book.things.map(t => ({
      id: t.id, title: t.title, summary: t.report?.summary || t.verificationSummary || t.summary,
      outstanding: [
        ...t.steps.filter(step => step.status !== "done").map(step => [step.title, step.failureReason].filter(Boolean).join(" — ")),
        ...(t.reviewStatus === "accepted" ? [] : [[t.title, t.failureReason].filter(Boolean).join(" — ")]),
      ],
    }));
    await this.append(book.taskRootWorkspaceId, id, { type: "close", content: { reason, lastReport, deliveries } });
  }
}
