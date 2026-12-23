// A slice's hand-off, read (RISA-5043): its file in the main checkout, which slice a text or a session's
// name is of, and whether a text is the final one. The file's fields and who writes it are
// handoff-write.ts's.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { readName } from "../roles/door.ts";

/** How many non-blank lines isFinal reads for the hand-off line (RISA-2464). */
const HEADER_LINES = 5;

/** TEXT's first five non-blank lines, as headerLine reads them. Pure. */
const headerLines = (text: string) =>
  text
    .split("\n")
    .filter((l) => l.trim() !== "")
    .slice(0, HEADER_LINES)
    .map(headerLine);

/** The number in a header LINE that is a hand-off line (`hand-off: slice <n>`), or null. Pure. */
const lineSlice = (line: string) => {
  const m = /^hand-off: slice (\d+)(?:$|[^\w.-])/.exec(line);
  return m ? m[1] : null;
};

/**
 * Whether TEXT is slice N's final hand-off: a line `Hand-off: slice <n>` (heading marks,
 * bold, case and trailing punctuation aside) among its first five non-blank lines, so a
 * short preamble before it still counts (RISA-2464). A note after the number counts too
 * (`Hand-off: slice 6 (CI fix)`, a fix round's; RISA-3389), not more of a number or name
 * (`slice 22`, `slice 2-1`). Pure.
 */
export function isFinal(text: unknown, n: number | string) {
  if (typeof text !== "string") return false;
  const want = String(n).trim();
  return headerLines(text).some((l) => lineSlice(l) === want);
}

/**
 * The slice number TEXT's own hand-off line names (the first `Hand-off: slice <n>` among
 * its first five non-blank lines, as isFinal reads them), or null (RISA-3186). Pure.
 */
export function handoffSlice(text: unknown) {
  if (typeof text !== "string") return null;
  for (const l of headerLines(text)) {
    const n = lineSlice(l);
    if (n !== null) return Number(n);
  }
  return null;
}

/** LINE without its heading marks, bold and trailing punctuation, lower-cased. Pure. */
const headerLine = (line: string) =>
  line
    .trim()
    .replace(/^#+\s*/, "")
    .replace(/^(\*\*|__)(.*)\1$/, "$2")
    .trim()
    .replace(/[.!:;,]+$/, "")
    .trim()
    .toLowerCase();

/** Slice N's hand-off file in the main checkout MAINDIR. Pure. */
export const handoffPath = (mainDir: string, topic: string, n: number | string) =>
  join(mainDir, ".loops", ".handoffs", topic, `${n}.json`);

/** Slice N's hand-off, parsed, or null when there is none or it can't be read (which says so on stderr). */
export function readHandoff(mainDir: string, topic: string, n: number | string): any {
  const file = handoffPath(mainDir, topic, n);
  try {
    const v = JSON.parse(readFileSync(file, "utf8"));
    return v && typeof v === "object" && !Array.isArray(v) ? v : null;
  } catch (e) {
    if ((e as any)?.code !== "ENOENT")
      console.error(`slice-handoff: can't read ${file}: ${e instanceof Error ? e.message : String(e)}`);
    return null;
  }
}

/** The topic and number of a slice's session NAME (`slice-<topic>-<n>`), its TOPIC where that is known, or null. Pure. */
export function sliceOfName(name: string, topic?: string | null) {
  const slice = readName(name);
  if (slice?.kind !== "slice") return null;
  return {
    topic: (typeof topic === "string" && topic ? topic : slice.topic) as string,
    n: slice.n as number,
  };
}
