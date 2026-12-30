import { redact } from "./memory-redaction";
import type { PaseoApi } from "@getpaseo/client";
import { randomUUID } from "node:crypto";
import { lstat, mkdir, open, rename, unlink, writeFile } from "node:fs/promises";
import { constants } from "node:fs";
import os from "node:os";
import path from "node:path";
import { type Decision, allThingsDone, requireThing, type RouteBook } from "../shared/route-contracts";
import { listSecretaryAgents, selectSecretaryLeaders } from "./secretary-directory";
import { readTimelineMessage, type TimelineMessage } from "./timeline-utils";

type Text = Pick<TimelineMessage, "role" | "text">;
type Locator = { role: string; timestamp?: string; turnId?: string; seq?: number; epoch?: string; messageId?: string };
// Durable pointers only. The route book remains the source of decision text.
type References = {
  archive?: { projectId?: string; conflict?: boolean };
  messages?: { thingId: string; at: string; nearby: Locator[] }[];
};

type Origin = {
  historical?: boolean;
  leaderId?: string;
  projectId?: string;
  reviewId?: string;
  sourceAt?: string;
  nearby?: Locator[];
  eventKey?: string;
};
type Payload =
  | { type: "decided"; content: Decision }
  | { type: "submitted"; content: { round: number; summary: string; evidence: string[] } }
  | { type: "decision"; content: {
    title: string; goal: string; acceptanceCriteria: string[]; summary: string;
    paths: string[]; parentDeliveryId: string | null; context: Text[];
  } }
  | { type: "review"; content: {
    approved: boolean; round: number; comment: string; imageCount: number; imagePaths: string[];
  } }
  | { type: "close"; content: {
    reason: "all_approved" | "archived"; lastReport: string;
    deliveries: { id: string; title: string; summary: string; supersededBy?: string; reviewId?: string; leaderId?: string; acceptedAt?: string; outstanding: string[] }[];
  } };

export type ReflowEvent = Payload & Origin & {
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

async function recent(paseo: PaseoApi, workspaceId: string, agentId?: string | null, origin: Origin = {}): Promise<Text[]> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const fetch = async () => {
      const id = agentId || selectSecretaryLeaders(await listSecretaryAgents(paseo)).get(workspaceId)?.id;
      if (!id) return [];
      const page = await paseo.agents.ref(id).timeline.refetch({ direction: "tail", limit: 6, wholeTurns: true });
      origin.leaderId = id;
      return (page.entries ?? []).flatMap(entry => {
        const message = readTimelineMessage(entry);
        if (!message) return [];
        const row = entry as { turnId?: string; seq?: number; epoch?: string; messageId?: string; item?: { id?: string; messageId?: string } };
        const locator: Locator = { role: message.role, timestamp: message.timestamp ?? undefined,
          seq: entry.seqStart ?? row.seq, turnId: entry.turnId ?? undefined, epoch: row.epoch ?? page.endCursor?.epoch,
          messageId: row.messageId ?? row.item?.messageId ?? row.item?.id };
        return [{ ...message, locator }];
      }).slice(-6);
    };
    const messages = await Promise.race([fetch(), new Promise<never>((_, reject) => {
      timer = setTimeout(reject, 2500);
    })]);
    origin.nearby = messages.map(m => m.locator).filter(l => l.timestamp || l.turnId || l.seq != null || l.messageId);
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
    if (!(await lstat(path.dirname(file))).isDirectory()) throw new Error("Invalid reflow directory");
    const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      if (!(await handle.stat()).isFile()) throw new Error("Invalid reflow file");
      return await handle.readFile("utf8");
    } finally {
      await handle.close();
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return "";
  }
}

