import { randomUUID } from "node:crypto";
import { appendFile, chmod, mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export interface JevConfig {
  endpoint: string;
  apiKey: string;
  model: string;
  confidenceThreshold: number;
}

export interface JevStatusSnapshot {
  configured: boolean;
  endpoint: string;
  model: string;
  lastStatus: "ok" | "error" | "untested";
  lastLatencyMs: number | null;
  lastError: string | null;
}

export interface JevRouteCandidate {
  workspaceId: string;
  agentId: string;
  workspaceTitle: string;
  goalTitle?: string | null;
  branch?: string | null;
  kind: string;
  unread: boolean;
  lastUserMessage?: string | null;
  snippet: string;
}

export type JevRouteDecision =
  | {
      target: "leader";
      workspaceId: string;
      agentId: string;
      workspaceTitle: string;
      confidence: number;
      latencyMs: number;
      via: "jev";
    }
  | {
      target: "secretary";
      confidence: number;
      latencyMs: number;
      via: "jev" | "fallback";
      error?: string;
    };

export type JevRouteDecisionReason =
  | "matched"
  | "model_chose_secretary"
  | "below_threshold"
  | "below_margin"
  | "invalid_choice"
  | "unconfigured"
  | "http_error"
  | "parse_error"
  | "timeout_or_network";

export interface JevRouteLogCandidate {
  key: string;
  workspaceId: string;
  workspaceTitle: string;
  goalTitle: string | null;
  lastUserMessage: string | null;
  snippet: string;
}

export interface JevRouteLogEntry {
  id: string;
  recordType?: "decision";
  ts: string;
  protocol: "systemone" | "openai" | "none";
  model: string | null;
  message: string;
  candidates: JevRouteLogCandidate[];
  rawChoice: string | null;
  prob: number | null;
  margin: number | null;
  probabilities: Record<string, number> | null;
  thresholds: {
    confidence: number;
    margin: number;
  };
  decision: {
    target: "leader" | "secretary";
    via: "jev" | "fallback";
    reason: JevRouteDecisionReason;
    workspaceId: string | null;
    workspaceTitle: string | null;
  };
  latencyMs: number;
  error: string | null;
}

export type JevRouteFeedbackKind =
  | "misrouted_to_leader"
  | "missed_to_secretary"
  | "wrong_leader";

export interface JevRouteFeedbackTarget {
  target: "leader" | "secretary";
  workspaceId: string | null;
  workspaceTitle: string | null;
}

export interface JevRouteFeedbackEntry {
  id: string;
  recordType: "feedback";
  ts: string;
  routeLogId: string | null;
  feedbackKind: JevRouteFeedbackKind;
  originalMessage: string;
  originalTarget: JevRouteFeedbackTarget | null;
  correctedTarget: JevRouteFeedbackTarget;
  delayMs: number | null;
}

export interface RecordFeedbackInput {
  message: string;
  correctedTarget: JevRouteFeedbackTarget;
  nowMs?: number;
  /** Explicit UI correction (e.g. "改发给秘书" / "改发给『xxx』"): always persist feedback even without a matched decision. */
  isRedirect?: boolean;
}

export interface JevPolicyRouterOptions {
  logPath?: string;
  maxLogBytes?: number;
  feedbackWindowMs?: number;
}

const DEFAULT_ENDPOINT = "https://api.typesafe.ai/v1/systemone";
const DEFAULT_MODEL = "jev-latest";
export const DEFAULT_THRESHOLD = 0.78;
export const DEFAULT_MARGIN_THRESHOLD = 0.65;
const REQUEST_TIMEOUT_MS = 8000;
export const SNIPPET_HEAD_LIMIT = 200;
export const SNIPPET_TAIL_LIMIT = 450;
const LAST_USER_MESSAGE_LIMIT = 260;
const MESSAGE_LOG_LIMIT = 500;
const GENUI_EXTRACT_LIMIT = 800;
export const DEFAULT_MAX_LOG_BYTES = 5 * 1024 * 1024;
export const DEFAULT_FEEDBACK_WINDOW_MS = 15 * 60 * 1000;
const FEEDBACK_DISK_LOOKBACK = 60;
const RECENT_DECISION_MAX_SIZE = 20;
export const FEEDBACK_SIMILARITY_THRESHOLD = 0.65;

function sanitizeLogError(msg: string | null): string | null {
  if (!msg) return null;
  return msg
    .replace(/https?:\/\/\S+/gi, "[redacted-url]")
    .replace(/Bearer\s+\S+/gi, "Bearer [redacted]")
    .replace(/\b(?:sk-|apikey_)[A-Za-z0-9_-]{8,}\b/g, "[redacted-key]");
}

function buildLogCandidates(limited: readonly JevRouteCandidate[]): JevRouteLogCandidate[] {
  return limited.map((cand, idx) => ({
    key: `leader_${idx}`,
    workspaceId: cand.workspaceId,
    workspaceTitle: cand.workspaceTitle,
    goalTitle: cand.goalTitle ?? null,
    lastUserMessage: cand.lastUserMessage
      ? cand.lastUserMessage.replace(/\s+/g, " ").trim().slice(0, LAST_USER_MESSAGE_LIMIT)
      : null,
    snippet: formatLeaderSnippet(cand.snippet),
  }));
}

export function isOpenAIChatCompletionsEndpoint(endpoint: string): boolean {
  const trimmed = endpoint.trim();
  if (!trimmed) return false;
  try {
    const pathname = new URL(trimmed).pathname.replace(/\/+$/, "").toLowerCase();
    return pathname.endsWith("/chat/completions");
  } catch {
    return trimmed.replace(/\/+$/, "").toLowerCase().endsWith("/chat/completions");
  }
}

export function pickCandidateSnippet(item: {
  lastLeaderMessage?: string | null;
  reportSummary?: string | null;
  goalTitle?: string | null;
  workspaceTitle: string;
}): string {
  return (
    item.lastLeaderMessage?.trim() ||
    item.reportSummary?.trim() ||
    item.goalTitle?.trim() ||
    item.workspaceTitle
  );
}

const GENUI_NOISE_ENUMS = new Set([
  "good",
  "warn",
  "warning",
  "bad",
  "danger",
  "error",
  "info",
  "neutral",
  "muted",
  "default",
  "primary",
  "secondary",
  "accent",
  "success",
  "line",
  "bar",
  "area",
  "pie",
  "donut",
  "scatter",
  "stacked",
  "grouped",
  "horizontal",
  "vertical",
  "left",
  "right",
  "center",
  "top",
  "bottom",
  "sm",
  "md",
  "lg",
  "open",
  "fixed",
  "confirmed",
  "rejected",
  "done",
  "planned",
  "active",
  "in_progress",
  "pending",
  "low",
  "medium",
  "high",
  "critical",
  "true",
  "false",
  "null",
]);

const GENUI_SKIP_PROP_KEYS = new Set([
  "tone",
  "unit",
  "icon",
  "color",
  "variant",
  "align",
  "format",
  "mode",
  "kind",
  "type",
  "severity",
  "status",
  "file",
  "href",
  "url",
  "src",
  "id",
  "key",
]);

const GENUI_SKIP_CALLS = new Set(["send", "load", "open", "navigate", "copy"]);

function isNoisyGenUiLiteral(text: string): boolean {
  const cleaned = text.replace(/\s+/g, " ").trim();
  if (!cleaned) return true;
  if (/^https?:\/\/\S+$/i.test(cleaned)) return true;
  if (/^(?:\$[A-Z0-9_]+|\.{0,2}\/|~\/)\S*$/i.test(cleaned)) return true;
  if (GENUI_NOISE_ENUMS.has(cleaned.toLowerCase())) return true;
  // Pure punctuation / symbols
  if (!/[\p{L}\p{N}]/u.test(cleaned)) return true;
  // Pure lowercase identifier/icon slug (e.g. "git-branch", "trash-2", "arrow_right")
  if (/^[a-z][a-z0-9]*(?:[-_][a-z0-9]+)+$/i.test(cleaned) && !/[\u4e00-\u9fff]/.test(cleaned)) {
    return true;
  }
  return false;
}

/**
 * Extracts human-readable natural language strings (titles, table headers/cells,
 * callouts, text bodies, button labels) from a ```ui Gen-UI block while stripping
 * component syntax shells, style props (tone/unit/icon/...), Send/Load arguments,
 * URLs, and enum noise.
 */
export function extractReadableGenUiText(block: string, maxLength = GENUI_EXTRACT_LIMIT): string {
  if (!block || !block.trim()) return "";

  const collected: string[] = [];
  const seen = new Set<string>();
  let totalLen = 0;

  let i = 0;
  const len = block.length;
  while (i < len) {
    const ch = block[i];
    if (ch !== '"' && ch !== "'") {
      i++;
      continue;
    }

    // Inspect prefix before this string literal to detect style props or Send/Load calls
    const prefixStart = Math.max(0, i - 48);
    const prefix = block.slice(prefixStart, i);

    const quote = ch;
    i++;
    let value = "";
    while (i < len) {
      const c = block[i];
      if (c === "\\") {
        if (i + 1 < len) {
          const next = block[i + 1];
          if (next === "n") value += " ";
          else if (next === "t") value += " ";
          else if (next === "r") value += "";
          else value += next;
          i += 2;
          continue;
        }
        i++;
        continue;
      }
      if (c === quote) {
        i++;
        break;
      }
      value += c;
      i++;
    }

    const propMatch = prefix.match(/([A-Za-z_][A-Za-z0-9_]*)\s*:\s*$/);
    if (propMatch && GENUI_SKIP_PROP_KEYS.has(propMatch[1].toLowerCase())) {
      continue;
    }

    const callMatch = prefix.match(/([A-Za-z_][A-Za-z0-9_]*)\s*\(\s*$/);
    if (callMatch && GENUI_SKIP_CALLS.has(callMatch[1].toLowerCase())) {
      continue;
    }

    const cleaned = value.replace(/\s+/g, " ").trim();
    if (isNoisyGenUiLiteral(cleaned)) continue;

    const dedupeKey = cleaned.toLowerCase();
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    const sepLen = collected.length > 0 ? 3 : 0; // " · "
    if (totalLen + sepLen + cleaned.length > maxLength) {
      const remaining = maxLength - totalLen - sepLen;
      if (remaining >= 12) {
        collected.push(cleaned.slice(0, remaining).trimEnd());
      }
      break;
    }

    collected.push(cleaned);
    totalLen += sepLen + cleaned.length;
  }

  return collected.join(" · ");
}

export function normalizeFeedbackMessage(text: string): string {
  return text.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, "");
}

export function computeMessageSimilarity(a: string, b: string): number {
  const na = normalizeFeedbackMessage(a);
  const nb = normalizeFeedbackMessage(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;

  // 1) Longest common substring ratio
  const short = na.length <= nb.length ? na : nb;
  const long = na.length <= nb.length ? nb : na;
  let maxLcs = 0;
  let prev = new Uint16Array(short.length + 1);
  let curr = new Uint16Array(short.length + 1);
  for (let i = 1; i <= long.length; i++) {
    const ch = long.charCodeAt(i - 1);
    for (let j = 1; j <= short.length; j++) {
      if (ch === short.charCodeAt(j - 1)) {
        const v = prev[j - 1] + 1;
        curr[j] = v;
        if (v > maxLcs) maxLcs = v;
      } else {
        curr[j] = 0;
      }
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }
  const lcsRatio = maxLcs / long.length;

  // 2) Multiset character Dice similarity
  const counts = new Map<string, number>();
  for (const ch of na) {
    counts.set(ch, (counts.get(ch) ?? 0) + 1);
  }
  let overlap = 0;
  for (const ch of nb) {
    const c = counts.get(ch) ?? 0;
    if (c > 0) {
      overlap++;
      counts.set(ch, c - 1);
    }
  }
  const diceRatio = (2 * overlap) / (na.length + nb.length);

  return Math.max(lcsRatio, diceRatio);
}

/**
 * Clean noisy fenced code blocks and excess whitespace while preserving both
 * the opening context (head) and the trailing question/options (tail) of long replies.
 * For ```ui Gen-UI cards, extract readable natural-language text instead of erasing them.
 */
export function formatLeaderSnippet(
  raw: string,
  headLimit = SNIPPET_HEAD_LIMIT,
  tailLimit = SNIPPET_TAIL_LIMIT,
): string {
  const withoutCode = raw
    .replace(/```ui\b[^\n]*\n?([\s\S]*?)```/g, (_match, block: string) => {
      const readable = extractReadableGenUiText(block);
      return readable ? `\n${readable}\n` : " [ui] ";
    })
    .replace(/```app[\s\S]*?```/g, " [app] ")
    .replace(/```[\w-]*\n?[\s\S]*?```/g, " [code] ");

  const normalized = withoutCode
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .filter(Boolean)
    .join("\n")
    .trim();

  if (normalized.length <= headLimit + tailLimit) {
    return normalized;
  }

  const head = normalized.slice(0, headLimit).trimEnd();
  const tail = normalized.slice(-tailLimit).trimStart();
  return `${head}\n...\n${tail}`;
}

export function buildJevRoutePayload(
  message: string,
  candidates: readonly JevRouteCandidate[],
  model: string,
): {
  model: string;
  state: string;
  questions: {
    route: {
      type: "choice";
      instructions: string;
      criteria: Record<string, string>;
    };
  };
} {
  // Keep Jev state objective and bias-free: no positional "right above input" hint that overpowers semantics
  const limited = candidates.slice(0, 8);
  const criteria: Record<string, string> = {};
  const stateLines: string[] = [
    `User message: ${message.slice(0, 500)}`,
    "",
    "Active task Leaders:",
  ];

  limited.forEach((cand, idx) => {
    const key = `leader_${idx}`;
    const cleanSnippet = formatLeaderSnippet(cand.snippet);
    const cleanLastUser = cand.lastUserMessage
      ? cand.lastUserMessage.replace(/\s+/g, " ").trim().slice(0, LAST_USER_MESSAGE_LIMIT)
      : "";
    const metaParts = [
      cand.goalTitle ? `Goal: ${cand.goalTitle}` : null,
      cand.branch ? `Branch: ${cand.branch}` : null,
    ].filter(Boolean);
    const metaText = metaParts.length > 0 ? ` [${metaParts.join(" | ")}]` : "";
    const shortTopic = cand.goalTitle || cleanSnippet.replace(/\s+/g, " ").slice(0, 120);

    criteria[key] =
      `A direct reply or follow-up to task "${cand.workspaceTitle}" (${shortTopic}), based on its topic, goal, user's previous message, or the Leader's latest reply.`;

    const blockLines = [`- [${key}] Task "${cand.workspaceTitle}"${metaText}`];
    if (cleanLastUser) {
      blockLines.push(`  User's previous message: ${cleanLastUser}`);
    }
    blockLines.push(`  Leader's latest reply: ${cleanSnippet}`);
    stateLines.push(blockLines.join("\n"));
  });

  criteria.secretary =
    "Personal secretary: managing todos, reminders, or memos; asking for overall progress across tasks; starting a brand-new unrelated task; general chat; or short generic replies that could apply equally to multiple active tasks. Also any forwarding, routing or ask-on-behalf instruction addressed to the secretary (e.g. \"不用你回答，发给 XX leader\", \"转给 XX\", \"你去问问 XX\") — these meta-instructions always belong to secretary, not to the named Leader.";

  return {
    model,
    state: stateLines.join("\n"),
    questions: {
      route: {
        type: "choice",
        instructions:
          "Route the user's message to either a specific active task Leader (leader_N) or the personal secretary. Choose leader_N when the user is replying to that Leader's latest message or options, continuing the thread from their previous message in that task, or giving instructions specific to that task's topic or goal. Choose secretary for todos/memos, global status checks, creating new tasks, casual chat, or when a brief generic reply cannot be distinguished between multiple tasks. Any forwarding, routing or ask-on-behalf instruction addressed to the secretary (e.g. \"不用你回答，发给 XX leader\", \"转给 XX\", \"你去问问 XX\") is a meta-instruction for the secretary: always choose secretary, never forward the meta-instruction directly to that Leader.",
        criteria,
      },
    },
  };
}

export function buildOpenAIChatRoutePayload(
  message: string,
  candidates: readonly JevRouteCandidate[],
  model: string,
): {
  model: string;
  temperature: number;
  messages: Array<{ role: "system" | "user"; content: string }>;
} {
  const base = buildJevRoutePayload(message, candidates, model);
  const { instructions, criteria } = base.questions.route;
  const choiceKeys = Object.keys(criteria);
  const criteriaLines = choiceKeys.map((k) => `- ${k}: ${criteria[k]}`).join("\n");
  const choiceUnion = choiceKeys.map((k) => `"${k}"`).join(" | ");

  const systemPrompt = [
    instructions,
    "",
    "Valid choices and criteria:",
    criteriaLines,
    "",
    `Respond ONLY with a single JSON object matching: {"choice": ${choiceUnion}, "confidence": <number between 0.0 and 1.0>}. Do not include markdown fences or extra commentary.`,
  ].join("\n");

  return {
    model,
    temperature: 0,
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: base.state },
    ],
  };
}

export function parseOpenAIRouteResponse(
  rawContent: string,
  validChoices: readonly string[],
): { choice: string; confidence: number } | null {
  const trimmed = rawContent.trim();
  if (!trimmed) return null;

  const fencedMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidateStr = fencedMatch ? fencedMatch[1].trim() : trimmed;

  let parsed: unknown;
  try {
    parsed = JSON.parse(candidateStr);
  } catch {
    const start = candidateStr.indexOf("{");
    const end = candidateStr.lastIndexOf("}");
    if (start < 0 || end <= start) return null;
    try {
      parsed = JSON.parse(candidateStr.slice(start, end + 1));
    } catch {
      return null;
    }
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return null;
  }
  const obj = parsed as { choice?: unknown; confidence?: unknown };
  if (typeof obj.choice !== "string" || !validChoices.includes(obj.choice)) {
    return null;
  }
  const conf =
    typeof obj.confidence === "number" && Number.isFinite(obj.confidence)
      ? Math.max(0, Math.min(1, obj.confidence))
      : 0;
  return { choice: obj.choice, confidence: conf };
}

interface RecentRouteDecisionRecord {
  id: string;
  tsMs: number;
  message: string;
  target: "leader" | "secretary";
  workspaceId: string | null;
  workspaceTitle: string | null;
}

export class JevPolicyRouter {
  private readonly configPath: string;
  private readonly logPath: string;
  private readonly maxLogBytes: number;
  private readonly feedbackWindowMs: number;
  private readonly recentDecisions: RecentRouteDecisionRecord[] = [];
  private cachedConfig: JevConfig | null = null;
  private lastStatus: "ok" | "error" | "untested" = "untested";
  private lastLatencyMs: number | null = null;
  private lastError: string | null = null;

  constructor(configPath?: string, logPathOrOptions?: string | JevPolicyRouterOptions) {
    this.configPath =
      configPath ??
      path.join(os.homedir(), ".paseo", "plugin-data", "paseo-task-view", "jev-config.json");
    const opts: JevPolicyRouterOptions =
      typeof logPathOrOptions === "string"
        ? { logPath: logPathOrOptions }
        : (logPathOrOptions ?? {});
    this.logPath =
      opts.logPath ?? path.join(path.dirname(this.configPath), "jev-route-logs.jsonl");
    this.maxLogBytes =
      typeof opts.maxLogBytes === "number" && opts.maxLogBytes > 0
        ? opts.maxLogBytes
        : DEFAULT_MAX_LOG_BYTES;
    this.feedbackWindowMs =
      typeof opts.feedbackWindowMs === "number" && opts.feedbackWindowMs > 0
        ? opts.feedbackWindowMs
        : DEFAULT_FEEDBACK_WINDOW_MS;
  }

  private async appendJsonlRecord(record: object): Promise<void> {
    try {
      const dir = path.dirname(this.logPath);
      await mkdir(dir, { recursive: true });
      try {
        const st = await stat(this.logPath);
        if (st.size >= this.maxLogBytes) {
          await rename(this.logPath, `${this.logPath}.1`);
        }
      } catch {
        // Log file does not exist yet
      }
      const line = `${JSON.stringify(record)}\n`;
      await appendFile(this.logPath, line, { encoding: "utf-8", mode: 0o600 });
      await chmod(this.logPath, 0o600).catch(() => {});
    } catch {
      // Never block or break routing if log file is unwritable
    }
  }

  private pushRecentDecision(entry: JevRouteLogEntry): void {
    const tsMs = Date.parse(entry.ts);
    const nowMs = Number.isFinite(tsMs) ? tsMs : Date.now();
    this.recentDecisions.push({
      id: entry.id,
      tsMs: nowMs,
      message: entry.message,
      target: entry.decision.target,
      workspaceId: entry.decision.workspaceId,
      workspaceTitle: entry.decision.workspaceTitle,
    });
    const cutoff = nowMs - this.feedbackWindowMs;
    while (
      this.recentDecisions.length > RECENT_DECISION_MAX_SIZE ||
      (this.recentDecisions.length > 0 && this.recentDecisions[0].tsMs < cutoff)
    ) {
      this.recentDecisions.shift();
    }
  }

  private async appendRouteLog(entry: Omit<JevRouteLogEntry, "id" | "recordType">): Promise<void> {
    const fullEntry: JevRouteLogEntry = {
      id: randomUUID(),
      recordType: "decision",
      ...entry,
    };
    this.pushRecentDecision(fullEntry);
    await this.appendJsonlRecord(fullEntry);
  }

  private findMatchingDecision(
    records: readonly RecentRouteDecisionRecord[],
    input: RecordFeedbackInput,
    trimmed: string,
    nowMs: number,
    cutoff: number,
  ): RecentRouteDecisionRecord | null {
    for (let i = records.length - 1; i >= 0; i--) {
      const rec = records[i];
      if (rec.tsMs > nowMs || rec.tsMs < cutoff) continue;
      if (input.correctedTarget.target === "secretary" && rec.target !== "leader") continue;
      const exact = rec.message.trim() === trimmed;
      if (exact || computeMessageSimilarity(rec.message, trimmed) >= FEEDBACK_SIMILARITY_THRESHOLD) {
        return rec;
      }
    }
    return null;
  }

  async recordFeedback(input: RecordFeedbackInput): Promise<JevRouteFeedbackEntry | null> {
    const trimmed = input.message.trim();
    if (!trimmed) return null;

    const nowMs = typeof input.nowMs === "number" && Number.isFinite(input.nowMs) ? input.nowMs : Date.now();
    const cutoff = nowMs - this.feedbackWindowMs;

    let matched = this.findMatchingDecision(this.recentDecisions, input, trimmed, nowMs, cutoff);
    if (!matched) {
      // Memory window missed (hot reload / evicted): fall back to recent on-disk decisions
      const disk = await this.readRecentRouteLogs(FEEDBACK_DISK_LOOKBACK);
      const records: RecentRouteDecisionRecord[] = [];
      for (const e of disk.reverse()) {
        const tsMs = Date.parse(e?.ts);
        if (!Number.isFinite(tsMs) || typeof e.message !== "string" || !e.decision) continue;
        records.push({
          id: e.id,
          tsMs,
          message: e.message,
          target: e.decision.target,
          workspaceId: e.decision.workspaceId ?? null,
          workspaceTitle: e.decision.workspaceTitle ?? null,
        });
      }
      matched = this.findMatchingDecision(records, input, trimmed, nowMs, cutoff);
    }

    if (!matched) {
      if (!input.isRedirect) return null;
      const orphan: JevRouteFeedbackEntry = {
        id: randomUUID(),
        recordType: "feedback",
        ts: new Date(nowMs).toISOString(),
        routeLogId: null,
        feedbackKind:
          input.correctedTarget.target === "secretary" ? "misrouted_to_leader" : "missed_to_secretary",
        originalMessage: sanitizeLogError(trimmed.slice(0, MESSAGE_LOG_LIMIT)) ?? "",
        originalTarget: null,
        correctedTarget: {
          target: input.correctedTarget.target,
          workspaceId: input.correctedTarget.workspaceId ?? null,
          workspaceTitle: input.correctedTarget.workspaceTitle ?? null,
        },
        delayMs: null,
      };
      await this.appendJsonlRecord(orphan);
      return orphan;
    }

    let feedbackKind: JevRouteFeedbackKind;
    if (input.correctedTarget.target === "secretary") {
      // User clicked "改发给秘书" after Jev routed this message to a Leader
      feedbackKind = "misrouted_to_leader";
    } else if (matched.target === "secretary") {
      // User clicked "改发给『xxx』" or manually @/quoted to a Leader after Jev sent it to Secretary
      feedbackKind = "missed_to_secretary";
    } else if (matched.workspaceId !== input.correctedTarget.workspaceId) {
      // User resent to a different Leader than the one Jev chose
      feedbackKind = "wrong_leader";
    } else {
      // Resending to the exact same Leader is not a wrong_leader badcase
      return null;
    }

    const sanitizedOriginal = sanitizeLogError(matched.message.slice(0, MESSAGE_LOG_LIMIT)) ?? "";
    const feedbackEntry: JevRouteFeedbackEntry = {
      id: randomUUID(),
      recordType: "feedback",
      ts: new Date(nowMs).toISOString(),
      routeLogId: matched.id,
      feedbackKind,
      originalMessage: sanitizedOriginal,
      originalTarget: {
        target: matched.target,
        workspaceId: matched.workspaceId,
        workspaceTitle: matched.workspaceTitle,
      },
      correctedTarget: {
        target: input.correctedTarget.target,
        workspaceId: input.correctedTarget.workspaceId ?? null,
        workspaceTitle: input.correctedTarget.workspaceTitle ?? null,
      },
      delayMs: Math.max(0, nowMs - matched.tsMs),
    };

    await this.appendJsonlRecord(feedbackEntry);
    return feedbackEntry;
  }

  async readRecentRouteLogs(limit = 50): Promise<JevRouteLogEntry[]> {
    const cap = Math.max(0, Math.floor(limit));
    if (cap === 0) return [];
    let raw: string;
    try {
      raw = await readFile(this.logPath, "utf-8");
    } catch {
      return [];
    }
    const lines = raw.split(/\r?\n/);
    const out: JevRouteLogEntry[] = [];
    for (let i = lines.length - 1; i >= 0 && out.length < cap; i--) {
      const line = lines[i]?.trim();
      if (!line) continue;
      try {
        const parsed = JSON.parse(line);
        if (
          parsed &&
          typeof parsed === "object" &&
          !Array.isArray(parsed) &&
          (parsed as { recordType?: unknown }).recordType !== "feedback"
        ) {
          out.push(parsed as JevRouteLogEntry);
        }
      } catch {
        // Skip corrupted lines
      }
    }
    return out;
  }

  async readRecentRouteFeedback(limit = 50): Promise<JevRouteFeedbackEntry[]> {
    const cap = Math.max(0, Math.floor(limit));
    if (cap === 0) return [];
    let raw: string;
    try {
      raw = await readFile(this.logPath, "utf-8");
    } catch {
      return [];
    }
    const lines = raw.split(/\r?\n/);
    const out: JevRouteFeedbackEntry[] = [];
    for (let i = lines.length - 1; i >= 0 && out.length < cap; i--) {
      const line = lines[i]?.trim();
      if (!line) continue;
      try {
        const parsed = JSON.parse(line);
        if (
          parsed &&
          typeof parsed === "object" &&
          !Array.isArray(parsed) &&
          (parsed as { recordType?: unknown }).recordType === "feedback"
        ) {
          out.push(parsed as JevRouteFeedbackEntry);
        }
      } catch {
        // Skip corrupted lines
      }
    }
    return out;
  }

  private async loadConfig(): Promise<JevConfig | null> {
    if (this.cachedConfig) return this.cachedConfig;
    const envKey = process.env.TYPESAFE_API_KEY?.trim();
    const envEndpoint = process.env.TYPESAFE_ENDPOINT?.trim();

    let fileCfg: Partial<JevConfig> = {};
    try {
      const raw = await readFile(this.configPath, "utf-8");
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object") {
        fileCfg = parsed as Partial<JevConfig>;
      }
    } catch {
      // No saved config file yet
    }

    const apiKey = envKey || fileCfg.apiKey?.trim() || "";
    const endpoint = envEndpoint || fileCfg.endpoint?.trim() || DEFAULT_ENDPOINT;
    const model = fileCfg.model?.trim() || DEFAULT_MODEL;
    const confidenceThreshold =
      typeof fileCfg.confidenceThreshold === "number" &&
      fileCfg.confidenceThreshold > 0 &&
      fileCfg.confidenceThreshold <= 1
        ? fileCfg.confidenceThreshold
        : DEFAULT_THRESHOLD;

    if (!apiKey) return null;
    this.cachedConfig = { apiKey, endpoint, model, confidenceThreshold };
    return this.cachedConfig;
  }

  async saveConfig(input: {
    apiKey: string;
    endpoint?: string;
    model?: string;
    confidenceThreshold?: number;
  }): Promise<JevStatusSnapshot> {
    const next: JevConfig = {
      apiKey: input.apiKey.trim(),
      endpoint: input.endpoint?.trim() || DEFAULT_ENDPOINT,
      model: input.model?.trim() || DEFAULT_MODEL,
      confidenceThreshold:
        typeof input.confidenceThreshold === "number" &&
        input.confidenceThreshold > 0 &&
        input.confidenceThreshold <= 1
          ? input.confidenceThreshold
          : DEFAULT_THRESHOLD,
    };
    await mkdir(path.dirname(this.configPath), { recursive: true });
    await writeFile(this.configPath, `${JSON.stringify(next, null, 2)}\n`, "utf-8");
    await chmod(this.configPath, 0o600).catch(() => {});
    this.cachedConfig = next.apiKey ? next : null;
    this.lastStatus = "untested";
    this.lastError = null;
    this.lastLatencyMs = null;
    return this.getStatus();
  }

  async getStatus(): Promise<JevStatusSnapshot> {
    const cfg = await this.loadConfig();
    return {
      configured: Boolean(cfg?.apiKey),
      endpoint: cfg?.endpoint ?? DEFAULT_ENDPOINT,
      model: cfg?.model ?? DEFAULT_MODEL,
      lastStatus: this.lastStatus,
      lastLatencyMs: this.lastLatencyMs,
      lastError: this.lastError,
    };
  }

  async routeMessage(
    message: string,
    candidates: readonly JevRouteCandidate[],
  ): Promise<JevRouteDecision> {
    if (candidates.length === 0) {
      return {
        target: "secretary",
        confidence: 1,
        latencyMs: 0,
        via: "fallback",
      };
    }

    const limited = candidates.slice(0, 8);
    const loggedMessage = message.slice(0, MESSAGE_LOG_LIMIT);
    const loggedCandidates = buildLogCandidates(limited);
    const cfg = await this.loadConfig();

    if (!cfg) {
      await this.appendRouteLog({
        ts: new Date().toISOString(),
        protocol: "none",
        model: null,
        message: loggedMessage,
        candidates: loggedCandidates,
        rawChoice: null,
        prob: null,
        margin: null,
        probabilities: null,
        thresholds: {
          confidence: DEFAULT_THRESHOLD,
          margin: DEFAULT_MARGIN_THRESHOLD,
        },
        decision: {
          target: "secretary",
          via: "fallback",
          reason: "unconfigured",
          workspaceId: null,
          workspaceTitle: null,
        },
        latencyMs: 0,
        error: null,
      });
      return {
        target: "secretary",
        confidence: 1,
        latencyMs: 0,
        via: "fallback",
      };
    }

    const useOpenAIChat = isOpenAIChatCompletionsEndpoint(cfg.endpoint);
    const protocol: "openai" | "systemone" = useOpenAIChat ? "openai" : "systemone";
    const thresholds = {
      confidence: cfg.confidenceThreshold,
      margin: DEFAULT_MARGIN_THRESHOLD,
    };
    const payload = useOpenAIChat
      ? buildOpenAIChatRoutePayload(message, limited, cfg.model)
      : buildJevRoutePayload(message, limited, cfg.model);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    const t0 = Date.now();

    try {
      const res = await fetch(cfg.endpoint, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${cfg.apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

      const latencyMs = Date.now() - t0;
      this.lastLatencyMs = latencyMs;

      if (!res.ok) {
        const rawErr = await res.text().catch(() => "");
        let msg = `HTTP ${res.status}`;
        try {
          const parsed = JSON.parse(rawErr) as { detail?: { message?: string }; error?: { message?: string } };
          const detailMsg = parsed?.detail?.message || parsed?.error?.message;
          if (detailMsg) msg = `HTTP ${res.status}: ${detailMsg}`;
        } catch {
          if (rawErr.trim()) msg = `HTTP ${res.status}: ${rawErr.trim().slice(0, 140)}`;
        }
        this.lastStatus = "error";
        this.lastError = msg;
        await this.appendRouteLog({
          ts: new Date().toISOString(),
          protocol,
          model: cfg.model,
          message: loggedMessage,
          candidates: loggedCandidates,
          rawChoice: null,
          prob: null,
          margin: null,
          probabilities: null,
          thresholds,
          decision: {
            target: "secretary",
            via: "fallback",
            reason: "http_error",
            workspaceId: null,
            workspaceTitle: null,
          },
          latencyMs,
          error: sanitizeLogError(msg),
        });
        return {
          target: "secretary",
          confidence: 0,
          latencyMs,
          via: "fallback",
          error: msg,
        };
      }

      if (useOpenAIChat) {
        const data = (await res.json()) as {
          choices?: Array<{
            message?: {
              content?: string | Array<{ type?: string; text?: string }>;
            };
          }>;
        };
        const rawContent = data?.choices?.[0]?.message?.content;
        const contentText =
          typeof rawContent === "string"
            ? rawContent
            : Array.isArray(rawContent)
              ? rawContent.map((part) => (typeof part?.text === "string" ? part.text : "")).join("")
              : "";
        const validChoices = [
          ...limited.map((_, idx) => `leader_${idx}`),
          "secretary",
        ];
        const parsedRoute = parseOpenAIRouteResponse(contentText, validChoices);
        if (!parsedRoute) {
          const msg = "Invalid JSON route response from OpenAI-compatible endpoint";
          this.lastStatus = "error";
          this.lastError = msg;
          await this.appendRouteLog({
            ts: new Date().toISOString(),
            protocol,
            model: cfg.model,
            message: loggedMessage,
            candidates: loggedCandidates,
            rawChoice: null,
            prob: null,
            margin: null,
            probabilities: null,
            thresholds,
            decision: {
              target: "secretary",
              via: "fallback",
              reason: "parse_error",
              workspaceId: null,
              workspaceTitle: null,
            },
            latencyMs,
            error: sanitizeLogError(msg),
          });
          return {
            target: "secretary",
            confidence: 0,
            latencyMs,
            via: "fallback",
            error: msg,
          };
        }

        this.lastStatus = "ok";
        this.lastError = null;

        let reason: JevRouteDecisionReason;
        if (parsedRoute.choice === "secretary") {
          reason = "model_chose_secretary";
        } else if (parsedRoute.choice.startsWith("leader_")) {
          const idx = Number.parseInt(parsedRoute.choice.slice("leader_".length), 10);
          const picked = Number.isFinite(idx) ? limited[idx] : undefined;
          if (!picked) {
            reason = "invalid_choice";
          } else if (parsedRoute.confidence < cfg.confidenceThreshold) {
            reason = "below_threshold";
          } else {
            await this.appendRouteLog({
              ts: new Date().toISOString(),
              protocol,
              model: cfg.model,
              message: loggedMessage,
              candidates: loggedCandidates,
              rawChoice: parsedRoute.choice,
              prob: parsedRoute.confidence,
              margin: parsedRoute.confidence,
              probabilities: null,
              thresholds,
              decision: {
                target: "leader",
                via: "jev",
                reason: "matched",
                workspaceId: picked.workspaceId,
                workspaceTitle: picked.workspaceTitle,
              },
              latencyMs,
              error: null,
            });
            return {
              target: "leader",
              workspaceId: picked.workspaceId,
              agentId: picked.agentId,
              workspaceTitle: picked.workspaceTitle,
              confidence: parsedRoute.confidence,
              latencyMs,
              via: "jev",
            };
          }
        } else {
          reason = "invalid_choice";
        }

        await this.appendRouteLog({
          ts: new Date().toISOString(),
          protocol,
          model: cfg.model,
          message: loggedMessage,
          candidates: loggedCandidates,
          rawChoice: parsedRoute.choice,
          prob: parsedRoute.confidence,
          margin: parsedRoute.confidence,
          probabilities: null,
          thresholds,
          decision: {
            target: "secretary",
            via: "jev",
            reason,
            workspaceId: null,
            workspaceTitle: null,
          },
          latencyMs,
          error: null,
        });
        return {
          target: "secretary",
          confidence: parsedRoute.confidence,
          latencyMs,
          via: "jev",
        };
      }

      const data = (await res.json()) as {
        answers?: {
          route?: {
            choice?: string;
            confidence?: number;
            probabilities?: Record<string, number>;
          };
        };
      };

      const routeAnswer = data?.answers?.route;
      const choice = routeAnswer?.choice ?? "secretary";
      const probabilities =
        routeAnswer?.probabilities && typeof routeAnswer.probabilities === "object"
          ? routeAnswer.probabilities
          : null;
      const prob =
        typeof probabilities?.[choice] === "number" ? probabilities[choice] : 0.5;
      const marginConfidence =
        typeof routeAnswer?.confidence === "number" ? routeAnswer.confidence : prob;

      this.lastStatus = "ok";
      this.lastError = null;

      // Dual-gate: require both high class probability AND high top1-vs-top2 confidence margin
      // before bypassing the Secretary Agent, so ambiguous messages safely fall back to Secretary.
      let reason: JevRouteDecisionReason;
      if (choice === "secretary") {
        reason = "model_chose_secretary";
      } else if (choice.startsWith("leader_")) {
        const idx = Number.parseInt(choice.slice("leader_".length), 10);
        const picked = Number.isFinite(idx) ? limited[idx] : undefined;
        if (!picked) {
          reason = "invalid_choice";
        } else if (prob < cfg.confidenceThreshold) {
          reason = "below_threshold";
        } else if (marginConfidence < DEFAULT_MARGIN_THRESHOLD) {
          reason = "below_margin";
        } else {
          await this.appendRouteLog({
            ts: new Date().toISOString(),
            protocol,
            model: cfg.model,
            message: loggedMessage,
            candidates: loggedCandidates,
            rawChoice: choice,
            prob,
            margin: marginConfidence,
            probabilities,
            thresholds,
            decision: {
              target: "leader",
              via: "jev",
              reason: "matched",
              workspaceId: picked.workspaceId,
              workspaceTitle: picked.workspaceTitle,
            },
            latencyMs,
            error: null,
          });
          return {
            target: "leader",
            workspaceId: picked.workspaceId,
            agentId: picked.agentId,
            workspaceTitle: picked.workspaceTitle,
            confidence: prob,
            latencyMs,
            via: "jev",
          };
        }
      } else {
        reason = "invalid_choice";
      }

      await this.appendRouteLog({
        ts: new Date().toISOString(),
        protocol,
        model: cfg.model,
        message: loggedMessage,
        candidates: loggedCandidates,
        rawChoice: choice,
        prob,
        margin: marginConfidence,
        probabilities,
        thresholds,
        decision: {
          target: "secretary",
          via: "jev",
          reason,
          workspaceId: null,
          workspaceTitle: null,
        },
        latencyMs,
        error: null,
      });
      return {
        target: "secretary",
        confidence: prob,
        latencyMs,
        via: "jev",
      };
    } catch (err) {
      const latencyMs = Date.now() - t0;
      const msg = err instanceof Error ? err.message : String(err);
      this.lastStatus = "error";
      this.lastLatencyMs = latencyMs;
      this.lastError = msg;
      await this.appendRouteLog({
        ts: new Date().toISOString(),
        protocol,
        model: cfg.model,
        message: loggedMessage,
        candidates: loggedCandidates,
        rawChoice: null,
        prob: null,
        margin: null,
        probabilities: null,
        thresholds,
        decision: {
          target: "secretary",
          via: "fallback",
          reason: "timeout_or_network",
          workspaceId: null,
          workspaceTitle: null,
        },
        latencyMs,
        error: sanitizeLogError(msg),
      });
      return {
        target: "secretary",
        confidence: 0,
        latencyMs,
        via: "fallback",
        error: msg,
      };
    } finally {
      clearTimeout(timer);
    }
  }
}
