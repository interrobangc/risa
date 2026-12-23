// Whether a record allows an action, and spending it: a verdict counts once, within its time.
//
// A verdict is bound to what it approved: a land record to its action and tip, an ask record to
// the hash of its question and options and to the asker's class (`defaults` or `waits`). A stall
// record's `ask` lets `ask` file a question naming its slice. A hard record's filed `decide` lets
// a fleet write say `--source fable` (checkFable).
import { toolCmd } from "../config/config.ts";
import { type SkepticDir, storeOf } from "./record-store.ts";
import { DESIGN_RETIRED, ID, SkepticError, type SkepticRecord, maxAgeMin } from "./verdict-values.ts";

/**
 * A checker's refusal: its code (what was wrong, for callers and tests) and its reason (the sentence
 * the user reads).
 */
const no = (code: string, reason: string): Refusal => ({ ok: false, code, reason });

/** A checker's answer: allowed, or its refusal. */
type Check = { ok: true } | Refusal;

type Refusal = { ok: false; code: string; reason: string };

/** What an action asks of a record: `ask` files a question, `decided` a settled one, `reword` rewords one. */
export type Wanted =
  | { use: "land"; topic: string; action: string; tip: string }
  | { use: "reword"; topic: string; askerClass: "defaults" | "waits" }
  | { use: "ask"; topic: string; questionHash: string; askerClass: "defaults" | "waits"; question?: string }
  | {
      use: "decided";
      topic: string;
      questionHash: string;
      chose: string | null;
      askerClass?: "defaults" | "waits";
    };

function checkLand(record: SkepticRecord, wanted: Extract<Wanted, { use: "land" }>): Check {
  if (record.kind !== "land") return no("kind", `${record.id} is a ${record.kind} verdict, not a landing's`);
  if (record.action !== wanted.action)
    return no("action", `${record.id} judged "${record.action}", not "${wanted.action}"`);
  if (record.tip !== wanted.tip)
    return no(
      "tip",
      `${record.id} judged ${record.tip?.slice(0, 7)}, and the tip is ${wanted.tip?.slice(0, 7)}`,
    );
  if (record.verdict !== "go") return no("verdict", `the skeptic said ${record.verdict}: ${record.why}`);
  return { ok: true };
}

/** The "question" refusal: the record binds to the exact text and options it was recorded with (RISA-2228). */
const otherQuestion = (record: SkepticRecord): string =>
  `${record.id} judged another question or other options: a record is bound to the exact --question text and --offer options it was recorded with. Record the skeptic again with the very text and options the ask files (${toolCmd.prd} skeptic record --kind ${record.kind} --question "<that text>" --offer <each option>; for a card, the whole card text, not a label), then file with the new id`;

function checkAsk(record: SkepticRecord, wanted: Extract<Wanted, { use: "ask" }>): Check {
  if (record.kind === "land")
    return record.verdict === "no"
      ? { ok: true }
      : no("nothing-to-ask", `${record.id} is a land go: nothing to ask the user`);
  if (record.kind === "design") return no("retired", `${record.id} is a design record: ${DESIGN_RETIRED()}`);
  if (record.kind === "plan")
    return record.verdict === "go"
      ? no(
          "nothing-to-ask",
          `${record.id} is a plan go: nothing to ask the user (only a findings' or a redesign's "your call" is theirs)`,
        )
      : { ok: true };
  if (record.kind === "stall") {
    if (record.verdict !== "ask")
      return no(
        "nothing-to-ask",
        `${record.id} is a stall ${record.verdict}: act on it (mark the slice), nothing to ask the user`,
      );
    const names = new RegExp(`\\b(slice ${record.slice}|${wanted.topic}-${record.slice})\\b`, "i");
    if (!names.test(wanted.question ?? ""))
      return no(
        "slice",
        `${record.id} judged slice ${record.slice}: name "slice ${record.slice}" in the question`,
      );
    if (record.askerClass === "waits" && wanted.askerClass !== "waits")
      return no("class", `${record.id} judged a step on the never list: the question takes --waits`);
    return { ok: true };
  }
  if (record.verdict === "decide")
    return no(
      "decided",
      `${record.kind === "hard" ? "Fable" : "the skeptic"} decided this one: file it with ${toolCmd.prd} ask --decided --skeptic ${record.id}`,
    );
  if (record.verdict !== (record.kind === "hard" ? "user" : "ask"))
    return no("verdict", `${record.id} has no ${record.kind === "hard" ? "user" : "ask"} verdict`);
  if (record.questionHash !== wanted.questionHash) return no("question", otherQuestion(record));
  if (record.askerClass !== wanted.askerClass)
    return no("class", `${record.id} judged a --${record.askerClass} question, not --${wanted.askerClass}`);
  return { ok: true };
}

