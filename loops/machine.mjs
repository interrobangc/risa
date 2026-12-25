#!/usr/bin/env node
// The machine's check, and the config's other words (loops/config/machine.ts). An installed release
// runs `loops/machine.mjs check` in the release it installs (loops/landing/install.ts, and the
// ship's smoke), so this path, what it prints and its exits stay:
//   node loops/machine.mjs check   the git floor and the machine config, then each backup account's
//       links (missing links and skips are problems, unknown entries notes); prints each problem;
//       then the models it names (an `agents` entry's, the sessions' two): one no program runs, or
//       one that isn't its entry's `cli`'s, is a config problem;
//       exit 2 on a git or config problem, 3 on link problems only (ACCOUNT_LINKS_EXIT: the
//       machine's account folders, which a release's smoke only notes).
import { ACCOUNT_LINKS_EXIT, accountsOf, loadMachineConfig, main } from "./config/machine.ts";
import { isMain } from "./shared/is-main.mjs";

if (isMain(import.meta.url)) {
  const argv = process.argv.slice(2);
  // Exits by itself on a problem of its own.
  main(argv);
  if (argv[0] === "check") {
    const machine = loadMachineConfig();
    const { modelProblems } = await import("./sessions/door.ts");
    const models = modelProblems(machine);
    for (const n of models.notes) console.log(`note: ${n}`);
    for (const p of models.problems) console.error(`machine config: ${p}`);
    if (models.problems.length) process.exit(2);
    if (accountsOf(machine).length) {
      const { linkProblems } = await import("./providers/door.ts");
      const { problems, notes } = linkProblems(machine);
      for (const n of notes) console.log(`note: ${n}`);
      for (const p of problems) console.error(p);
      if (problems.length) process.exit(ACCOUNT_LINKS_EXIT);
    }
  }
}
