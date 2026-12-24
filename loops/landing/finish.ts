#!/usr/bin/env node
// `prd finish <topic>` (RISA-811), a front of dispatch's at landing's path, which the front door starts:
// node landing/finish.ts <topic> [--dry-run] [--json]
//   acts on dispatch/finish.ts's decision: end-session.sh for each recorded session, then commands/rm.sh
//   <topic> from the main checkout (never --force), then one report (session
//   `finish`) naming what it ended and rm's lines, or what it kept and why.
//   --dry-run prints the decision and changes nothing; --json prints JSON. Its
//   report keys are the dispatcher's (finish-act.ts readReported): it reads them and adds
//   each report's it files, so an unchanged reason is reported once whichever of the two
//   files it. An act appends a `rescue` event (landing's recordRescue; the dispatcher's own
//   finish isn't one).
// Env: TRUNK, RISA_MAIN, RISA_SESSIONS_DIR (the heartbeat folder beside it),
// RISA_LANDING_DIR, RISA_ASKS_DIR, RISA_FINISH_IDLE_MIN (10).
import { createRequire } from "node:module";
import { finishCommand } from "../dispatch/door.ts";
import { isMain } from "../shared/is-main.mjs";

const require = createRequire(import.meta.url);
/** The commands' report, loaded only when one is made: finish says its own usage and lines without it. */
const signalReport = (...args: Parameters<typeof import("../commands/report-facts.ts").signalReport>) =>
  (require("../commands/report-facts.ts") as typeof import("../commands/report-facts.ts")).signalReport(
    ...args,
  );

if (isMain(import.meta.url)) finishCommand(process.argv.slice(2), { signalReport });
