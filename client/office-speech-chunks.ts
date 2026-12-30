// Keep sentence punctuation with its words. The length target is soft for a
// single long word until we hit the RPC limit in UTF-16 code units.
const words = typeof Intl.Segmenter === "function" ? new Intl.Segmenter("zh", { granularity: "word" }) : undefined;

const graphemes = typeof Intl.Segmenter === "function" ? new Intl.Segmenter("zh", { granularity: "grapheme" }) : undefined;
const limit = 160;
const sentencePattern = /\s*.*?(?:[。！？!?；;]+[”’」』）"]*|\.+(?=\s|$)|\n|$)/suy;

function safeEnd(sentence: string) {
  const boundary = graphemes?.segment(sentence).containing(limit)?.index;
  if (boundary) return boundary;
  // No segmenter, or one combining sequence longer than the entire budget.
  return /[\uD800-\uDBFF]/.test(sentence[limit - 1]) ? limit - 1 : limit;
}

function mergedSentences(rest: string, budget: number) {
  let end = 0;
  while (end < rest.length) {
    sentencePattern.lastIndex = end;
    const match = sentencePattern.exec(rest);
    if (!match || !match[0]) break;
    const next = end + match[0].length;
    if (end > 0 && (!/\S/u.test(match[0]) || next > budget)) break;
    end = next;
    if (end >= budget) break;
  }
  return end > 0 ? rest.slice(0, end) : rest;
}

export function speechChunk(rest: string, target = 90) {
  const budget = Math.min(target, limit);
  const sentence = mergedSentences(rest, budget);
  const starts: number[] = [];
  let end = sentence.length;
  const tokens = words?.segment(sentence) ?? sentence.matchAll(/[a-zA-Z0-9_]+(?:['’-][a-zA-Z0-9_]+)*|\P{M}\p{M}*/gu);
  for (const token of tokens) {
    const index = token.index;
    const value = "segment" in token ? token.segment : token[0];
    if (index + value.length > budget && index > 0 && !/^[\s\p{P}]+$/u.test(value)) {
      end = index;
      break;
    }
    if (!/^[\s\p{P}]+$/u.test(value)) starts.push(index);
  }
  const chunk = sentence.slice(0, end > limit ? safeEnd(sentence) : end);
  return {
    chunk,
    // The scroll cursor can be fractional. Only a word start may be replayed.
    cursor(at: number) {
      const display = Math.min(Math.max(0, at), chunk.length * 0.98);
      return [starts.findLast(i => i <= display) ?? 0, display] as const;
    },
  };
}
