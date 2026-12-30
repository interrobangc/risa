// The user's word a session gives with an answer of theirs (RISA-5747): `--said "<their words>"` or
// `--order <p-id>`, read and checked alike for `risa answer` and `risa fleet answer`. Whose a question is, and
// that one of the user's needs a word, is attention's rule.
import type { Word } from "../attention/door.ts";
import { isLedgerId } from "../shared/ledger-id.ts";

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
      if (!isLedgerId(value))
        throw new WordRefusal(`--order takes an entry of the ledger (p<n>), not "${value}"`);
      given.push({ order: value });
    }
  }
  if (given.length > 1) throw new WordRefusal("one --said or one --order, not both");
  return { word: given[0] ?? null, rest };
}

/**
 * Whether the release of the project DIGEST is of is known to keep a word: its digest says whose its questions are. An
 * older one takes an answer on an order for the user's own.
 */
export const keepsWord = (digest: Record<string, any> | null | undefined): boolean =>
  Boolean(digest?.asks?.some((a: any) => typeof a.users === "boolean"));

/** What stands for the reason where a digest of NAME's project doesn't show that (keepsWord). */
export const olderThanWord = (name: string): string =>
  `${name}: its project's digest doesn't say whose its questions are, as its release is older or it listed none`;

/** What is said of an order there. */
export const noOrderThere = (name: string): string =>
  `${olderThanWord(name)}: an order isn't enough there; give the user's words, --said "<what they said>"`;

/**
 * Refuses WORD when it is an order that doesn't hold now for PROJECT, this one by default, by the ledger the checkout
 * AT reads (the one this runs in by default).
 */
export async function checkOrder(
  word: Word | null,
  { project, at }: { project?: string | null; at?: string } = {},
): Promise<void> {
  if (!word || !("order" in word)) return;
  // Loaded on this path alone: it brings the review's and the backlog's rules.
  const { orderRefused, standingRefusal } = await import("./review-facts.ts");
  const why = await orderRefused(word.order, { rule: standingRefusal, project, at });
  if (why) throw new WordRefusal(`${why}; nothing was answered`);
}
