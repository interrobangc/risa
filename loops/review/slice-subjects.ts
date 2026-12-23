// How a slice's merge and a redo's revert are worded in a commit subject, and the slice numbers
// read back from them. Pure.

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
export function rerunRevertSubject(topic: string, n: number | string): string {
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
