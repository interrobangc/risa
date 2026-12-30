// rm-steps.ts: the steps commands/rm.sh takes once a worktree is removed, in one Node
// (RISA-4430: each was its own Node start, about two seconds apiece on a loaded Mac). In
// order, each as it ran on its own, none failing rm but the first and the last:
//
// - --slot-loops LOOPS: the worktree's stack slot released (build's releaseSlot), nothing where none is
//   leased. A release that fails ends here with 12, nothing else done.
// - --stop-for SESSION / --stop-from WORKTREE: its waits stopped (job-watch.ts
//   stopWatches, from MAIN), a line each; one that fails prints
//   `rm: couldn't stop <name>'s waits (<why>)` on stderr.
// - its service copies released (jobs' releaseServices), a line each.
// - --claim TOPIC: this machine's running fleet claim on a parked topic dropped
//   (scheduling's releaseClaim).
// - --slice-end BRANCH --merged true|false: the run log's slice-end event
//   (landing's appendEvent, to --run-log FILE, else MAIN's).
// - --slice-record NAME --sessions DIR: a slice's session record, read with RISA_SESSIONS_DIR
//   set to DIR (the last step). A dead one's end is
//   recorded (RISA-3500); a live one exits 10, for rm to end
//   through end-session.sh (RISA-2110).
// - --fate 1 with rm-fate.ts' flags: what becomes of the branch (rm-fate.ts runFate), in this
//   Node for a slice, which has nothing between its steps and that; not when its session is live
//   (10: rm.sh ends it, then runs rm-fate.ts itself). A branch git won't delete ends with 11; a
//   step before it that threw, with 20: the fate is still rm.sh's to ask. Then the start of the slice's session, which
//   rm holds (--hold-in FOLDER --start-held its pid), is let go; ended any other way, rm.sh lets it go.
//
// Each module is loaded only when its step runs. Exits 0, or 10, 11, 12 or 20 as above.
//
// CLI (commands/rm.sh's; never through bin/risa):
//   node rm-steps.ts --main <main> --dir <worktree> --name <name> [step flags…]
import { isMain } from "../shared/is-main.mjs";

/** The flags as given: each `--key value`. */
export type Steps = Record<string, string>;

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** `--key value` pairs; an unknown shape throws. */
export function parseSteps(args: string[]): Steps {
  const steps: Steps = {};
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i];
    const value = args[i + 1];
    if (!key?.startsWith("--") || value === undefined) throw new Error(`rm-steps: bad argument ${key ?? ""}`);
    steps[key.slice(2)] = value;
  }
  for (const need of ["main", "dir", "name"])
    if (!steps[need]) throw new Error(`rm-steps: --${need} is needed`);
  return steps;
}

/** The slice's session record: whether it is live (rm.sh ends it); a dead one's end is recorded. */
async function sliceRecord(steps: Steps, env: NodeJS.ProcessEnv, err: (line: string) => void) {
  const record = steps["slice-record"];
  if (!record || !steps.sessions) return false;
  try {
    // As `RISA_SESSIONS_DIR=<dir> sessions.ts live` reads it: the last step, so no other sees it.
    env.RISA_SESSIONS_DIR = steps.sessions;
    const { liveState, readRecord, writeRecord } = await import("../sessions/door.ts");
    const r = readRecord(steps.sessions, record);
    const state = liveState(r).state;
    if (state === "live") return true;
    if (r && r.pid && !r.ended && state === "dead")
      writeRecord(steps.sessions, record, { ended: new Date().toISOString() }, { ifPid: r.pid });
  } catch {
    err(`rm: couldn't record ${record}'s end`);
  }
  return false;
}

/** Runs STEPS, printing through OUT and ERR: 10 when the slice's session is live, 11 and 12 as the header says, else 0. */
export async function runSteps(
  steps: Steps,
  {
    env = process.env,
    out = (line: string) => console.log(line),
    err = (line: string) => console.error(line),
  }: { env?: NodeJS.ProcessEnv; out?: (line: string) => void; err?: (line: string) => void } = {},
): Promise<number> {
  const { main, dir, name } = steps;
  if (steps["slot-loops"]) {
    try {
      (await import("../build/door.ts")).releaseSlot(steps["slot-loops"], name);
    } catch (e) {
      err(message(e));
      // The line the shell's release_slot ended rm with.
      err(`slot-front.ts release ${name}: failed (exit 1)`);
      return 12;
    }
  }
  const waits = steps["stop-for"]
    ? ["--stop-for", steps["stop-for"]]
    : steps["stop-from"]
      ? ["--stop-from", steps["stop-from"]]
      : null;
  if (waits) {
    try {
      const { stopWatches } = await import("./job-watch.ts");
      let said = "";
      stopWatches(waits, env, main, (s: string) => void (said += s));
      if (said) out(said.replace(/\n$/, ""));
    } catch (e) {
      err(`rm: couldn't stop ${name}'s waits (${message(e).split("\n").at(-1)})`);
    }
  }
  try {
    const { releaseServices } = await import("../jobs/door.ts");
    for (const line of releaseServices(dir, { main, env })) out(line);
  } catch {
    err(`rm: couldn't release ${name}'s service copies`);
  }
  if (steps.claim) {
    try {
      const { releaseClaim } = await import("../scheduling/door.ts");
      const said = releaseClaim(main, steps.claim, { env });
      for (const line of said.out) out(line);
      for (const line of said.err) err(line);
    } catch {
      err(`rm: couldn't release ${steps.claim}'s claim`);
    }
  }
  if (steps["slice-end"]) {
    const { appendEvent } = await import("../landing/door.ts");
    const { runLogIn } = await import("../shared/run-log-path.ts");
    appendEvent(steps["run-log"] || runLogIn(env, `${main}/.loops`), "slice-end", {
      name,
      branch: steps["slice-end"],
      merged: steps.merged === "true",
    });
  }
  if (await sliceRecord(steps, env, err)) return 10;
  if (!steps.fate) return 0;
  const { fateFailed, runFate } = await import("./rm-fate.ts");
  try {
    return runFate(steps) ? 11 : 0;
  } catch (e) {
    err(fateFailed(e));
    return 11;
  } finally {
    // A slice's removal ends here: the start of its session, held for rm, is let go in this Node (RISA-5882).
    const { "slice-record": record, "hold-in": folder, "start-held": rm } = steps;
    if (record && folder && rm)
      (await import("../sessions/door.ts")).releasePending(folder, record, Number(rm));
  }
}

if (isMain(import.meta.url)) {
  let code = 0;
  // Read before the flags are parsed: flags that won't parse leave the fate to rm.sh too.
  const fate = process.argv.includes("--fate");
  try {
    code = await runSteps(parseSteps(process.argv.slice(2)));
  } catch (e) {
    console.error(message(e));
    // A step that threw never failed rm; the branch's fate, not reached, is then rm.sh's to ask (20: no exit of Node's own, as 13 is).
    if (fate) code = 20;
  }
  process.exit(code);
}
