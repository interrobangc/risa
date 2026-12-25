// A slice start's read-only probes in one pass (RISA-4060): commands/new.sh ran each as its own node
// process, about 0.2-0.5 s each at load. This reads them all and says what the shell reads, one tagged line
// each; the shell keeps each step's refusal, message and place in the start as they were. A read that fails
// is said as its failure, never thrown, so the shell decides at the step it was.
//
//   usual <model>                      what a slice runs on when its plan names none
//   fields-error <error: slice n: …>   a bad fields line (each; the start refuses)
//   field <Stack: …|Model: …|Repo: …>  the fields (slice-fields.ts's default output)
//   rerun [opus]                       the rerun model (redo-log.ts), or none
//   rerun-failed <why>                 the rerun log can't be read (the start stops)
//   cli <program>                      the slice's CLI
//   cli-failed <why>                   the machine config can't say (the start refuses)
//   drain <why>                        the drain holds the topic
//   enabled yes|no                     headless slices here
//   enabled-warn <why>                 the machine config can't be read for it
import { MachineConfigError, loadMachineConfig, type Machine } from "../config/machine.ts";
import { formatFields, sliceFields } from "../planning/door.ts";
import { describe } from "../roles/door.ts";
import { programFor, headlessHere } from "../sessions/door.ts";
import { redoModel } from "./redo-log.ts";

const oneLine = (s: string) => s.replace(/\s*\n\s*/g, "; ").trim();
const why = (e: unknown) => oneLine(e instanceof Error ? e.message : String(e));

/**
 * The probe's lines for slice N of TOPIC in MAIN; PLAN the plan's text (null: no fields read). DRAIN: why the
 * drain holds the topic on a program, or null.
 */
export function startProbe({
  main,
  topic,
  n,
  plan,
  drain,
}: {
  main: string;
  topic: string;
  n: string;
  plan: string | null;
  drain: (topic: string, program: string) => string | null;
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
    const cli = programFor({ role: "slice", machine }).cli;
    out.push(`cli ${cli}`);
    const held = drain(topic, cli);
    if (held !== null) out.push(`drain ${oneLine(held)}`);
    out.push(`enabled ${headlessHere(machine).includes("slice") ? "yes" : "no"}`);
  } else {
    out.push(`cli-failed ${machineErr}`);
    // A machine config that doesn't load lists nothing (slice-front.ts enabled).
    out.push(`enabled-warn slice-session: can't load the machine config: ${machineErr}`, "enabled no");
  }
  return out;
}
