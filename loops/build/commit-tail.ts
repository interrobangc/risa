// What the prompt says a slice's commit subjects end with (words.md): its mark, with the ids the brief found
// (brief-items.ts); of several open items, the one whose title its heading or Build shares the most words
// with, said as the brief's choice. A backlog that can't be read, or a topic with no item to take, is said,
// never guessed past (RISA-3256, RISA-2090).
import { fragmentText, wordsAt } from "../shared/prompt-text.ts";
import { sliceMark } from "../shared/slice-subjects.ts";
import type { Item } from "./brief-items.ts";

/** Words too common to tell two titles apart. */
const COMMON = new Set(
  "a an and are as at be by for from in into is it its of on or the to with without no not one each every all".split(
    " ",
  ),
);

/** A text's telling words, lowercased, a plural's s dropped ("threads" reads "thread"). */
const words = (text: string) =>
  new Set(
    (text.toLowerCase().match(/[a-z0-9]+/g) ?? [])
      .filter((w) => w.length > 1 && !COMMON.has(w))
      .map((w) => (w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w)),
  );

/** A slice section's heading and Build lines: what its item's title is matched against. */
function buildText(sectionText: string) {
  const lines = sectionText.split("\n");
  return [
    lines[0] ?? "",
    ...lines.slice(1).filter((l) => /^\s*(?:[-*]\s+)?(?:US [^*]*)?\**build\b/i.test(l)),
  ].join("\n");
}

/**
 * Of several open items, the one whose title shares the most words with the slice's
 * heading and Build; a tie goes to the first listed (RISA-2090).
 */
export function pickItem(sectionText: string, topic: Item[]) {
  const have = words(buildText(sectionText));
  let best = topic[0];
  let most = -1;
  for (const item of topic) {
    const shared = [...words(item.title)].filter((w) => have.has(w)).length;
    if (shared > most) [best, most] = [item, shared];
  }
  return best;
}

const asItem = (t: string | Item): Item => (typeof t === "string" ? { id: t, title: "" } : t);

/**
 * What the prompt's commit-subject line ends with, for slice n and its items; with
 * none and several open topic items, the brief's own choice among them by the
 * slice's heading and Build (pickItem), the others named; a backlog read that
 * failed (`failed`, its cause) or a topic with no open item is said, so the agent
 * asks rather than guesses (RISA-3256, RISA-2090).
 * @param sectionText slice n's section, which the choice reads
 */
export function commitTail(
  n: number | string,
  items: string[],
  topic: (string | Item)[] = [],
  failed = "",
  sectionText = "",
) {
  const tail = (on: string, values: Record<string, string> = {}) =>
    fragmentText("commit-tail", wordsAt(new URL("./words.md", import.meta.url)), {
      values: new Map(Object.entries({ n: String(n), ...values })),
      on: new Set([on]),
    });
  if (items.length) return tail("ids", { mark: sliceMark(n, items) });
  if (failed) return tail("unreadable", { failed });
  if (topic.length > 1) {
    const all = topic.map(asItem);
    const pick = pickItem(sectionText, all);
    const named = (i: Item) => (i.title ? `${i.id} (${i.title})` : i.id);
    const others = all.filter((i) => i !== pick).map(named);
    return tail("picked", { mark: sliceMark(n, [pick.id]), pick: named(pick), others: others.join(", ") });
  }
  return tail("ask");
}
