import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { watchdogInterval, watchdogQuiet, watchdogThingKey } from "./secretary-watchdog";
import { z } from "zod";

export function followupDirectory() {
  const home = process.env.PASEO_HOME?.trim().replace(/^~(?=\/|$)/, os.homedir()) || path.join(os.homedir(), ".paseo");
  return path.resolve(home, "plugin-data", "paseo-task-view");
}

const interval = 5 * 60_000;
export const SECRETARY_NEXT_WORK_KEY = "__secretary_next_work__";
const key = z.string().trim().min(1).max(120);
const at = z.union([z.iso.datetime({ offset: true }), z.iso.datetime({ offset: true, precision: -1 })]);
const reason = z.string().trim().min(1).max(600);
const revision = z.number().int().nonnegative();
export const followupInput = z.object({
  action: z.enum(["list", "schedule", "cancel"]),
  key: key.optional(), at: at.optional(), reason: reason.optional(),
});
// Keep the shared input used by Leader alarms free of secretary-only fields.
const target = z.object({ workspaceId: z.string().trim().min(1), thingId: z.string().trim().min(1) }).optional();
const report = z.object({
  key, kind: z.enum(["decision", "acceptance"]), title: z.string().trim().min(1),
  // Preserve Markdown indentation and the full text addressed to the boss.
  summary: z.string().regex(/\S/), target,
});
const pendingItem = report.extend({ reportedAt: at });
export const secretaryFollowupInput = followupInput.extend({
  action: z.enum(["list", "schedule", "cancel", "report", "resolve"]),
  ...report.partial().shape,
});
const plan = z.object({ key, at, reason, target, id: z.string() });
// The full fingerprint still covers a batch larger than the recent-version window.
const versionLimit = 256;
const versions = z.array(z.string()).default([]);
const stateSchema = z.object({
  plans: z.array(plan),
  pending: z.array(pendingItem).default([]),
  lastReportedAt: at.optional(),
  handbook: z.string().optional(), // Preserve legacy text on disk only.
  revision: revision.default(0),
  watchdog: z.object({ batch: z.string(), at: z.number(), versions }).optional(),
  watchdogAttempt: z.object({
    batch: z.string(), versions, messageId: z.string(), recipient: z.string(),
    snapshotAt: z.number().optional(),
    retry: z.number().default(0), delay: z.number().default(0),
  }).optional(),
  cooldown: z.number(),
  lastSnapshotAt: z.number().optional(),
  retry: z.number(),
  failures: z.number(),
  attempt: z.object({
    messageId: z.string(), ids: z.array(z.string()), recipient: z.string(), snapshotAt: z.number().optional(),
  }).optional(),
});
type State = z.infer<typeof stateSchema>;
type Plan = z.infer<typeof plan>;
export type Batch = Omit<Plan, "id">[];
export type BriefContext = { now: number; lastSent?: number; upcoming: Batch; pending?: State["pending"] };

// Already inside the writer transaction. Never call execute/list from delivery.
function briefContext(state: State, now: number): BriefContext {
  return {
    now,
    lastSent: state.lastSnapshotAt ?? (state.cooldown ? state.cooldown - interval : undefined),
    upcoming: state.plans.filter(p => Date.parse(p.at) > now).map(details),
    pending: state.pending,
  };
}

export interface Delivery {
  recipient: string;
  watchdog?: { batch: string; versions: string[]; snapshotAt?: number; confirm(): Promise<boolean> };
  received(recipient: string, messageId: string): Promise<boolean>;
  // false means the final guard declined before making a transport call.
  send(batch: Batch | null, messageId: string, context: BriefContext): Promise<void | false>;
}
export type Prepare = (
  deliver: (target: Delivery) => Promise<void>,
  watchdog?: { covered: ReadonlySet<string>; nextAlarmAt: number },
) => Promise<void | "unavailable">;

function dueTime(state: State) {
  return Math.max(state.cooldown, state.retry, Math.min(...state.plans.map(p => Date.parse(p.at))));
}

function details({ id, ...detail }: Plan) {
  return detail;
}

function listPlans(state: State, now: number) {
  return {
    now: new Date(now).toISOString(),
    plans: state.plans.map(details),
    pending: state.pending,
    revision: state.revision,
  };
}

function clearObsoleteAttempt(state: State, remaining: Plan[], now: number) {
  if (state.attempt
    ? !remaining.some(p => state.attempt!.ids.includes(p.id))
    : !remaining.some(p => Date.parse(p.at) <= now)) {
    state.retry = state.failures = 0;
    delete state.attempt;
  }
}

