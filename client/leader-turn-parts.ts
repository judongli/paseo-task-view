import type { SecretaryInboxItem } from "../shared/secretary-contracts";

export type TurnPart =
  | { kind: "text"; text: string }
  | { kind: "tool"; name: string; summary: string; status: "running" | "completed" | "failed" | "canceled" }
  | { kind: "image"; path: string; alt: string };

const IMAGE_MD = /!\[([^\]]*)\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g;
const LOCAL_IMAGE = /^(?:file:\/\/)?\/[^\s]+\.(?:png|jpe?g|gif|webp)$/i;

/** Local image refs cannot be fetched by the host Markdown; lift them out so we can read them via RPC. */
export function liftLocalImages(markdown: string): { text: string; images: { path: string; alt: string }[] } {
  const images: { path: string; alt: string }[] = [];
  const text = markdown.replace(IMAGE_MD, (whole, alt: string, src: string) => {
    if (!LOCAL_IMAGE.test(src)) return whole;
    images.push({ path: decodeURI(src.replace(/^file:\/\//, "")), alt });
    return "";
  });
  return { text, images };
}

export function turnParts(item: Pick<SecretaryInboxItem, "leaderTurn" | "lastLeaderMessage">): TurnPart[] {
  const blocks = item.leaderTurn?.length
    ? item.leaderTurn
    : item.lastLeaderMessage?.trim() ? [{ type: "text" as const, text: item.lastLeaderMessage }] : [];
  const parts: TurnPart[] = [];
  for (const block of blocks) {
    if (block.type === "tool") {
      parts.push({ kind: "tool", name: block.name, summary: block.summary, status: block.status });
      continue;
    }
    const { text, images } = liftLocalImages(block.text);
    if (text.trim()) parts.push({ kind: "text", text });
    for (const image of images) parts.push({ kind: "image", ...image });
  }
  return parts;
}

export const COLLAPSE_CHARS = 700;
export const COLLAPSE_LINES = 14;
export function isLongText(text: string): boolean {
  return text.length > COLLAPSE_CHARS || text.split("\n").length > COLLAPSE_LINES;
}
