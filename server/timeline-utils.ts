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
  if (role === "user" && text && /^\[leader-followup:[0-9a-f-]{36}\](?:\s|$)/i.test(text)) return null;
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

export type LeaderTurnBlock = { type: "text"; text: string };

const TURN_TEXT_MAX = 60_000;

/**
 * The newest assistant turn's prose, tool calls omitted. Walks back to the last
 * user message; text chunks (even ones split by tool calls) are merged into one.
 */
export function readLeaderTurn(entries: readonly unknown[]): LeaderTurnBlock[] {
  const chunks: string[] = [];
  for (let i = entries.length - 1; i >= 0; i--) {
    const item = asRecord(asRecord(entries[i])?.item);
    const type = readTimelineType(item);
    if (type === "user_message" || type === "user") break;
    if (type === "assistant_message" || type === "assistant") {
      const text = extractTimelineText(item);
      if (text) chunks.push(text);
    }
  }
  if (!chunks.length) return [];
  return [{ type: "text", text: truncateTimelineText(chunks.reverse().join("\n\n"), TURN_TEXT_MAX) }];
}
