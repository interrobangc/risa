// A check's own load gate: works out whether the check is small and what it should take, then asks
// queueing's gate. check-gate.sh has load_gate run it in queueing's own reading's place.
//
//   node loops/testing/check-gate.ts    from the checkout's top: one line, queueing's gateLine
//
// RISA_LOAD_CHECK_LIST names the check's test files (check-run.sh passes check-hook.sh's list),
// their seconds summed from the checkout's durations table (test-table.ts); a file the table lacks,
// no table (one that can't be read says so), or an empty list (a check with no test files still runs eslint and the type check,
// RISA-2762) gives no estimate. RISA_LOAD_CHECK_EXPECT is the check's expected seconds, its lease's
// own (arms-checkout.ts), and RISA_LOAD_CHECK_SHORT the short slot's bound (which
// `lease.sh run` hands a check); RISA_LOAD_SMALL_SECS replaces SMALL_CHECK_SECS.
import { readFileSync } from "node:fs";
import { gateLine, readLoadGate } from "../queueing/door.ts";
import type { Gate } from "../queueing/door.ts";
import { isMain } from "../shared/is-main.mjs";
import { positive } from "../shared/load.ts";
import { estimateSeconds, readTableFiles, smallCheck } from "./test-table.ts";

type Env = Record<string, string | undefined>;

/** The check's estimate: RISA_LOAD_CHECK_LIST's files against DIR's ci/test-times.json, or null. */
function checkEstimate(env: Env, dir: string): number | null {
  if (!env.RISA_LOAD_CHECK_LIST) return null;
  try {
    const paths = readFileSync(env.RISA_LOAD_CHECK_LIST, "utf8")
      .split("\n")
      .map((l: string) => l.trim())
      .filter(Boolean);
    return estimateSeconds(paths, readTableFiles(dir));
  } catch (e) {
    // A project may keep no table; any other failure is a fault, said, and still no estimate.
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(`check gate: no estimate of this check's seconds: ${(e as Error).message}`);
    return null;
  }
}

/** The load gate for the check ENV describes, in the checkout DIR. */
export function checkGate(env: Env = process.env, dir: string = process.cwd()): Gate {
  const estimate = checkEstimate(env, dir);
  const expected = positive(env.RISA_LOAD_CHECK_EXPECT);
  const small = smallCheck({
    estimate,
    expected,
    smallSecs: positive(env.RISA_LOAD_SMALL_SECS) ?? undefined,
    shortSecs: positive(env.RISA_LOAD_CHECK_SHORT) ?? undefined,
  });
  return readLoadGate(env, { small, expected: estimate ?? expected });
}

if (isMain(import.meta.url)) console.log(gateLine(checkGate()));
