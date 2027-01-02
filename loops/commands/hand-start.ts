// The gate of a start by hand (RISA-6299): what the dispatcher asks before its own starts (dispatch/step-place.ts), but
// for the lane cap and the account, which a start by hand leaves out. In order: what the topic's row asks of a machine,
// scheduling's rule (mayStartHere), then the claim on the hub, before any worktree is made, so that no other machine
// starts a second copy. A start that makes no worktree gives the claim back. One killed midway leaves it: the
// dispatcher's tick drops it once it is no longer young (CLAIM_GRACE_MS), and a start here again takes it up.
//
// handStart is the gate of `risa start`, `risa plan <topic>` and, by the lines below, a rotation that makes a lost
// worktree again; needsRefusal is its check alone, for a hotfix, which has no topic to claim; keepFor hands a topic to
// another machine (`risa start <topic> --on <machine>`) by a mark on its row, which that machine's dispatcher reads.
//
//   node hand-start.ts claim <topic>       the gate, for a topic's worktree made again: prints `claimed` when it wrote
//                                          the claim, `held` when it wrote none; exit 1, the reason on stderr: refused
//   node hand-start.ts give-back <topic>   drops this machine's claim on it
import { existsSync } from "node:fs";
import { join } from "node:path";
import { loadConfigOrExit, toolCmd } from "../config/config.ts";
import { isOnFlag, needsIn, needWords, onFlag, onlyOn } from "../config/machine-needs.ts";
import { loadMachineConfig, tagsOf } from "../config/machine.ts";
import { targetOf } from "../fleet/door.ts";
import { flagsOrNull } from "../planning/door.ts";
import { claimIn, claimsNow, dropIn, mayStartHere, offeredBy } from "../scheduling/door.ts";
import { isMain } from "../shared/is-main.mjs";
import { thisMachine } from "../store/live-backend.ts";
import type { Env } from "./here.ts";
import { projectMachines } from "./project-machines.ts";

/** Where a start runs. HUB and FLAGS (a topic's row's, null: unread) are a test's. */
export type At = {
  main: string;
  loops: string;
  config: Record<string, any>;
  env: Env;
  hub?: (op: string, args?: any) => any;
  flags?: (topic: string, finished: boolean) => string[] | null;
};

/** The gate's answer. GIVEBACK drops the claim this call wrote, and returns what to say; nothing when it wrote none. */
export type HandStart = { ok: true; wrote: boolean; giveBack: () => string } | { ok: false; why: string };

const wordsOf = (e: unknown) => (e instanceof Error ? e.message : String(e)).split("\n")[0] ?? "";
const flagsAt = (topic: string, { main, config, env, flags }: At, finished: boolean) =>
  flags
    ? flags(topic, finished)
    : flagsOrNull(topic, main, { config, env: env as NodeJS.ProcessEnv, finished });

/**
 * Why this machine may not start work with the marks of TOPICS' rows, or null. A topic with no row has none; rows
 * that can't be read refuse. FREE: the mark that keeps a topic for another machine doesn't count. FINISHED: a topic
 * may be done and its row archived, whose needs still hold for what follows it (RISA-6346).
 */
export function needsRefusal(
  topics: string[],
  at: At,
  { free = false, finished = false }: { free?: boolean; finished?: boolean } = {},
): string | null {
  const { config, env, hub } = at;
  const must = new Set<string>();
  let kept: { topic: string; machine: string } | null = null;
  for (const topic of topics) {
    const flags = flagsAt(topic, at, finished);
    if (!flags) return `${topic}'s row can't be read, so what it needs of a machine isn't known`;
    for (const need of needsIn(flags)) must.add(need);
    const machine = onlyOn(flags);
    if (!free && machine && machine !== thisMachine(env as NodeJS.ProcessEnv)) kept ??= { topic, machine };
  }
  if (!must.size && !kept) return null;
  let has: string[];
  try {
    has = tagsOf(loadMachineConfig({ env }), env);
  } catch (e) {
    return `what this machine offers isn't known: its config doesn't load (${wordsOf(e)})`;
  }
  let machines: ReturnType<typeof projectMachines> | undefined;
  const known = () => (machines ??= projectMachines(targetOf(config, env), { env, ...(hub ? { hub } : {}) }));
  const may = mayStartHere({
    topic: kept?.topic ?? "",
    must: [...must],
    only: kept && { machine: kept.machine, works: () => known().works(kept.machine) },
    has,
    whoOffers: (tag) => known().offers(tag),
  });
  return may.ok === false ? may.why : null;
}

/**
 * The gate of a start of TOPIC by hand, as KIND (a planner's asks nothing of the machine: a plan is written anywhere).
 * HERE: this machine was named, so the mark that keeps the topic for another doesn't count. AGAIN: a worktree made
 * again, whose needs aren't asked where this machine holds the topic's claim, as for a crashed lane.
 */
