// A landing past its code review rounds on an order of the user's (RISA-5627): `check-and-land --order <p-id>` is
// `--by-user` where the order, an entry of the ledger of their words, holds now, and the coordinator and
// a Fable skeptic have each recorded a yes to the tip. Asked as the landing starts, before `land`, and by
// `land` itself up to its last look before the merge (code-gate.ts): the order may be dropped, or one of them say no,
// while the checks run or the landing waits its turn.
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { codeNextRound, listRecords, pastRoundsYes, SkepticError, yesesLine } from "../review/door.ts";
import { carryReport } from "./carry.ts";

/** In `land`'s environment: the order its --by-user stands on, where that isn't the user's word on that very landing. */
export const LAND_ORDER = "RISA_LAND_ORDER";

/**
 * No file: a yes stands past a plain merge of the trunk and past a commit that only takes the trunk's CI lists, as a
 * landing's own sync makes them (RISA-6126), never past any other, its files docs or not.
 */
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

/**
 * Why the user's order ORDER doesn't hold now, or null, asked at a place of the command that reads their ledger: as one
 * for landings past the review rounds or, with STANDING, a project's name, as any order that covers that project.
 */
export function orderRefusedIn(
  order: string,
  { cwd, env, standing }: { cwd: string; env: NodeJS.ProcessEnv; standing?: string },
): string | null {
  const args = [join(import.meta.dirname, "..", "commands", "skeptic-front.ts"), "order", order];
  if (standing !== undefined) args.push("--standing", "--project", standing);
  const r = spawnSync(process.execPath, args, { cwd, env, encoding: "utf8", timeout: 120_000 });
  return r.status === 0
    ? null
    : r.stderr?.trim() || r.error?.message || `skeptic order ended with exit ${r.status}`;
}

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
    if (since.why || since.renames.length) return false;
    // With no docs, `docs` counts the commits whose every file is a CI list in a copy of the trunk's; an empty one
    // alone names no list (beside a merge that took one it passes, as it changes nothing). A carry on an unchanged
    // tree counts neither.
    return since.docs > 0 ? since.lists.length > 0 : since.merges > 0;
  };
  try {
    const yes = pastRoundsYes(listRecords(records, { topic }), stands);
    return { word: `the user's order ${order}, past its code review rounds: ${yesesLine(yes)}` };
  } catch (e) {
    if (!(e instanceof SkepticError)) throw e;
    return no(e.message);
  }
}
