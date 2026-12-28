// A landing past its used-up code review rounds, on an order of the user's (RISA-5627): the three who must say yes,
// each to the very tip. The order is the caller's to read (landing/on-order.ts).
import { PAST_ROUNDS, SkepticError, type SkepticRecord } from "./verdict-values.ts";

/** Who must say yes, as `--as` names them, and as the record's line does. The last two are read from the model's name. */
const READERS = {
  coordinator: "the coordinator",
  fable: "the Fable reviewer",
  opus: "an Opus skeptic",
} as const;

const NAMES = Object.keys(READERS) as (keyof typeof READERS)[];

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
  if (who !== "coordinator" && !new RegExp(`\\b${who}\\b`, "i").test(model ?? ""))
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
    throw new SkepticError(
      `${nameOf(no)} said no (${no.id}: ${no.why}), so it is the user's call`,
      "said-no",
    );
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
