// The project's digest as a step of the tick (RISA-5075), after the pick, only while this machine leads the
// project: fleet's door says when one is due and writes it; here is what it is built from.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { awaitsAnswer, isUsers } from "../attention/door.ts";
import { backlogIds, loadConfig } from "../config/config.ts";
import { runningRelease } from "../fleet/door.ts";
import { accountNameOf, downTopics } from "../scheduling/door.ts";
import type { Pick as DispatchPick } from "../scheduling/door.ts";
import { readUsage } from "../usage/door.ts";
import { readBacklogOf } from "./facts.ts";
import type { DigestState } from "../fleet/door.ts";
import type { FleetDigest } from "./project-load.ts";
import { readState, updateState } from "./state.ts";
import type { Mode, Say, Step, StepFacts } from "./step.ts";

type Facts = Pick<StepFacts, "p" | "g" | "env" | "handed"> & { mode: Pick<Mode, "dryRun" | "hubDown"> };
/**
 * CHOICE: the tick's pick. ACCOUNT: the current one's key. TOOLROOT: the dispatcher's own folder, whose release
 * is the digest's `running`. CAPS: the caps the pick used (a project rank's lanes and the account budget lower
 * them), so the digest's cap is the effective one, not the dispatcher's stored one (RISA-2040).
 */
export type DigestEarlier = {
  fleet: FleetDigest;
  /** The lease's term (step-lead.ts `since`); null: no lease is in use. */
  term: string | null;
  machine: string;
  choice: DispatchPick;
  account: string | null;
  toolRoot: string;
  caps?: StepFacts["g"]["facts"]["caps"];
};

/**
 * The release a project runs: its config's risaVersion, else, for a `tool.self` repo,
 * its checkout's package version; null: neither.
 */
function releaseOf(main: string, config: Record<string, any>) {
  if (config.risaVersion) return String(config.risaVersion);
  if (!config.tool?.self) return null;
  try {
    return JSON.parse(readFileSync(join(main, "package.json"), "utf8")).version ?? null;
  } catch (e) {
    console.error(`lanes: ${join(main, "package.json")} unreadable: ${(e as Error).message}`);
    return null;
  }
}

/** The project's id prefix with no dash (`SAMPLE`), or null when its config names none. */
const idPrefixOf = (config: Record<string, any>) => {
  try {
    return backlogIds(config).prefix.replace(/-$/, "");
  } catch {
    // fallback: the config names no prefix (its own check says so), so the digest carries none
    return null;
  }
};

/** The digest as it is now: the account, the release, the usage reading, the open items and the charter. */
function digestNow({ p, g, env, handed }: Facts, earlier: DigestEarlier, project: string) {
  const { fleet, machine, choice, account, toolRoot, caps } = earlier;
  // As told, not as set: step-shared.ts publishes a change itself.
  const { on = false, main, telling } = readState(p.state).shared ?? {};
  const now = g.facts.now;
  const config = loadConfig({ env }).config;
  // The gather's one backlog read has the digest's items when it knew the step would build
  // (RISA-3734); read here only when it didn't (the lead just taken by this machine).
  const read = g.closed ? g : readBacklogOf(p.main, { digest: true, ...handed });
  const items = read.items ?? [];
  // Whose each open question is, for an answer given from elsewhere.
  const asks = g.facts.asks?.map((a) => (awaitsAnswer(a) ? { ...a, users: isUsers(a) } : a));
  return fleet.digestOf({
    project,
    machine,
    account: accountNameOf(account, env),
    release: releaseOf(p.main, config),
    // The release the dispatcher itself runs (null from a checkout): `release` is only the
    // checkout's version for a project with no pin (fleet-backlog's move reads this).
    running: runningRelease(toolRoot, env.HOME || homedir()),
    now,
    facts: { ...g.facts, asks, caps: caps ?? g.facts.caps },
    choice,
    usage: p.usage ? readUsage(p.usage, { now, env, account }) : null,
    items,
    // The closed ids too (RISA-1763): the highest id may be an archived one.
    all: [...items, ...(read.closed ?? []).map((id) => ({ id }))],
    charter: fleet.charterOf(p.main, config),
    prefix: idPrefixOf(config),
    down: [...downTopics(g.facts)],
    shared: telling?.on ?? on,
    ...(main ? { sharedWith: main } : {}),
    ...(telling && main ? { sharing: { ...telling, main } } : {}),
  });
}

/** The digest written where one is due by STATE, the last write's. Returns whether it was written. */
function write(facts: Facts, earlier: DigestEarlier, state: DigestState | undefined, say: Say): boolean {
  const { p, g, env, mode } = facts;
  const { fleet } = earlier;
  const target = fleet.targetOf(loadConfig({ env }).config, env);
  if (!target) return false;
  const r = fleet.digestStep({
    store: target.store,
    project: target.project,
    state,
    build: () => digestNow(facts, earlier, target.project),
    now: g.facts.now,
    dryRun: mode.dryRun,
    // Before the digests cutover, the row goes on the hub too, for the console (RISA-2933).
    env,
    mirror: true,
  });
  const wrote = !mode.dryRun && r.state !== state;
  if (wrote) updateState(p.state, (s) => void (s.fleet = r.state));
  r.lines.forEach(say);
  return wrote;
}

export const digestStep: Step<DigestEarlier, void, Facts> = {
  name: "fleet",
  runs: ({ hubDown }) => !hubDown,
  fails: "said",
  step(facts, earlier, say) {
    // The last write as the state has it now: a change of the shared chat may have written one this tick.
    const { fleet, shared } = readState(facts.p.state);
    // What the last lead published of the shared chat wasn't read (step-shared.ts said why): writing over it would
    // lose a change that is still to tell.
    if (!facts.mode.dryRun && earlier.term && shared?.term !== earlier.term) return;
    write(facts, earlier, fleet, say);
  },
};

/** The digest written now, whenever the last one was: with no last write one is always due. Returns whether it was. */
export const writeDigestNow = (facts: Facts, earlier: DigestEarlier, say: Say): boolean =>
  write(facts, earlier, {}, say);
