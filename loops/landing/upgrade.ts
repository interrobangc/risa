// `risa upgrade <version>` (RISA-1676): the front of fleet's upgrade (loops/fleet/upgrade.ts), which
// holds the steps and the rollback. It hands in what fleet may not know: whether the machine is busy, and
// the trunk backlog's own files.
//
//   risa upgrade <version>   prints `upgrade=v<x> landed` (exit 0), or `upgrade=failed step=<name>`
//                            and the step's output (exit 1); a refusal at `clean` or `worktree`
//                            (nothing done, nothing removed) exits 2
import { backlogFiles } from "../../backlog/door.ts";
import { checkoutRoot } from "../config/config.ts";
import { upgrade, upgradeRun } from "../fleet/door.ts";
import { isMain } from "../shared/is-main.mjs";
import { installBusy } from "./machine-busy.ts";

if (isMain(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.length !== 1 || args[0]?.startsWith("-")) {
    console.error("usage: risa upgrade <version>");
    process.exit(2);
  }
  process.exit(
    await upgrade({
      cwd: checkoutRoot(process.cwd()) ?? process.cwd(),
      version: args[0] ?? "",
      env: process.env,
      run: upgradeRun,
      busy: installBusy,
      backlogFiles,
    }),
  );
}