export function handStart(
  topic: string,
  { kind, here = false, again = false }: { kind: "lane" | "plan"; here?: boolean; again?: boolean },
  at: At,
): HandStart {
  const env = at.env as NodeJS.ProcessEnv;
  const me = thisMachine(env);
  const said: string[] = [];
  const opts = {
    env,
    machine: me,
    log: (l: string) => void said.push(l),
    ...(at.hub ? { hub: at.hub } : {}),
  };
  const none = (why: string): HandStart => ({ ok: false, why });
  const unclaimed = (e?: unknown) =>
    none(
      `its claim couldn't be made (${e === undefined ? (said.at(-1) ?? "the hub gave no answer") : wordsOf(e)}), and it starts only on one`,
    );
  const needs = () => (kind === "plan" ? null : needsRefusal([topic], at, { free: here }));
  const target = targetOf(at.config, env);
  // No store: no other machine shares the project, and there is nowhere to claim.
  if (!target) {
    const why = needs();
    return why ? none(why) : { ok: true, wrote: false, giveBack: () => "" };
  }
  const { project, store } = target;
  const mine = { project, topic, machine: me, by: me };
  try {
    const own = () =>
      claimsNow({ store, live: true, ...opts }).claims.find(
        (c) => c.project === project && c.topic === topic && c.state === "running" && c.machine === me,
      );
    const before = own();
    const why = again && before ? null : needs();
    if (why) return none(why);
    // A start of this machine's that was killed left its claim, old by now: taken up as a new one, or the tick,
    // which spares a young claim alone, would drop it under this start.
    const hasTree = [topic, `plan-${topic}`].some((name) => existsSync(join(at.loops, name)));
    const stays = !!before && hasTree;
    if (before && !stays && dropIn(store, mine, opts).written === false) return unclaimed();
    const now = new Date().toISOString();
    const got = claimIn(store, { project, topic, machine: me, account: null, at: now, kind }, opts);
    if (got.written === false || !got.holder) return unclaimed();
    if (got.holder.machine !== me)
      return none(`${got.holder.machine} has claimed it since ${got.holder.at}: it runs there`);
    const wrote = !!got.written && !stays;
    return { ok: true, wrote, giveBack: () => (wrote ? dropOwn(topic, at) : "") };
  } catch (e) {
    return unclaimed(e);
  }
}

/** This machine's claim on TOPIC dropped; the line that says it failed, or "". */
function dropOwn(topic: string, { config, env, hub }: At): string {
  const target = targetOf(config, env);
  if (!target) return "";
  const { project, store } = target;
  const me = thisMachine(env as NodeJS.ProcessEnv);
  let why = "the hub gave no answer";
  try {
    const opts = { env: env as NodeJS.ProcessEnv, log: () => {}, ...(hub ? { hub } : {}) };
    if (dropIn(store, { project, topic, machine: me, by: me }, opts).written !== false) return "";
  } catch (e) {
    why = wordsOf(e);
  }
  return `its claim wasn't given back (${why}): ${toolCmd.prd} fleet claims drop ${project}/${topic} drops it`;
}

/** A topic's row as `prd show --json` gives it; null: none, or it couldn't be read. */
export type RowState = { flags: string[]; state: string } | null;

/** The states of a topic that no machine can start now, and what each says. */
const NOT_STARTED: Record<string, string> = {
  running: "it is running here already",
  done: "it is done",
  hold: "it is on hold",
  draft: "its plan is still a draft",
};

/**
 * TOPIC kept for the machine ON, which starts it in its turn: the `prd set` words that mark its ROW, or why not. That
 * machine must work on the project and offer what the row needs, and no machine may have the topic.
 */
export function keepFor(
  topic: string,
  on: string,
  { row, at }: { row: RowState; at: At },
): { ok: true; set: string[] } | { ok: false; why: string } {
  const none = (why: string) => ({ ok: false as const, why });
  const { config, hub } = at;
  const env = at.env as NodeJS.ProcessEnv;
  if (!row) return none(`its row can't be read, or it has none (${toolCmd.backlog} prd show ${topic})`);
  const not = NOT_STARTED[row.state];
  if (not) return none(not);
  if (!isOnFlag(onFlag(on))) return none(`"${on}" isn't a machine's name`);
  const target = targetOf(config, env);
  const machines = projectMachines(target, { env, ...(hub ? { hub } : {}) });
  const works = machines.works(on);
  if (works !== true)
    return none(
      works === false
        ? `${on} isn't working on this project (${toolCmd.prd} fleet machines lists each machine)`
        : `whether ${on} works on this project can't be told (${works.unread})`,
    );
  for (const need of needsIn(row.flags)) {
    const offers = machines.offers(need);
    if (!offers.machines.includes(on))
      return none(`it needs ${needWords(need)}, which ${on} doesn't offer, and ${offeredBy(offers)}`);
  }
  if (target) {
    try {
      const { claims } = claimsNow({
        store: target.store,
        live: true,
        env,
        log: () => {},
        ...(hub ? { hub } : {}),
      });
      const held = claims.find(
        (c) => c.project === target.project && c.topic === topic && c.state === "running",
      );
      if (held) return none(`${held.machine} has claimed it since ${held.at}: it runs there`);
    } catch (e) {
      return none(`whether a machine runs it can't be told (${wordsOf(e)})`);
    }
  }
  const before = row.flags.filter((f) => isOnFlag(f) && f !== onFlag(on));
  return {
    ok: true,
    set: [...(before.length ? [`flags-=${before.join(",")}`] : []), `flags+=${onFlag(on)}`],
  };
}

if (isMain(import.meta.url)) {
  const [word, topic] = process.argv.slice(2);
  if ((word !== "claim" && word !== "give-back") || !topic) {
    console.error("usage: hand-start.ts claim|give-back <topic>");
    process.exit(2);
  }
  const { config } = loadConfigOrExit("hand-start");
  const main = process.cwd();
  const at = { main, loops: join(main, ".loops"), config, env: process.env };
  if (word === "give-back") {
    const failed = dropOwn(topic, at);
    if (failed) console.error(failed);
  } else {
    const gate = handStart(topic, { kind: "lane", again: true }, at);
    if (gate.ok === false) {
      console.error(gate.why);
      process.exitCode = 1;
    } else console.log(gate.wrote ? "claimed" : "held");
  }
}
