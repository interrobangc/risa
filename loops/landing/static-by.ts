// Whose the project's static check is at a landing (RISA-5774): GitHub's, where the run the landing waits
// for makes it on the very tip, else this machine's. Both at once was the same lint and types twice.
//
//   node static-by.ts <branch> --base <trunk ref> --tip <sha> --main <main checkout>
//
// Run in the landing's worktree at the tip, told which branch by name (LANDING_BRANCH). Prints a
// StaticBy in JSON. A project says which tier's run makes the check by its tier data's `staticTier`
// (ci/tier-data.mjs); with none, no CI workflow, a lower tier, a verdict carried from an earlier commit,
// or a GitHub that can't be read, the check is this machine's.
import { runsStatic, standingVerdict, staticTierOf } from "../../ci/ci-gate.mjs";
import { isMain } from "../shared/is-main.mjs";
import type { CiIo } from "../testing/door.ts";
import { checkIo, noCiWorkflow, proposedTier } from "./ci-check.ts";

/** Whose it is, and why; FROM: the earlier commit whose green run made it, with nothing but docs since. */
export type StaticBy = { github: boolean; why: string; from?: string };

type Asked = { tip: string; base: string; tier: string; staticTier: string };

/** Whose the static check of TIP is, by the verdict that stands for it at TIER, the tier the landing asks for. */
export function staticBy({ tip, base, tier, staticTier }: Asked, io: CiIo): StaticBy {
  const here = (why: string, from?: string): StaticBy => ({ github: false, why, ...(from ? { from } : {}) });
  if (tier === "none") return here("the diff proposes no CI tier");
  const found = standingVerdict({ sha: tip, base, tier }, io);
  if (!found) return here("git or GitHub can't be read");
  if (runsStatic(found, tip, staticTier)) return { github: true, why: `the ${tier} run on GitHub makes it` };
  const v = found.verdict;
  if (!v) return here(`the ${found.need} run on GitHub doesn't make it`);
  const why = `the GitHub verdict is carried from ${String(v.commit).slice(0, 7)}`;
  const whole = v.kind === "green" && !found.carried && runsStatic(found, v.commit, staticTier);
  return here(why, whole ? String(v.commit) : undefined);
}

if (isMain(import.meta.url)) {
  const [, ...argv] = process.argv.slice(2);
  const [base, tip, main] = ["--base", "--tip", "--main"].map((o) => argv[argv.indexOf(o) + 1]);
  if (!base || !tip || !main)
    throw new Error("usage: static-by.ts <branch> --base <ref> --tip <sha> --main <main>");
  const staticTier = staticTierOf();
  const answer: StaticBy = !staticTier
    ? { github: false, why: "the project's tier data names no staticTier" }
    : noCiWorkflow(main, tip)
      ? { github: false, why: "the project has no CI workflow" }
      : staticBy({ tip, base, tier: proposedTier(), staticTier }, checkIo());
  console.log(JSON.stringify(answer));
}