function coveredThings(state: State) {
  return new Set(state.plans.flatMap(({ target }) =>
    target ? [watchdogThingKey(target.workspaceId, target.thingId)] : []));
}

// Share serialization across overlapping contributions during a plugin reload.
const writers = new Map<string, Promise<void>>();
export class SecretaryFollowups {
  private timer?: ReturnType<typeof setTimeout>;
  private running?: Promise<void>;
  private checking?: Promise<void>;
  private stopped = false;
  private empty = false;
  get knownEmpty() { return this.empty && !writers.has(this.file); }

  constructor(
    private readonly prepare: Prepare,
    private readonly file = path.join(followupDirectory(), "secretary-followups.json"),
    private readonly now = Date.now,
  ) {}

  private async readState(): Promise<State> {
    const raw = await readFile(this.file, "utf8").catch(error => {
      if (error.code !== "ENOENT") throw error;
      return null;
    });
    return raw === null ? { plans: [], pending: [], revision: 0, cooldown: 0, retry: 0, failures: 0 }
      : stateSchema.parse(JSON.parse(raw));
  }

  // Atomic file replacement gives readers a complete snapshot. A transaction
  // would also re-arm the scheduler, even for an overdue plan.
  async snapshot() {
    const state = await this.readState();
    return listPlans(state, this.now());
  }

  private transaction<T>(work: (state: State) => Promise<T>) {
    const result = (writers.get(this.file) ?? Promise.resolve()).then(async () => {
      const state = await this.readState();
      this.empty = !state.plans.length;
      try {
        return await work(state);
      } finally {
        this.arm(dueTime(state));
      }
    });
    const done = result.then(() => {}, () => {});
    writers.set(this.file, done);
    void done.then(() => { if (writers.get(this.file) === done) writers.delete(this.file); });
    return result;
  }

  private async save(state: State) {
    await mkdir(path.dirname(this.file), { recursive: true, mode: 0o700 });
    const tmp = this.file + "." + randomUUID();
    try {
      await writeFile(tmp, JSON.stringify(state), { flag: "wx", mode: 0o600 });
      await rename(tmp, this.file);
      this.empty = !state.plans.length;
    } finally {
      await unlink(tmp).catch(() => {});
    }
  }

  private arm(time: number) {
    clearTimeout(this.timer);
    if (this.stopped || !Number.isFinite(time)) return;
    this.timer = setTimeout(() => void this.tick(), Math.min(2_147_483_647, Math.max(0, time - this.now())));
    this.timer.unref();
  }

  // Keep the receipt for any surviving members of an ambiguous delivery.
  retain(keys: ReadonlySet<string> | (() => Promise<ReadonlySet<string>>)) {
    return this.transaction(async state => {
      const valid = typeof keys === "function" ? await keys() : keys;
      const remaining = state.plans.filter(p => valid.has(p.key));
      if (remaining.length !== state.plans.length) {
        state.plans = remaining;
        state.revision++;
        clearObsoleteAttempt(state, remaining, this.now());
        await this.save(state);
      }
      return remaining.map(details);
    });
  }

  // Only retire reports explicitly linked to this delivery. A rejection
  // returns it to work, so keep its scheduled follow-ups.
  settleAcceptance(workspaceId: string, thingId: string, finished: boolean, current: () => Promise<boolean>) {
    return this.transaction(async state => {
      const matches = (t?: { workspaceId: string; thingId: string }) =>
        t?.workspaceId === workspaceId && t.thingId === thingId;
      const pending = state.pending.filter(p => p.kind !== "acceptance" || !matches(p.target));
      const plans = finished ? state.plans.filter(p => !matches(p.target)) : state.plans;
      if (pending.length === state.pending.length && plans.length === state.plans.length) return;
      if (!await current()) return;
      if (plans.length !== state.plans.length) clearObsoleteAttempt(state, plans, this.now());
      state.pending = pending;
      state.plans = plans;
      state.revision++;
      await this.save(state);
    });
  }

