// The door a start acts through (cut from tick.ts, RISA-5075): the steps' own (step-door.ts), with the topic's
// worktree made, checked and undone, its wave's go spent or put back, and its session launched. The real one is
// built here alone; a test hands the act a fake.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { topicFolder } from "../shared/topic-folder.ts";
import { loadConfig } from "../config/config.ts";
import { loadMachineConfig } from "../config/machine.ts";
import { Refusal, programOf } from "../providers/door.ts";
import { countsAs, describe } from "../roles/door.ts";
import { landerSetting, orchestratorModel } from "../build/door.ts";
import { spendGo, writeGo } from "../scheduling/door.ts";
import type { PickFacts } from "../scheduling/door.ts";
import { programFor, releaseCommand, releaseScript } from "../sessions/door.ts";
import type { LaunchFound, SessionRecord } from "../sessions/door.ts";
import { SETUP_TIMEOUT_MS } from "./cadence.ts";
import { launchBin } from "./launch-bin.ts";
import { adoptLaunched, removeStart } from "./launch-left.ts";
import type { FleetDigest } from "./project-load.ts";
import { resultOf, run } from "./run.ts";
import { sessionLine } from "./session-line.ts";
import type { Who } from "./start-count.ts";
import { readState } from "./state.ts";
import type { Target } from "./step-claims.ts";
import { stepDoor } from "./step-door.ts";
import type { DoorFacts, Outcome, StepDoor } from "./step-door.ts";
import type { Say } from "./step.ts";
import { launchLimit } from "./worktrees.ts";

/** A start: its session, and its worktree's folder NAME and path. */
export type Job = Who & { name: string; dir: string };
/** A topic's claim made this tick by the placing, which a start that never ran gives back. */
export type PlacedClaim = { fleet: FleetDigest; target: Target; machine: string };
export type Go = NonNullable<PickFacts["waveGo"]>[string];
type Row = PickFacts["rows"][number];

/** How a launch went: SAID its outcome, WHY it failed, CLI the program it ran on. */
export type Launched = Outcome & { why: string; cli: string };

export interface StartDoor extends StepDoor {
  /** What is at the start's folder (shared/topic-folder.ts). */
  folder(job: Job): ReturnType<typeof topicFolder>;
  /** Whether a refusal over the folder DIR was logged already. */
  refusedBefore(dir: string): boolean;
  /** Makes the worktree. */
  make(job: Job): Outcome;
  /** Whether its folder is there, read now. */
  hasTree(dir: string): boolean;
  /** Undoes this tick's worktree, FORCE for one half made; how it went. */
  undo(job: Job, force: boolean): string;
  /** Gives a placed start's claim back; how that went, or "". */
  unplace(topic: string): string;
  /** Spends TOPIC's wave go; false: none was there. */
  spendGo(topic: string): boolean;
  keepGo(topic: string, go: Go): void;
  /** Launches the session in the background, by its ROW and its RECORD from before this start. */
  launch(job: Job, row: Row | undefined, record: SessionRecord | null): Launched;
  /** Puts the live session a failed launch left running into its record. */
  adopt(job: Job, say: Say): LaunchFound["state"];
}

const wordsOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The project's config, or null when it doesn't load (the orchestrator's model: today's). */
function configOrNull(env: NodeJS.ProcessEnv) {
  try {
    return loadConfig({ env }).config;
  } catch (e) {
    console.error(`tick: the project config didn't load: ${wordsOf(e)}`);
    return null;
  }
}

/** The machine config, or null when there is none or it doesn't load. */
function machineOrNull(env: NodeJS.ProcessEnv) {
  try {
    return loadMachineConfig({ env });
  } catch (e) {
    console.error(`tick: the machine config didn't load: ${wordsOf(e)}`);
    return null;
  }
}

/**
 * A planner's model: its row's. An orchestrator's: lander-model.ts's answer for its row (RISA-1884); an
 * unflagged row keeps the usual one, so only the record's `landerBack` goes in.
 */
