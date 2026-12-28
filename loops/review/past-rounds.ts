// A landing past its used-up code review rounds, on an order of the user's (RISA-5627): the three who must say yes,
// each to the very tip. The order is the caller's to read (landing/on-order.ts).
import { modelFamily } from "../providers/door.ts";
import { ANSWER_REFUSED, PAST_ROUNDS, SkepticError, type SkepticRecord } from "./verdict-values.ts";

/** Who must say yes, as `--as` names them, and as the record's line does. The last two are read from the model's name. */
const READERS = {
  coordinator: "the coordinator",
  fable: "the Fable reviewer",
  opus: "an Opus skeptic",
} as const;

const NAMES = Object.keys(READERS) as (keyof typeof READERS)[];

type Reader = (typeof NAMES)[number];

/** The model the skeptic's own run answers on, its verdict recorded by that run alone. */
export const PAST_ROUNDS_SKEPTIC = "opus" satisfies Reader;

const ofFamily = (who: Reader, model: string | null | undefined) => modelFamily(model) === who;

/** What is known of a session that records a verdict; null: it has no record. */
export type Speaker = { coordinator: boolean; researcher: boolean; model?: string } | null;

/** Whose yes or no the session S may record: the coordinator's its own, a Fable research session's the reviewer's. */
export const readerOf = (s: Speaker): Reader | null =>
  s?.coordinator ? "coordinator" : s?.researcher && ofFamily("fable", s.model) ? "fable" : null;

/** Throws unless READER, whose verdict it is said to be, is who the session S may speak for. */
export function checkSpeaker(reader: string | null, s: () => Speaker): void {
  if (reader === PAST_ROUNDS_SKEPTIC)
    throw new SkepticError(
      `${READERS.opus}'s verdict is recorded by its own run: skeptic run --kind land --past-rounds <tip>; nothing recorded`,
      "speaker",
    );
  if (reader != null && Object.hasOwn(READERS, reader) && readerOf(s()) !== reader)
    throw new SkepticError(
      `only ${READERS[reader as Reader]}'s own session records its yes or no; nothing recorded`,
      "speaker",
    );
}

/**
 * The verdict and its why in a land skeptic's ANSWER, recorded with no one between: the verdict alone, then one line
 * of why. Throws on any other form; a go with a word more is none, as it may take the go back.
 */
export function landAnswer(answer: string): { verdict: "go" | "no"; why: string } {
  const [first = "", why = "", ...more] = answer.split("\n").filter((l) => l.trim());
  const verdict = first.replace(/[\s*`]/g, "");
  if ((verdict !== "go" && verdict !== "no") || !/\p{L}/u.test(why) || (verdict === "go" && more.length))
    throw new SkepticError(
      "the answer isn't a verdict (go or no) and one line of why, so nothing is recorded: run it again",
      ANSWER_REFUSED,
    );
  return { verdict, why: why.trim() };
}

/** Throws unless a verdict on ACTION names its reader, and a reviewer's the model it ran on. */
export function checkReader({
  action,
  reader,
  model,
}: Pick<SkepticRecord, "action" | "model"> & { reader: string | null }): void {
  if (action !== PAST_ROUNDS) {
    if (reader != null) throw new SkepticError(`only a ${PAST_ROUNDS} verdict names who gave it`, "reader");
    return;
  }
  const who = NAMES.find((n) => n === reader);
  if (!who)
    throw new SkepticError(`a ${PAST_ROUNDS} verdict names who gave it: --as ${NAMES.join("|")}`, "reader");
  if (who !== "coordinator" && !ofFamily(who, model))
    throw new SkepticError(
      `${READERS[who]}'s verdict names the model that gave it, one of that family: --model <m>, not ${model ?? "none"}`,
      "model",
    );
}

/**
 * The three yeses in RECORDS, a topic's, to landing it past its rounds, in NAMES' order: each to a tip that is still
 * the one that lands (STANDS). Throws where any of them said no to one, whoever says yes since, or who hasn't said yes.
 */
export function pastRoundsYes(records: SkepticRecord[], stands: (tip: string) => boolean): SkepticRecord[] {
  const said = records.filter((r) => r.kind === "land" && r.action === PAST_ROUNDS);
  const standing = said.filter((r) => stands(r.tip as string));
  const nameOf = (r: SkepticRecord) => READERS[r.reader as keyof typeof READERS];
  const no = standing.find((r) => r.verdict !== "go");
  if (no)
    throw new SkepticError(`${nameOf(no)} said no (${no.id}: ${no.why}), so it goes to the user`, "said-no");
  const yes = NAMES.map((n) => standing.findLast((r) => r.reader === n));
  const missing = NAMES.filter((_, i) => !yes[i]).map((n) => {
    const older = said.findLast((r) => r.reader === n);
    return `${READERS[n]}${older ? ` (${older.id} judged ${older.tip?.slice(0, 7)})` : ""}`;
  });
  if (missing.length) throw new SkepticError(`no yes from ${missing.join(", nor ")}`, "missing-yes");
  return yes as SkepticRecord[];
}

/** YES in words: who, each with its record. */
export const yesesLine = (yes: SkepticRecord[]): string =>
  `yes from ${yes.map((r) => `${READERS[r.reader as keyof typeof READERS]} (${r.id})`).join(", ")}`;
