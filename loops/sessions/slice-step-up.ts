// node slice-step-up.ts "<why>": `risa step-up`, in the slice's worktree (build/step-up.ts). A refusal: its
// line, exit 1.
import { gitLine, stepUp } from "../build/step-up.ts";
import { isMain } from "../shared/is-main.mjs";

if (isMain(import.meta.url)) {
  try {
    const worktree = gitLine(process.cwd(), "rev-parse", "--show-toplevel");
    console.log(stepUp({ worktree, why: process.argv.slice(2).join(" ") }));
  } catch (e) {
    console.error(`step-up: ${e instanceof Error ? e.message : String(e)}`);
    process.exitCode = 1;
  }
}
