// A landing past its code review rounds on an order of the user's (RISA-5627): `check-and-land --order <p-id>` is
// `--by-user` where the order, an entry of the ledger of their words, holds now, and the coordinator, the Fable
// reviewer and an Opus skeptic have each recorded a yes to the tip. Asked as the landing starts, and again as it is
// about to merge: the order may be dropped, or one of them say no, while the checks run.
import { codeNextRound, listRecords, pastRoundsYes, SkepticError, yesesLine } from "../review/door.ts";
import { carryReport } from "./carry.ts";

/** What the landing's report calls the word it lands on, where it isn't the user's on that very landing (code-gate.ts). */
export const ORDER_WORD = "RISA_LAND_ORDER";

/** No file: a yes stands past a plain merge of the trunk, never past a commit, its files docs or not. */
const NO_DOCS = "(?!)";

export type OnOrder = {
  order: string;
  topic: string;
  tip: string;
  trunk: string;
  /** a checkout that holds the tip and the trunk */
  repo: string;
  /** where the skeptic's records are */
  records: string;
};

/** The word O lands on, for its report, or why it doesn't. REFUSED: why the order doesn't hold, null where it does. */
export function onOrder(
  o: OnOrder,
  refused: (order: string) => string | null,
): { word: string } | { no: string } {
  const { order, topic, tip, trunk, repo, records } = o;
  const no = (why: string) => ({ no: `--order ${order} doesn't land ${tip.slice(0, 7)}: ${why}` });
  if (codeNextRound(records, topic, tip, repo) !== 4)
    return no("it isn't past round-3 blockers, so its code review is still to run: call without --order");
  const why = refused(order);
  if (why) return no(why);
  const stands = (from: string) => {
    if (from === tip) return true;
    const since = carryReport(repo, trunk, from, tip, NO_DOCS, { overlap: true });
    return !since.why && !since.renames.length;
  };
  try {
    const yes = pastRoundsYes(listRecords(records, { topic }), stands);
    return { word: `the user's order ${order}, past its code review rounds: ${yesesLine(yes)}` };
  } catch (e) {
    if (!(e instanceof SkepticError)) throw e;
    return no(e.message);
  }
}
