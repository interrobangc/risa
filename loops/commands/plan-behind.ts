// Whether a planner's checkout is behind the trunk (RISA-3415). It is detached at the commit it opened on, and
// other topics land while it plans; a dead planner's is moved as it reopens (sessions/open-session.sh), a live
// one's never, as it is at work there. So the planner is told, before it writes the plan and before the plan pass.
import { spawnSync } from "node:child_process";

/** How long origin may take to answer. */
const FETCH_MS = 30_000;
/** The newest subjects shown. */
const SHOWN = 5;

/** What to say of the checkout DIR against TRUNK; [] on a branch, outside git, or with nothing to say. */
export function behindTrunk(dir: string, trunk: string): string[] {
  const run = (args: string[], timeout?: number) =>
    spawnSync("git", ["-C", dir, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    });
  const read = (...args: string[]): string | null => {
    const r = run(args);
    return r.status === 0 ? r.stdout.trim() : null;
  };
  // 1: no branch. 128: no checkout at all.
  if (run(["symbolic-ref", "-q", "HEAD"]).status !== 1) return [];
  const lines: string[] = [];
  const remote = read("remote", "get-url", "origin") !== null;
  if (remote) {
    const r = run(["fetch", "--quiet", "--no-tags", "origin", trunk], FETCH_MS);
    if (r.status !== 0) {
      const why = r.error?.message ?? r.stderr.trim().split("\n").at(-1);
      lines.push(
        `plan: origin's ${trunk} couldn't be fetched (${why}): what landed since the last fetch isn't known`,
      );
    }
  }
  const ref = remote && read("rev-parse", "--verify", `origin/${trunk}^{commit}`) ? `origin/${trunk}` : trunk;
  const count = (range: string) => {
    const n = read("rev-list", "--count", range);
    return n === null ? null : Number(n);
  };
  const [behind, own] = [count(`HEAD..${ref}`), count(`${ref}..HEAD`)];
  if (behind === null || own === null)
    return [
      ...lines,
      `plan: this checkout can't be compared with ${ref}, so whether it is behind isn't known`,
    ];
  if (!behind) return lines;
  const landed = read("log", "--first-parent", `-${SHOWN}`, "--format=  %h %s", `HEAD..${ref}`) ?? "";
  return [
    ...lines,
    `plan: this checkout is ${behind} commit${behind === 1 ? "" : "s"} behind ${ref}, so the plan is written against old code. The newest landed since:`,
    ...landed.split("\n").filter(Boolean),
    `Bring it up first: git ${own ? "merge" : "switch --detach"} ${ref}. Then read again what changed under your plan, and fix the plan.`,
  ];
}
