// A slice start's read-only probes in one node start (RISA-4060): commands/new.sh ran each
// as its own node process (the plan's fields, the rerun model, the slice's CLI, the drain and
// whether this machine starts slices headless), about 0.2-0.5 s each at load. This reads them
// all and prints what the shell reads, one tagged line each; the shell keeps each step's
// refusal, message and place in the start as they were. A read that fails is printed as its
// failure, never thrown, so the shell decides at the step it was.
//
// CLI: node slice-start-probe.ts <main> <topic> <n> [--allow <file>] [--fields]
//   --fields: the plan's text on stdin, its fields read for slice N (slice-fields.ts).
//   Lines:  usual <model>                      what a slice runs on when its plan names none
//           fields-error <error: slice n: …>   a bad fields line (each; the start refuses)
//           field <Stack: …|Model: …|Repo: …>  the fields (slice-fields.ts's default output)
//           rerun [opus]                       the rerun model (slice-redo.ts model), or none
//           rerun-failed <why>                 the rerun log can't be read (the start stops)
//           cli <claude|codex>                 the slice's CLI (agent-cli.ts cli slice)
//           cli-failed <why>                   the machine config can't say (the start refuses)
//           drain <why>                        the drain holds the topic (drain-core.ts check's 3)
//           enabled yes|no                     headless slices here (slice-session.ts enabled)
//           enabled-warn <why>                 the machine config can't be read for it
import { readFileSync } from "node:fs";
import { isMain } from "../shared/is-main.mjs";
import { formatFields, sliceFields } from "../prompts/slice-fields.ts";
import { describe } from "../roles/door.ts";
import { redoModel } from "./slice-redo.ts";
import { agentFor, headlessHere } from "./agent-cli.ts";
import { MachineConfigError, loadMachineConfig, type Machine } from "../config/machine.ts";
import { drainCheck } from "../dispatch/drain-core.ts";

const oneLine = (s: string) => s.replace(/\s*\n\s*/g, "; ").trim();
const why = (e: unknown) => oneLine(e instanceof Error ? e.message : String(e));

/** The probe's lines for slice N of TOPIC in MAIN; PLAN the plan's text (null: no fields read). */
export function probe({
  main,
  topic,
  n,
  plan,
  allow,
}: {
  main: string;
  topic: string;
  n: string;
  plan: string | null;
  allow: string | null;
}): string[] {
  const out: string[] = [`usual ${describe("slice", { when: "open" }).model.claude ?? ""}`];
  if (plan !== null) {
    const f = sliceFields(plan, n);
    for (const e of f.errors) out.push(`fields-error error: slice ${n}: ${oneLine(e)}`);
    if (!f.errors.length) for (const l of formatFields(f).split("\n")) out.push(`field ${l}`);
  }
  try {
    out.push(`rerun ${redoModel(main, topic, n) ?? ""}`.trimEnd());
  } catch (e) {
    out.push(`rerun-failed ${why(e)}`);
  }
  let machine: Machine | null = null;
  let machineErr: string | null = null;
  try {
    machine = loadMachineConfig();
  } catch (e) {
    if (!(e instanceof MachineConfigError)) machineErr = why(e);
    else machineErr = `machine config: ${e.problems.join("; ")}`;
  }
  if (machineErr === null) {
    const cli = agentFor("slice", machine).cli;
    out.push(`cli ${cli}`);
    // A drain reading that can't be had never refuses (drain-core.ts check's exit 0).
    const held = drainCheck(topic, allow, cli);
    if (held !== null) out.push(`drain ${oneLine(held)}`);
    out.push(`enabled ${headlessHere(machine).includes("slice") ? "yes" : "no"}`);
  } else {
    out.push(`cli-failed ${machineErr}`);
    // A machine config that doesn't load lists nothing (slice-session.ts enabled).
    out.push(`enabled-warn slice-session: can't load the machine config: ${machineErr}`, "enabled no");
  }
  return out;
}

if (isMain(import.meta.url)) {
  const args = process.argv.slice(2);
  const fields = args.indexOf("--fields");
  if (fields >= 0) args.splice(fields, 1);
  const at = args.indexOf("--allow");
  const allow = at >= 0 ? (args.splice(at, 2)[1] ?? null) : null;
  const [main, topic, n] = args;
  if (!main || !topic || !n || !/^\d+$/.test(n)) {
    console.error("usage: slice-start-probe.ts <main> <topic> <n> [--allow <file>] [--fields]");
    process.exit(2);
  }
  const plan = fields >= 0 ? readFileSync(0, "utf8") : null;
  process.stdout.write(`${probe({ main, topic, n, plan, allow }).join("\n")}\n`);
}
