// The user's word a session gives with an answer of theirs (RISA-5747): `--said "<their words>"` or
// `--order <p-id>`, read and checked alike for `risa answer` and `risa fleet answer`. Whose a question is, and
// that one of the user's needs a word, is attention's rule.
import type { Word } from "../attention/door.ts";

/** A word refused, in words for the caller: nothing was answered. */
export class WordRefusal extends Error {}

/** ARGV's word and the rest of it. A flag's value is always the next argument, whatever it holds. */
export function wordIn(argv: string[]): { word: Word | null; rest: string[] } {
  const given: Word[] = [];
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a !== "--said" && a !== "--order") {
      rest.push(a);
      continue;
    }
    const value = (argv[++i] ?? "").trim();
    if (a === "--said") {
      if (!value) throw new WordRefusal("--said needs the user's words: it was given none");
      given.push({ said: value });
    } else {
      if (!/^p\d+$/.test(value))
        throw new WordRefusal(`--order takes an entry of the ledger (p<n>), not "${value}"`);
      given.push({ order: value });
    }
  }
  if (given.length > 1) throw new WordRefusal("one --said or one --order, not both");
  return { word: given[0] ?? null, rest };
}

/** Refuses WORD when it is an order that doesn't hold now for PROJECT, this one by default. */
export async function checkOrder(word: Word | null, project?: string | null): Promise<void> {
  if (!word || !("order" in word)) return;
  // Loaded on this path alone: it brings the review's and the backlog's rules.
  const { orderRefused, standingRefusal } = await import("./review-facts.ts");
  const why = await orderRefused(word.order, { rule: standingRefusal, project });
  if (why) throw new WordRefusal(`${why}; nothing was answered`);
}
