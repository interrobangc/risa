#!/usr/bin/env node
// `prd finish <topic>` (RISA-811), dispatch's program at landing's path, which the front door starts:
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
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { toolCmd } from "../config/config.ts";
import { addReported, applyFinish, readReported } from "../dispatch/finish-act.ts";
import { finishDecision, formatDecision } from "../dispatch/finish.ts";
import { gatherFinish, tryGit } from "../dispatch/finish-facts.ts";
import { isMain } from "../shared/is-main.mjs";
import { recordRescue } from "./door.ts";

const HERE = dirname(fileURLToPath(import.meta.url));

async function main() {
  const argv = process.argv.slice(2);
  let dry = false;
  let json = false;
  let topic: string | null = null;
  const usage = `usage: ${toolCmd.prd} finish <topic> [--dry-run] [--json]`;
  for (const a of argv) {
    if (a === "--dry-run" || a === "-n") dry = true;
    else if (a === "--json") json = true;
    else if (a === "-h" || a === "--help") return console.log(usage);
    else if (!a.startsWith("-") && !topic) topic = a;
    else {
      console.error(usage);
      process.exit(2);
    }
  }
  if (!topic) {
    console.error(usage);
    process.exit(2);
  }
  const named = topic!; // the guard above exits without one
  const mainDir =
    process.env.RISA_MAIN ||
    (tryGit(HERE, ["worktree", "list", "--porcelain"]) ?? "").split("\n")[0].replace(/^worktree /, "");
  const facts = gatherFinish(named, { main: mainDir, reported: readReported(mainDir) });
  const d = finishDecision(facts);
  if (dry || !d || !["act", "report"].includes(d.kind)) {
    if (json) console.log(JSON.stringify({ decision: d }, null, 2));
    else console.log(formatDecision(d, named).join("\n"));
    return;
  }
  // A finish by hand is a rescue (landing/land-retry.ts): the third in 7 days reports itself.
  // The commands' report is loaded only here; a rescue record never breaks finish.
  if (d.kind === "act")
    try {
      const { signalReport } = await import("../commands/report-facts.ts");
      recordRescue("finish", signalReport, { evidence: `finish ${topic}`, cwd: mainDir });
    } catch {
      // fallback: a signal never fails its caller
    }
  const did = applyFinish(d, { main: mainDir, name: facts.worktree?.name ?? named });
  if (d.kind === "report" && did.filed) addReported(mainDir, d.key);
  if (json) console.log(JSON.stringify({ decision: d, ...did }, null, 2));
  else console.log(did.report ?? formatDecision(d, named).join("\n"));
  if (!did.ok) process.exit(1);
}

if (isMain(import.meta.url)) await main();
