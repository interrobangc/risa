// duplicate-rules.ts: finds one rule stated in two places (RISA-1935). A rule is a
// normalised sentence (lowercased; backticks, markup and punctuation stripped; whitespace
// collapsed) of at least MIN_WORDS words; a duplicate is one found in two different sources.
// The same source twice is ignored. Pure: it reads no file.
import { createHash } from "node:crypto";

export const MIN_WORDS = 12;

export type Source = { name: string; text: string };
export type Duplicate = { hash: string; sources: string[]; sentence: string };

/** A sentence lowercased, backticks, markup and punctuation stripped, whitespace collapsed. */
export function normalise(sentence: string): string {
  return sentence
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Short hash of a normalised sentence. */
export const sentenceHash = (normalised: string): string =>
  createHash("sha256").update(normalised).digest("hex").slice(0, 10);

/** The normalised sentences of a text that have at least MIN_WORDS words. */
function sentencesOf(text: string): Set<string> {
  const found = new Set<string>();
  // Blocks end at a blank line or where a list item, heading or table row starts.
  for (const block of text.split(/\n\s*\n|\n(?=\s*(?:[-*#|]|\d+\.)\s)/)) {
    for (const raw of block.split(/(?<=[.!?])\s+/)) {
      const n = normalise(raw);
      if (n.split(" ").length >= MIN_WORDS) found.add(n);
    }
  }
  return found;
}

/** Each sentence of at least MIN_WORDS words found in two or more sources, with its sources. */
export function findDuplicates(sources: Source[]): Duplicate[] {
  const bySentence = new Map<string, Set<string>>();
  for (const { name, text } of sources) {
    for (const s of sentencesOf(text)) {
      if (!bySentence.has(s)) bySentence.set(s, new Set());
      bySentence.get(s)!.add(name);
    }
  }
  return [...bySentence]
    .filter(([, names]) => names.size >= 2)
    .map(([sentence, names]) => ({ hash: sentenceHash(sentence), sources: [...names].sort(), sentence }))
    .sort((a, b) => a.hash.localeCompare(b.hash));
}
