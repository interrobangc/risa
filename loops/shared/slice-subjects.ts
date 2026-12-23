// How a slice is named in a commit subject, and read back from one (RISA-3424): its mark at the end,
// `(slice 3)` or `(slice 3, RISA-9)`, and a redo's revert. Two readings of a mark, each with its takers:
// wholeMarks takes one with nothing but words after a comma, up to its bracket, and gives its text;
// mergedSlices and sliceIn take any that opens so (`(slice 3: the rest)`, `(slice 3`). It imports nothing,
// so a project's CI (ci/blame.mjs) loads it alone. Pure.

/** The mark that ends the subject of slice N's commits, naming its backlog IDS. */
export const sliceMark = (n: number | string, ids: readonly string[] = []): string =>
  `(slice ${[n, ...ids].join(", ")})`;

/** The slice number of the first mark in SUBJECT that opens as one, of any topic, or null. */
export function sliceIn(subject: string): number | null {
  const n = /\(slice (\d+)/.exec(subject)?.[1];
  return n === undefined ? null : Number(n);
}

/** The whole marks in SUBJECT when it is scoped to TOPIC (`feat(<topic>)!: …`): each one's slice and text. */
export function wholeMarks(subject: string, topic: string): { n: number; text: string }[] {
  if (/^\w+\(([^)]+)\)!?:\s/.exec(subject)?.[1] !== topic) return [];
  return [...subject.matchAll(/\(slice (\d+)(?:,[^)]*)?\)/g)].map((m) => ({ n: Number(m[1]), text: m[0] }));
}

/**
 * The slice numbers a tip merged, from its merges' subjects (trunk..tip): a
 * `slice/<topic>/<n>` branch merged (never one merged into), or a subject scoped to the
 * topic naming `(slice <n>`. Pure. RISA-2808.
 */
export function mergedSlices(subjects: string[], topic: string): Set<number> {
  const esc = topic.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const branch = new RegExp(`(?<!into ['"]?)\\bslice/${esc}/(\\d+)\\b`, "g");
  const scoped = new RegExp(`^\\w+\\(${esc}\\)!?:.*\\(slice (\\d+)\\b`);
  const out = new Set<number>();
  for (const s of subjects) {
    for (const m of s.matchAll(branch)) out.add(Number(m[1]));
    const m = scoped.exec(s);
    if (m) out.add(Number(m[1]));
  }
  return out;
}

/**
 * The subject of a redo's revert commit: sessions/slice-session.ts redo wrote it before its
 * rerun kept the slice's merges (RISA-2851); revertedSlices still reads it in history (RISA-3097). Pure.
 */
function rerunRevertSubject(topic: string, n: number | string): string {
  return `revert(${topic}): slice ${n} reruns on opus`;
}

/**
 * The slice numbers a redo reverted, from subjects in rerunRevertSubject's form (RISA-3097). Pure.
 */
export function revertedSlices(subjects: string[], topic: string): Set<number> {
  const [head, tail] = rerunRevertSubject(topic, "\0").split("\0");
  const out = new Set<number>();
  for (const s of subjects) {
    if (!s.startsWith(head) || !s.endsWith(tail)) continue;
    const n = s.slice(head.length, s.length - tail.length);
    if (/^\d+$/.test(n)) out.add(Number(n));
  }
  return out;
}
