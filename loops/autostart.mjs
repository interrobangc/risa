#!/usr/bin/env node
// The stand-in for the autostart installer, which lives in dispatch/autostart.ts.
// An older release's install imports this path in its own process (where,
// jobMainOf, jobToolOf, runsRelease) and runs `node <release>/loops/autostart.mjs
// install --main DIR`: it re-exports everything and, started as a command, runs the
// moved module's main with the same catch, so the same arguments give the same
// output, error line and exit code. Goes with RISA-2146.
import { isMain } from "./is-main.mjs";
import { main } from "./dispatch/autostart.ts";

export * from "./dispatch/autostart.ts";

if (isMain(import.meta.url)) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(1);
  });
}
