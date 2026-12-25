export type TimelineMessage = {
  role: "user" | "assistant";
  text: string;
  timestamp: string | null;
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" ? value as Record<string, unknown> : null;
}

export function readTimelineType(item: unknown): string {
  const type = asRecord(item)?.type;
  return typeof type === "string" ? type : "";
}

export function extractTimelineText(item: unknown): string | null {
  const record = asRecord(item);
  if (!record) return null;
  for (const field of ["text", "content", "message"] as const) {
    const value = record[field];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  if (!Array.isArray(record.parts)) return null;
  const text = record.parts
    .flatMap((part) => {
      const value = asRecord(part)?.text;
      return typeof value === "string" && value ? [value] : [];
    })
    .join("\n")
    .trim();
  return text || null;
}

export function readTimelineTimestamp(entry: unknown): string | null {
  const record = asRecord(entry);
  const itemTimestamp = asRecord(record?.item)?.timestamp;
  if (typeof itemTimestamp === "string" && itemTimestamp.trim()) return itemTimestamp;
  const entryTimestamp = record?.timestamp;
  return typeof entryTimestamp === "string" && entryTimestamp.trim() ? entryTimestamp : null;
}

export function readTimelineMessage(entry: unknown): TimelineMessage | null {
  const item = asRecord(entry)?.item;
  const type = readTimelineType(item);
  const role = type === "user_message" || type === "user"
    ? "user"
    : type === "assistant_message" || type === "assistant" ? "assistant" : null;
  if (!role) return null;
  const text = extractTimelineText(item);
  return text ? { role, text, timestamp: readTimelineTimestamp(entry) } : null;
}

// SDK timeline pages are already in ascending sequence order, including rows
// with missing or equal timestamps.
export function readTimelineMessages(entries: readonly unknown[]): TimelineMessage[] {
  const messages: TimelineMessage[] = [];
  for (const entry of entries) {
    const message = readTimelineMessage(entry);
    if (message) messages.push(message);
  }
  return messages;
}

export function truncateTimelineText(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;
  const prefix = text.slice(0, maxLength - 1).replace(/[\uD800-\uDBFF]$/, "");
  return `${prefix}…`;
}

type ToolStatus = "running" | "completed" | "failed" | "canceled";
export type LeaderTurnBlock =
  | { type: "text"; text: string }
  | { type: "tool"; name: string; summary: string; status: ToolStatus };

const TOOL_SUMMARY_MAX = 80;
const TURN_TEXT_MAX = 60_000;

function oneLine(value: string, max = TOOL_SUMMARY_MAX): string {
  return truncateTimelineText(value.replace(/\s+/g, " ").trim(), max);
}

/** Short, human-readable argument hint for a tool call row (tool name stays separate). */
export function summarizeToolCall(item: unknown): { name: string; summary: string; status: ToolStatus } | null {
  const record = asRecord(item);
  if (!record || record.type !== "tool_call") return null;
  const name = typeof record.name === "string" && record.name ? record.name : "tool";
  const detail = asRecord(record.detail);
  const str = (value: unknown) => (typeof value === "string" ? value : "");
  let summary = "";
  switch (detail?.type) {
    case "shell": summary = str(detail.command); break;
    case "read": case "edit": case "write": summary = str(detail.filePath); break;
    case "search": summary = str(detail.query); break;
    case "fetch": summary = str(detail.url); break;
    case "sub_agent": summary = str(detail.description) || str(detail.subAgentType); break;
    case "plain_text": summary = str(detail.label) || str(detail.text); break;
    default: break;
  }
  const raw = record.status;
  const status = raw === "running" || raw === "failed" || raw === "canceled" ? raw : "completed";
  return { name, summary: oneLine(summary), status };
}

/**
 * The newest assistant turn in order: prose and tool calls as one-line rows.
 * Walks back to the last user message; consecutive text chunks are merged.
 */
export function readLeaderTurn(entries: readonly unknown[]): LeaderTurnBlock[] {
  const blocks: LeaderTurnBlock[] = [];
  for (let i = entries.length - 1; i >= 0; i--) {
    const item = asRecord(asRecord(entries[i])?.item);
    const type = readTimelineType(item);
    if (type === "user_message" || type === "user") break;
    if (type === "tool_call") {
      const tool = summarizeToolCall(item);
      if (tool) blocks.push({ type: "tool", ...tool });
    } else if (type === "assistant_message" || type === "assistant") {
      const text = extractTimelineText(item);
      if (text) blocks.push({ type: "text", text });
    }
  }
  blocks.reverse();
  const merged: LeaderTurnBlock[] = [];
  for (const block of blocks) {
    const last = merged.at(-1);
    if (block.type === "text" && last?.type === "text") merged[merged.length - 1] = { type: "text", text: `${last.text}\n\n${block.text}` };
    else merged.push(block);
  }
  return merged.map((block) => block.type === "text"
    ? { type: "text", text: truncateTimelineText(block.text, TURN_TEXT_MAX) } : block);
}