/** A verdict that wanted the question reworded allows the reworded one, in the class it judged. */
function checkReword(record: SkepticRecord, wanted: Extract<Wanted, { use: "reword" }>): Check {
  if (record.kind !== "ask" || record.verdict !== "ask" || !record.wording)
    return no("verdict", `${record.id} asked for no other wording: only an ask verdict that did is reworded`);
  if (record.askerClass !== wanted.askerClass)
    return no("class", `${record.id} judged a --${record.askerClass} question, not --${wanted.askerClass}`);
  return { ok: true };
}

function checkDecided(record: SkepticRecord, wanted: Extract<Wanted, { use: "decided" }>): Check {
  if ((record.kind !== "ask" && record.kind !== "hard") || record.verdict !== "decide")
    return no("verdict", `${record.id} isn't a decide verdict: only a skeptic's decide files a decision`);
  if (record.askerClass !== "defaults" || wanted.askerClass === "waits")
    return no("never-list", "a --waits question is the user's: a skeptic can't decide it");
  if (record.questionHash !== wanted.questionHash) return no("question", otherQuestion(record));
  if (record.option !== wanted.chose)
    return no("option", `${record.id} chose "${record.option}", not "${wanted.chose}"`);
  return { ok: true };
}

/**
 * Does this record allow this action? Pure, given `now` and `maxMin` (their
 * defaults are the clock and RISA_SKEPTIC_MAX_MIN). WANTED: `ask` files a question,
 * `decided` a settled one, `reword` records a question again in the words its skeptic asked for.
 */
export function checkRecord(
  record: SkepticRecord | null,
  wanted: Wanted,
  {
    now = Date.now(),
    maxMin = maxAgeMin(process.env.RISA_SKEPTIC_MAX_MIN),
  }: { now?: number; maxMin?: number } = {},
): Check {
  if (!record) return no("missing", "no such skeptic record");
  if (record.topic !== wanted.topic)
    return no("topic", `${record.id} is for ${record.topic}, not ${wanted.topic}`);
  const at = Date.parse(record.at);
  if (!Number.isFinite(at) || at > now) return no("time", `${record.id} has no usable time`);
  if (now - at > maxMin * 60_000)
    return no("stale", `${record.id} is over ${maxMin} minutes old: run the skeptic again`);
  if (record.usedAt) return no("used", `${record.id} was already used: each question gets its own skeptic`);
  if (wanted.use === "land") return checkLand(record, wanted);
  if (wanted.use === "ask") return checkAsk(record, wanted);
  if (wanted.use === "reword") return checkReword(record, wanted);
  if (wanted.use === "decided") return checkDecided(record, wanted);
  return no("use", `unknown use ${(wanted as { use: string }).use}`);
}

/**
 * May a fleet write say `--source fable` on this record? Pure, given `now` and
 * `maxMin`; spends nothing and checks no topic: one filed decision covers every
 * write it needs within its hour.
 */
export function checkFable(
  record: SkepticRecord | null,
  {
    now = Date.now(),
    maxMin = maxAgeMin(process.env.RISA_SKEPTIC_MAX_MIN),
  }: { now?: number; maxMin?: number } = {},
): Check {
  if (!record) return no("missing", "no such skeptic record");
  if (record.kind !== "hard")
    return no(
      "kind",
      `${record.id} is a${record.kind === "ask" ? "n" : ""} ${record.kind} record, not Fable's`,
    );
  if (record.verdict !== "decide")
    return no("verdict", `${record.id} is Fable's ${record.verdict}: the call is the user's`);
  const at = Date.parse(record.at);
  if (!Number.isFinite(at) || at > now) return no("time", `${record.id} has no usable time`);
  if (now - at > maxMin * 60_000) return no("stale", `${record.id} is over ${maxMin} minutes old`);
  if (!record.usedAt)
    return no("unfiled", `${record.id} isn't filed yet: ask --decided --skeptic ${record.id} first`);
  return { ok: true };
}

/**
 * Check a record and spend it, for the single-use actions (an ask, a decision).
 * Returns the record; throws a SkepticError with the reason otherwise.
 */
export function useRecord(
  dir: SkepticDir,
  id: string,
  wanted: Wanted,
  opts?: { now?: number; maxMin?: number },
): SkepticRecord {
  const store = storeOf(dir);
  const record = ID.test(id ?? "") ? store.get(id) : null;
  const result = checkRecord(record, wanted, opts);
  if (result.ok === false) throw new SkepticError(result.reason, result.code);
  const spent = store.use(id);
  if (!spent.used)
    throw new SkepticError(`${id} was already used: each question gets its own skeptic`, "used");
  return { ...(record as SkepticRecord), usedAt: spent.usedAt };
}