async function replace(file: string, data: string) {
  if (!(await lstat(path.dirname(file))).isDirectory()) throw new Error("Invalid reflow directory");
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

  private async references(): Promise<Map<string, References>> {
    return new Map(JSON.parse(await readOrEmpty(path.join(this.dir, ".reflow-references.json")) || "[]"));
  }

  private async updateReferences(id: string, update: (entry: References) => void) {
    const entries = await this.references();
    const entry = entries.get(id) ?? {};
    update(entry);
    entries.set(id, entry);
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    await replace(path.join(this.dir, ".reflow-references.json"),
      JSON.stringify([...entries], (_, value) => typeof value === "string" ? redact(value) : value));
  }

  projectSources() {
    return this.enqueue(async () => ({
      references: await this.references(),
      events: this.parse(await readOrEmpty(this.file)),
    }));
  }

  private parse(raw: string) {
    const result: ReflowEvent[] = [];
    for (const line of raw.split("\n")) {
      if (!line) continue;
      try {
        const event = JSON.parse(line);
        if (typeof event?.workspaceId === "string" && event.content && Number.isFinite(Date.parse(event.at)) &&
            ["decision", "decided", "submitted", "review", "close"].includes(event.type)) result.push(event);
      } catch {
        console.warn("跳过损坏的任务回流记录。");
      }
    }
    return result;
  }

  // Submission records are opt-in for consumers that also need pre-verdict history.
  read(includeSubmissions = false): Promise<ReflowEvent[]> {
    return this.enqueue(async () => this.parse(await readOrEmpty(this.file))
      .filter(e => includeSubmissions || e.type !== "submitted"));
  }

  private async append(workspaceId: string, deliveryId: string | null, payload: Payload, origin: Origin = {}) {
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    const raw = await readOrEmpty(this.file);
    const events = this.parse(raw);
    if (origin.eventKey && events.some(e => e.workspaceId === workspaceId && e.deliveryId === deliveryId &&
        e.type === payload.type && e.eventKey === origin.eventKey)) return;
    const time = Math.max(Date.now(), (lastTimes.get(this.file) || 0) + 1, (Date.parse(events.at(-1)?.at ?? "") || 0) + 1);
    const event: ReflowEvent = { workspaceId, deliveryId, at: new Date(time).toISOString(), ...origin, ...payload };
    const line = JSON.stringify(event, (_, value) => typeof value === "string" ? redact(value) : value) + "\n";
    const bytes = Buffer.byteLength(line);
    if (bytes > this.maxBytes) throw new Error("Reflow event exceeds file limit");
    const previous = Buffer.from(raw && !raw.endsWith("\n") ? raw + "\n" : raw);
    let start = 0;
    if (previous.length + bytes > this.maxBytes) {
      const boundary = previous.indexOf(10, previous.length + bytes - Math.floor(this.maxBytes * 0.75));
      start = boundary < 0 ? previous.length : boundary + 1;
    }
    const data = previous.toString("utf8", start) + line;
    // Atomic replacement makes a transient write retry safe, including during rotation.
    await replace(this.file, data).catch(() => replace(this.file, data));
    lastTimes.set(this.file, time);
  }

  decided(book: RouteBook, thingId: string, paseo: PaseoApi) {
    return this.enqueue(async () => {
      const decision = requireThing(book, thingId).decisions.at(-1);
      if (!decision) return;
      const origin: Origin = { leaderId: decision.leaderId, sourceAt: decision.at, eventKey: decision.at };
      await recent(paseo, book.taskRootWorkspaceId, decision.leaderId, origin);
      const nearby = origin.nearby;
      if (nearby?.length) await this.updateReferences(book.taskRootWorkspaceId, entry => {
        const messages = entry.messages ??= [];
        const prior = messages.find(m => m.thingId === thingId && m.at === decision.at);
        if (prior) origin.nearby = prior.nearby;
        else messages.push({ thingId, at: decision.at, nearby });
      });
      await this.append(book.taskRootWorkspaceId, thingId, { type: "decided", content: decision }, origin);
    });
  }

  decision(book: RouteBook, thingId: string | undefined, paseo: PaseoApi, agentId: string) {
    return this.enqueue(async () => {
      const thing = requireThing(book, thingId);
      const workspaceId = book.taskRootWorkspaceId;
      const origin: Origin = { leaderId: agentId, sourceAt: thing.updatedAt, eventKey: book.revision == null ? thing.updatedAt : String(book.revision) };
      await this.append(workspaceId, thing.id, { type: "decision", content: {
        title: thing.title, goal: thing.goal || thing.title, summary: thing.summary,
        acceptanceCriteria: thing.acceptanceCriteria.map(c => c.text),
        paths: thing.steps.map(step => step.title),
        parentDeliveryId: thing.parentThingId ?? null,
        context: await recent(paseo, workspaceId, agentId, origin),
      } }, origin);
    });
  }

  // Reserve each review ID before publishing its event. Retrying an older ID
  // must never advance the current round or make an old submission pending again.
  private async count(book: RouteBook, id: string, action: "submit" | "approve" | "reject") {
    type Reservation = { round: number; reviewed: boolean; submitted?: boolean; verdict?: boolean };
    type Counter = number | { value: number; operation?: string; round?: number; reservations?: [string, Reservation][] };
    const counters = new Map<string, Counter>(JSON.parse(await readOrEmpty(this.rounds) || "[]"));
    const key = JSON.stringify([book.taskRootWorkspaceId, id]);
    const reviewId = requireThing(book, id).reviewId;
    const saved = counters.get(key) ?? 0;
    const current = typeof saved === "number" ? saved : saved.value;
    const reservations = new Map(typeof saved === "number" ? [] : saved.reservations);
    if (typeof saved !== "number" && saved.operation && saved.round) {
      const split = saved.operation.indexOf("/");
      reservations.set(saved.operation.slice(split + 1), { round: saved.round, reviewed: !saved.operation.startsWith("submit/") });
    }
    const prior = reviewId ? reservations.get(reviewId) : undefined;
    const latest = [...reservations.keys()].at(-1);
    const historical = !!prior && (latest !== reviewId || (action === "submit" && prior.reviewed));
    const round = prior?.round ?? (action === "submit" || current <= 0 ? Math.abs(current) + 1 : current);
    const value = historical ? current : action === "approve" ? 0 : action === "submit" ? round : -round;
    const reservation = { ...prior, round, reviewed: !!prior?.reviewed || action !== "submit" };
    const flag = action === "submit" ? "submitted" : "verdict";
    if (reviewId) reservations.set(reviewId, reservation);
    counters.delete(key);
    if (reservations.size) counters.set(key, { value, reservations: [...reservations] });
    else if (value) counters.set(key, value);
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    const save = () => replace(this.rounds, JSON.stringify([...counters].slice(-4096)));
    await save();
    return {
      round, historical, published: reservation[flag],
      markPublished: async () => {
        if (!reviewId) return;
        reservation[flag] = true;
        await save();
      },
    };
  }

  private reviewOrigin(thing: RouteBook["things"][number]): Origin {
    return { leaderId: thing.reviewAgentId ?? undefined, sourceAt: thing.updatedAt,
      reviewId: thing.reviewId ?? undefined, eventKey: thing.reviewId ?? undefined };
  }

  private async recorded(book: RouteBook, id: string, type: "submitted" | "review") {
    const key = requireThing(book, id).reviewId;
    return key && this.parse(await readOrEmpty(this.file)).some(e => e.workspaceId === book.taskRootWorkspaceId &&
      e.deliveryId === id && e.type === type && e.eventKey === key);
  }

  submitted(book: RouteBook, thingId?: string) {
    return this.enqueue(async () => {
      const thing = requireThing(book, thingId);
      if (await this.recorded(book, thing.id, "submitted")) return;
      const { round, historical, published, markPublished } = await this.count(book, thing.id, "submit");
      if (!thing.reviewId || published) return;
      await this.append(book.taskRootWorkspaceId, thing.id, { type: "submitted", content: {
        round, summary: excerpt(thing.report?.summary ?? ""),
        evidence: thing.acceptanceCriteria.map(c => excerpt(c.evidence ?? "待核")),
      } }, { ...this.reviewOrigin(thing), historical: historical || undefined });
      await markPublished();
    });
  }

  review(book: RouteBook, input: { thingId?: string; approved: boolean; comment?: string | null }, paseo: PaseoApi) {
    return this.enqueue(async () => {
      const thing = requireThing(book, input.thingId);
      if (!await this.recorded(book, thing.id, "review")) {
        const imagePaths = input.approved ? [] : thing.rejectionImagePaths ?? [];
        const { round, historical, published, markPublished } = await this.count(book, thing.id, input.approved ? "approve" : "reject");
        if (published) return;
        await this.append(book.taskRootWorkspaceId, thing.id, { type: "review", content: {
          approved: input.approved, round, comment: input.comment ?? "", imageCount: imagePaths.length, imagePaths,
        } }, { ...this.reviewOrigin(thing), historical: historical || undefined });
        await markPublished();
        if (historical) return;
      }
      if (input.approved && allThingsDone(book)) await this.close(book, thing.id, "all_approved", paseo);
    });
  }

  archive(book: RouteBook, paseo: PaseoApi, projectId?: string) {
    return this.enqueue(async () => {
      // Even a root with no route or final report may own historical manual notes.
      await this.updateReferences(book.taskRootWorkspaceId, entry => {
        const prior = entry.archive;
        entry.archive = prior?.conflict || (prior?.projectId && projectId && prior.projectId !== projectId)
          ? { conflict: true } : { projectId: projectId || prior?.projectId };
      });
      await this.close(book, book.focusThingId ?? null, "archived", paseo, projectId);
    });
  }

  private async close(book: RouteBook, id: string | null, reason: "all_approved" | "archived", paseo: PaseoApi, projectId?: string) {
    const agentId = book.things.find(t => t.id === id)?.reviewAgentId;
    const origin: Origin = { projectId, leaderId: agentId ?? undefined,
      eventKey: book.revision == null ? undefined : reason + "/" + book.revision };
    const messages = await recent(paseo, book.taskRootWorkspaceId, agentId, origin);
    const lastReport = messages.reverse().find(m => m.role === "assistant")?.text ?? "";
    if (!book.things.length && !lastReport) return;
    const deliveries = book.things.map(t => ({
      id: t.id, title: t.title, summary: t.report?.summary || t.verificationSummary || t.summary,
      supersededBy: t.supersededBy ?? undefined, reviewId: t.reviewId ?? undefined,
      leaderId: t.reviewAgentId ?? undefined, acceptedAt: t.acceptedAt ?? undefined,
      outstanding: [
        ...t.steps.filter(step => step.status !== "done").map(step => [step.title, step.failureReason].filter(Boolean).join(" — ")),
        ...(t.reviewStatus === "accepted" ? [] : [[t.title, t.failureReason].filter(Boolean).join(" — ")]),
      ],
    }));
    await this.append(book.taskRootWorkspaceId, id, { type: "close", content: { reason, lastReport, deliveries } }, origin);
  }
}
