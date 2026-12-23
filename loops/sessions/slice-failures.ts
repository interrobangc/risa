// What a slice's failed hand-off checks mean for its next step, by path (build/check-failures.ts):
//   node slice-failures.ts after-check <worktree> [--log <file>]   check-run.sh runs it after a failed
//     `slice hand-off` check; prints the line the slice acts on, or nothing.
//   node slice-failures.ts before-check <worktree>   commands/arms-checkout.ts runs it before that check's
//     lease (RISA-3718): exits 3 with the rerun line when the rerun is due, else 0.
// Neither fails: what it can't judge is one stderr line, and the check goes on as it was.
import { dueBefore, judgedAfter } from "../build/check-failures.ts";
import { isMain } from "../shared/is-main.mjs";

if (isMain(import.meta.url)) {
  const [cmd, worktree, ...rest] = process.argv.slice(2);
  const why = (e: unknown) => (e instanceof Error ? e.message : e);
  if (!["after-check", "before-check"].includes(cmd ?? "") || !worktree) {
    console.error("usage: slice-failures.ts after-check|before-check <worktree> [--log <file>]");
    process.exitCode = 1;
  } else if (cmd === "before-check") {
    try {
      const line = dueBefore(worktree);
      if (line) {
        console.log(line);
        process.exitCode = 3;
      }
    } catch (e) {
      console.error(`slice-failures: couldn't judge a due rerun: ${why(e)}`);
    }
  } else {
    try {
      const i = rest.indexOf("--log");
      const { line, after } = judgedAfter(worktree, i >= 0 ? rest[i + 1] : undefined);
      if (line) console.log(line);
      after();
    } catch (e) {
      console.error(`slice-failures: couldn't judge the rerun: ${why(e)}`);
    }
  }
}