  async execute(input: unknown, authorize?: () => Promise<void>) {
    const command = secretaryFollowupInput.parse(input);
    return this.transaction(async state => {
      await authorize?.();
      if (this.stopped) throw new Error("秘书跟进已停止");
      const now = this.now();
      const earliestAt = new Date(now + interval).toISOString();
      const suggestedAt = new Date(now + interval + 60_000).toISOString();
      if (command.action === "list") {
        const { now: timestamp, plans, pending } = listPlans(state, now);
        // Leader queues only contain alarms. Keep their wire response free of secretary fields.
        if (pending.length) return { now: timestamp, earliestAt, suggestedAt, plans, pending };
        return { now: timestamp, earliestAt, suggestedAt, plans };
      }
      const name = key.parse(command.key);
      if (name === SECRETARY_NEXT_WORK_KEY) {
        throw new Error(`${SECRETARY_NEXT_WORK_KEY} 为旧版保留键，仅允许已有预约自然到期。`);
      }
      const remaining = state.plans.filter(p => p.key !== name);
      const existed = remaining.length !== state.plans.length;
      if (command.action === "cancel") {
        if (!existed) return { cancelled: false };
        clearObsoleteAttempt(state, remaining, now);
        state.plans = remaining;
        state.revision++;
        await this.save(state);
        return { cancelled: true };
      }
      const pending = state.pending.filter(p => p.key !== name);
      if (command.action === "resolve") {
        if (pending.length === state.pending.length) return { resolved: false };
        state.pending = pending;
        state.revision++;
        await this.save(state);
        return { resolved: true };
      }
      if (command.action === "report") {
        const content = report.parse(command);
        const previous = state.pending.find(p => p.key === name);
        const unchanged = previous && previous.kind === content.kind && previous.title === content.title &&
          previous.summary === content.summary && previous.target?.workspaceId === content.target?.workspaceId &&
          previous.target?.thingId === content.target?.thingId;
        if (unchanged && !existed) return { reportedAt: previous.reportedAt };
        // Keep the office deduplication key unique even after resolve and a same-tick re-report.
        const last = state.lastReportedAt ?? previous?.reportedAt;
        const reportedAt = unchanged ? previous.reportedAt
          : new Date(last ? Math.max(now, Date.parse(last) + 1) : now).toISOString();
        state.lastReportedAt = reportedAt;
        state.pending = [...pending, { ...content, reportedAt }];
        if (existed) {
          clearObsoleteAttempt(state, remaining, now);
          state.plans = remaining;
        }
        state.revision++;
        await this.save(state);
        return { reportedAt };
      }
      const item = plan.parse({ ...command, id: randomUUID() });
      if (Date.parse(item.at) < now + interval) {
        throw new Error(`跟进至少提前 5 分钟。最早可约 ${earliestAt}，建议使用 ${suggestedAt} 或更晚时间。`);
      }
      if (remaining.length >= 32) throw new Error("最多保留 32 项，请先合并或取消。");
      if (existed) clearObsoleteAttempt(state, remaining, now);
      state.pending = pending;
      state.plans = [...remaining, item].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
      state.revision++;
      await this.save(state);
      return { updated: existed, plan: details(item) };
    });
  }

  tick(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    return this.running ??= this.run().catch(() => {
      console.warn("秘书跟进计划读写失败，稍后重试。");
      this.arm(this.now() + 60_000);
    }).finally(() => { this.running = undefined; });
  }

  checkWatchdog(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    return this.checking ??= this.check().catch(() => {
      if (!this.stopped) console.warn("秘书兜底检查未完成，下次检查重试。");
    }).finally(() => { this.checking = undefined; });
  }

