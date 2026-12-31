// What an item filed on the user's words says of them (RISA-6021): their words, what the agent filled in
// by itself, and what is still open for them. `add` takes the three together, so a guess is never filed
// as settled; an open one is a question of the asks, which the item is blocked on until it is answered.
import type { Opts } from "./arguments.ts";
import { UsageError } from "./run.ts";

/** What stands where there is none, so that leaving one out is never read as none. */
const NOTHING = "nothing";
const isNothing = (v: string) => v.toLowerCase() === NOTHING;

const ASK_ID = /^a\d+$/i;

/** Their words in a note: "the user", but not a thing of theirs, then something quoted; an apostrophe opens no quotation. */
const QUOTED = /\bthe user\b(?!['’]s)[^\n]{0,120}[\s(:]["“'‘]\S/i;

export type Said = {
  /** the three, as the item's note says them */
  note: string;
  /** the question that must be answered first; null: nothing is open */
  open: string | null;
};

/** `--said`, `--filled` and `--open` of OPTS; null with none of them. One without the others is refused. */
export function saidOf(opts: Opts): Said | null {
  const given = (["said", "filled", "open"] as const).map((k) => [k, opts[k]] as const);
  if (given.every(([, v]) => v === undefined)) return null;
  const missing = given.filter(([, v]) => typeof v !== "string" || !v.trim()).map(([k]) => `--${k}`);
  if (missing.length)
    throw new UsageError(
      `add: ${missing.join(" and ")} missing: an item on the user's words takes --said "<their words>", --filled "<what you filled in>" and --open <a<n>>, each of the last two "${NOTHING}" where there is none`,
    );
  const [said = "", filled = "", open = ""] = given.map(([, v]) => String(v).trim());
  if (!isNothing(open) && !ASK_ID.test(open))
    throw new UsageError(
      `add: --open takes "${NOTHING}" or the question's id (a<n>), not "${open}": file it first with risa ask, or ask in the chat and file the item once it is answered`,
    );
  const ask = isNothing(open) ? null : open.toLowerCase();
  return {
    note: [
      `The user said: "${said}"`,
      `Filled in by the agent, not their words: ${isNothing(filled) ? NOTHING : filled}`,
      `Open for the user: ${ask ?? NOTHING}`,
    ].join("\n"),
    open: ask,
  };
}

/** Whether NOTE quotes the user. */
export const quotesUser = (note: unknown): boolean => typeof note === "string" && QUOTED.test(note);
