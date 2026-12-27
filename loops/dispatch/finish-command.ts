// `risa finish` (RISA-811): a landed topic's finish asked for by hand, on finish.ts's decision; its program is
// loops/landing/finish.ts, whose head says what it does.
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { toolCmd } from "../config/config.ts";
import { recordRescue } from "../landing/door.ts";
import { addReported, applyFinish, readReported } from "./finish-act.ts";
import { finishDecision, formatDecision } from "./finish.ts";
import type { FinishDecision, FinishFacts } from "./finish.ts";
import { GitUnread, gatherFinish, tryGit } from "./finish-facts.ts";
import type { Handed } from "./handed.ts";

const HERE = dirname(fileURLToPath(import.meta.url));

/** What ARGV asks for; null: its usage was asked for, and printed. */
function asked(argv: string[]) {
  let dry = false;
  let json = false;
  let topic: string | null = null;
  const usage = `usage: ${toolCmd.prd} finish <topic> [--dry-run] [--json]`;
  for (const a of argv) {
    if (a === "--dry-run" || a === "-n") dry = true;
    else if (a === "--json") json = true;
    else if (a === "-h" || a === "--help") {
      console.log(usage);
      return null;
    } else if (!a.startsWith("-") && !topic) topic = a;
    else {
      console.error(usage);
      process.exit(2);
    }
  }
  if (!topic) {
    console.error(usage);
    return process.exit(2);
  }
  return { topic: topic as string, dry, json };
}

/** What is decided of TOPIC, from which facts, in which checkout; one git gives no answer on waits, with no facts. */
function decided(topic: string): { mainDir: string; facts: FinishFacts | null; d: FinishDecision | null } {
  let mainDir = process.env.RISA_MAIN ?? "";
  try {
    mainDir ||= (tryGit(HERE, ["worktree", "list", "--porcelain"]) ?? "")
      .split("\n")[0]
      .replace(/^worktree /, "");
    const facts = gatherFinish(topic, { main: mainDir, reported: readReported(mainDir) });
    return { mainDir, facts, d: finishDecision(facts) };
  } catch (e) {
    if (!(e instanceof GitUnread)) throw e;
    const why = `it can't be read: ${e.message}`;
    return { mainDir, facts: null, d: { kind: "wait", topic, why, waits: [why] } };
  }
}

/** `finish <topic>`: prints what it decided and did. SIGNALREPORT reports a third rescue by hand in 7 days. */
export function finishCommand(argv: string[], { signalReport }: Pick<Handed, "signalReport">) {
  const o = asked(argv);
  if (!o) return;
  const { topic: named, dry, json } = o;
  const { mainDir, facts, d } = decided(named);
  if (dry || !d || !["act", "report"].includes(d.kind)) {
    if (json) console.log(JSON.stringify({ decision: d }, null, 2));
    else console.log(formatDecision(d, named).join("\n"));
    return;
  }
  // A finish by hand is a rescue (landing/land-retry.ts): the third in 7 days reports itself.
  // A rescue record never breaks finish.
  if (d.kind === "act")
    try {
      recordRescue("finish", signalReport, { evidence: `finish ${named}`, cwd: mainDir });
    } catch {
      // fallback: a signal never fails its caller
    }
  const did = applyFinish(d, { main: mainDir, name: facts?.worktree?.name ?? named });
  if (d.kind === "report" && did.filed) addReported(mainDir, d.key);
  if (json) console.log(JSON.stringify({ decision: d, ...did }, null, 2));
  else console.log(did.report ?? formatDecision(d, named).join("\n"));
  if (!did.ok) process.exit(1);
}