  private async check() {
    const eligible = (state: State) => {
      const now = this.now();
      return !this.stopped && !state.attempt && now >= state.cooldown &&
        (!state.watchdog || now - state.watchdog.at >= watchdogQuiet) &&
        !state.plans.some(p => Date.parse(p.at) <= now);
    };
    const snapshot = await this.transaction(async state => eligible(state)
      ? { covered: coveredThings(state), nextAlarmAt: dueTime(state) } : undefined);
    if (!snapshot || this.stopped) return;
    const { covered } = snapshot;
    // Scan outside the lock. Discard stale results if alarm coverage changes.
    await this.prepare(async target => {
      if (!target.watchdog) return;
      const { batch, versions, confirm, snapshotAt = this.now() } = target.watchdog;
      const next = (state: State) => {
        if (!eligible(state) || state.watchdog?.batch === batch || dueTime(state) !== snapshot.nextAlarmAt) return;
        const latest = coveredThings(state);
        if (latest.size !== covered.size || [...latest].some(key => !covered.has(key))) return;
        const seen = new Set(state.watchdog?.versions);
        if (versions.every(v => seen.has(v))) return;
        const pending = state.watchdogAttempt;
        // Only a new revision can bypass a pending receipt's backoff.
        if (pending) {
          for (const v of pending.versions) seen.add(v);
          if (pending.batch === batch || versions.every(v => seen.has(v))) {
            return this.now() >= pending.retry ? { retry: pending } : undefined;
          }
        }
        return { retry: undefined };
      };
      if (!await this.transaction(async state => next(state)) || !await confirm()) return;
      await this.transaction(async state => {
        const action = next(state);
        if (!action) return;
        const { retry } = action;
        const previous = state.watchdogAttempt;
        const recipient = target.recipient;
        const messageId = retry?.recipient === recipient ? retry.messageId : randomUUID();
        const delay = Math.min(6 * 60 * 60_000, retry?.delay ? retry.delay * 2 : watchdogInterval);
        // Persist before either network operation. Receipt lookup can fail too.
        state.watchdogAttempt = {
          batch: retry?.batch ?? batch, versions: retry?.versions.length ? retry.versions : versions.slice(0, versionLimit),
          recipient, messageId, delay, retry: this.now() + delay,
          snapshotAt: retry ? retry.snapshotAt : snapshotAt,
        };
        await this.save(state);
        const received = retry && await target.received(retry.recipient, retry.messageId);
        if (this.stopped) return;
        if (!received && state.watchdogAttempt.snapshotAt !== snapshotAt) {
          state.watchdogAttempt.snapshotAt = snapshotAt;
          await this.save(state);
        }
        if (!received && await target.send(null, messageId, briefContext(state, this.now())) === false) {
          state.watchdogAttempt = previous;
          await this.save(state);
          return;
        }
        const recent = new Set([...versions, ...(received ? retry.versions : []), ...(state.watchdog?.versions ?? [])]);
        state.watchdog = { batch, at: this.now(), versions: [...recent].slice(0, versionLimit) };
        state.lastSnapshotAt = state.watchdogAttempt.snapshotAt;
        delete state.watchdogAttempt;
        state.cooldown = this.now() + interval;
        await this.save(state);
      });
    }, snapshot);
  }

  private async run() {
    if (!await this.transaction(async state => dueTime(state) <= this.now()) || this.stopped) return;
    // Connection and readiness checks can be slow. Allow edits until the actual send.
    let failed = false;
    let unavailable = false;
    try {
      const result = await this.prepare(target => this.transaction(async state => {
        if (this.stopped || dueTime(state) > this.now()) return;
        const previous = state.attempt;
        let ids: string[];
        if (previous && await target.received(previous.recipient, previous.messageId)) {
          ids = previous.ids;
        } else {
          // Retry only the original revisions, in their original order. A new
          // revision (even of the same key) belongs to the next wake-up.
          const due = previous
            ? previous.ids.flatMap(id => state.plans.filter(p => p.id === id))
            : state.plans.filter(p => Date.parse(p.at) <= this.now());
          ids = due.map(p => p.id);
          // A smaller retry may conflict with an already queued original.
          // Keep the same key and let backoff + receipt checks resolve that ambiguity.
          const messageId = previous?.recipient === target.recipient ? previous.messageId : randomUUID();
          const context = briefContext(state, this.now());
          state.attempt = { messageId, ids, recipient: target.recipient, snapshotAt: context.now };
          await this.save(state);
          if (this.stopped || await target.send(due.map(details), messageId, context) === false) {
            state.attempt = previous;
            await this.save(state);
            return;
          }
        }
        const remaining = state.plans.filter(p => !ids.includes(p.id));
        if (remaining.length !== state.plans.length) state.revision++;
        state.plans = remaining;
        state.lastSnapshotAt = state.attempt?.snapshotAt;
        delete state.attempt;
        state.cooldown = this.now() + interval;
        state.retry = state.failures = 0;
        await this.save(state);
      }));
      unavailable = result === "unavailable";
    } catch {
      failed = true;
    }
    await this.transaction(async state => {
      if (this.stopped || dueTime(state) > this.now()) return;
      // Busy is normal. Only transport failures increase exponential backoff.
      const delay = failed ? Math.min(30 * 60_000, 60_000 * 2 ** state.failures) : 30_000;
      if (failed) state.failures++;
      state.retry = this.now() + (unavailable ? 15 * 60_000 : delay);
      await this.save(state);
    });
  }

  async close() {
    this.stopped = true;
    clearTimeout(this.timer);
    await Promise.all([this.running, this.checking]);
    await writers.get(this.file);
  }
}