export function modelOf(
  kind: Job["kind"],
  row: Row | undefined,
  record: SessionRecord | null,
  env: NodeJS.ProcessEnv,
) {
  if (kind === "plan") return describe("plan", { when: "open", flags: row?.flags }).model.claude ?? "";
  return orchestratorModel({
    when: "open",
    row,
    config: configOrNull(env),
    machine: machineOrNull(env),
    record: record ? { landerBack: record.landerBack } : null,
  });
}

/** The real door of a start on FACTS; PLACED: the claim of the topic placed this tick, null when it is another's or none. */
export function startDoor(facts: DoorFacts, placed: PlacedClaim | null): StartDoor {
  const { p, g, env } = facts;
  // The pinned release's scripts, read now (RISA-1125): a pin this tick's pickup moved counts.
  const bin = launchBin({ main: p.main, env });
  return {
    ...stepDoor(facts),
    folder({ kind, dir }) {
      const prefix = configOrNull(env)?.branches?.prefixes?.[kind];
      return topicFolder({ main: p.main, dir, prefix: typeof prefix === "string" ? prefix : `${kind}/` });
    },
    refusedBefore: (dir) => readState(p.state).strayFolders?.includes(dir) === true,
    make({ kind, topic }) {
      const words = [releaseCommand(bin, "new.sh"), kind, topic];
      const r = run("bash", words, { cwd: p.main, timeout: SETUP_TIMEOUT_MS });
      return { ok: r.ok, said: resultOf(r) };
    },
    hasTree: (dir) => existsSync(dir),
    undo: ({ kind, topic, name }, force) =>
      removeStart(p, { kind, topic, name, force }, { bin, now: g.facts.now }),
    unplace(topic) {
      if (!placed?.fleet.dropIn) return "";
      const { project, store } = placed.target;
      try {
        // Its own claim alone: one another machine took since stays that one's.
        const { machine } = placed;
        const { holder } = placed.fleet.dropIn(store, { project, topic, machine, by: machine });
        if (holder && holder.machine !== machine)
          return `; the claim on ${project}/${topic} is ${holder.machine}'s now, left as it is`;
        return `; its claim on ${project}/${topic} dropped`;
      } catch (e) {
        return `; dropping its claim failed (${wordsOf(e)})`;
      }
    },
    spendGo: (topic) => spendGo(p.waveGo, topic),
    keepGo: (topic, go) => writeGo(p.waveGo, topic, go),
    launch({ kind, topic, dir }, row, record) {
      const model = modelOf(kind, row, record, env);
      const machine = machineOrNull(env);
      // The program follows the model a setting names for the start, else the machine's entry for the role;
      // a model no program runs refuses the start, said and counted as any failed one. Every kind launches
      // in the background.
      const asked =
        kind === "prd" ? landerSetting({ row, config: configOrNull(env), machine, record }) : undefined;
      let agent: ReturnType<typeof programFor>;
      try {
        agent = programFor({ role: countsAs(kind).machine, asked, machine });
      } catch (e) {
        if (!(e instanceof Refusal)) throw e;
        return { ok: false, said: e.message, why: e.message, cli: programOf(null) };
      }
      const wrapper = releaseScript(bin, "session.sh");
      const line = sessionLine({ kind, topic, dir, wrapper, model, agent, headless: true });
      const r = run("bash", ["-c", line], { cwd: p.main, timeout: launchLimit() });
      const why = (r.err || r.out).split("\n").pop() || `exit ${r.code ?? "timeout"}`;
      return { ok: r.ok, said: resultOf(r), why, cli: agent.cli };
    },
    adopt: ({ session, name }, say) => adoptLaunched(p, session, name, say),
  };
}

/** The start of TOPIC as KIND, in the project's LOOPS folder. */
export function jobOf(kind: Job["kind"], topic: string, loops: string): Job {
  const name = kind === "prd" ? topic : `plan-${topic}`;
  return { session: `${kind}-${topic}`, kind, topic, name, dir: join(loops, name) };
}
