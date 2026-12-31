// A recorded full check in the place of CI while GitHub starts none of a landing's jobs for billing
// (RISA-6077): `--local-check <p-id>`, on an order of the user's that covers the project. GitHub is asked first,
// always: this is read only where it refused the tip's run. ci-check.ts asks it for `check-and-land`, and the gate
// of `land` itself (tip-gate-acts.ts) once more at the queue's head.
//
// The backstop: each stand-in is an event of the run log (`land-local`), and the next landing on the machine
// whose tests GitHub did run asks for one CI run of the trunk (land-after-acts.ts, by owedRun).
import { tierRank } from "../check-plan.ts";
import { storeNameOf } from "../config/config.ts";
import { orderRefusedIn } from "./on-order.ts";
import { gitIn } from "./phase-run.ts";
import { fullCheckPassed } from "./tip-checks.ts";

export type LocalCheck = {
  /** the order of the user's; "": none was named */
  order: string;
  tip: string;
  tier: string;
  /** the run GitHub refused */
  run: string;
  /** the trunk as the landing sees it */
  base: string;
  /** Risa's command, as the project calls it */
  risa: string;
};

/** What a stand-in is judged by, each read only when the ones before leave it open. */
export type LocalFacts = {
  /** why the order doesn't hold for this project now; null: it does */
  orderRefused(order: string): string | null;
  /** a full check is recorded as passed on the tip's very tree */
  checked(): boolean;
  holdsTrunk(): boolean;
};

/** The word a tip lands on without CI, for its report, or why it doesn't. */
export function localCheck(o: LocalCheck, f: LocalFacts): { word: string } | { no: string } {
  const at = o.tip.slice(0, 7);
  const refused = `GitHub started no job of ${at}'s ${o.tier} run for billing (run ${o.run})`;
  const no = (why: string) => ({ no: `${refused}, and ${why}` });
  if (!o.order)
    return no(
      `a recorded full \`${o.risa} check\` of the tip stands in only on an order of the user's that covers it: --local-check <p-id>`,
    );
  const why = f.orderRefused(o.order);
  if (why) return no(`--local-check ${o.order} doesn't hold: ${why}`);
  if (!f.holdsTrunk())
    return no(`${at} lacks some of ${o.base}: sync, run \`${o.risa} check\` on the result and land again`);
  if (!f.checked())
    return no(
      `no full \`${o.risa} check\` is recorded as passed on ${at}: run it on that commit and land again`,
    );
  return {
    word: `no CI: ${refused}; the full check recorded on ${at} stands in for it, on the user's order ${o.order}`,
  };
}

/** The facts of a tip checked out at DIR, its check records in the worktree HOME; asked from MAIN, as neither need be there. */
export const localFacts = (o: {
  main: string;
  home: string;
  dir: string;
  base: string;
  tip: string;
  config: Record<string, any>;
  env: NodeJS.ProcessEnv;
  warn: (text: string) => void;
}): LocalFacts => ({
  orderRefused: (order) =>
    orderRefusedIn(order, { cwd: o.main, env: o.env, standing: storeNameOf(o.config) }),
  checked: () => fullCheckPassed(o.home, o.dir, o.config, o.warn),
  holdsTrunk: () => gitIn(o.main, "ignore")("merge-base", "--is-ancestor", o.base, o.tip) !== null,
});

type LogEvent = Record<string, any>;

/**
 * The trunk's CI run owed once GitHub has run a landing's tests again (GATERUN, its run): the highest tier a check
 * stood in for since the last such run was asked for, and the branches that landed so. Null when none is owed, and
 * where the run is no newer than the last refused one: a verdict carried from before says nothing of GitHub now.
 */
export function owedRun(events: LogEvent[], gateRun: string): { tier: string; branches: string[] } | null {
  const since = events.slice(events.findLastIndex((e) => e.kind === "land-local-run") + 1);
  const stood = since.filter((e, i) => {
    if (e.kind !== "land-local") return false;
    const end = since.slice(i + 1).find((x) => x.kind === "land-end" && x.branch === e.branch);
    return end?.landed === true;
  });
  const ran = Math.max(...gateRun.split(",").map(Number));
  if (!stood.length || !stood.every((e) => ran > Number(e.run))) return null;
  const highest = stood.reduce((a, b) => (tierRank(b.tier) > tierRank(a.tier) ? b : a));
  return { tier: highest.tier, branches: [...new Set(stood.map((e) => String(e.branch)))] };
}
