// The project's digest as a step of the tick (RISA-5075), after the pick, only while this machine holds the
// home: fleet's door says when one is due and writes it; here is what it is built from.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { backlogIds, loadConfig } from "../config/config.ts";
import { runningRelease } from "../fleet/door.ts";
import { accountNameOf, downTopics } from "../scheduling/door.ts";
import type { Offer, Pick as DispatchPick } from "../scheduling/door.ts";
import { readUsage } from "../usage/door.ts";
import { readBacklogOf } from "./facts.ts";
import type { FleetDigest } from "./project-load.ts";
import { updateState } from "./state.ts";
import type { Mode, Step, StepFacts } from "./step.ts";

type Facts = Pick<StepFacts, "p" | "g" | "env" | "handed"> & { mode: Pick<Mode, "dryRun" | "hubDown"> };
/**
 * CHOICE: the tick's pick. ACCOUNT: the current one's key. TOOLROOT: the dispatcher's own folder, whose release
 * is the digest's `running`. CAPS: the caps the pick used (a project rank's lanes and the account budget lower
 * them), so the digest's cap is the effective one, not the dispatcher's stored one (RISA-2040).
 */
type Earlier = {
  fleet: FleetDigest;
  machine: string;
  choice: DispatchPick;
  account: string | null;
  offer: Offer | null;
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
function digestNow({ p, g, env, handed }: Facts, earlier: Earlier, project: string) {
  const { fleet, machine, choice, account, offer, toolRoot, caps } = earlier;
  const now = g.facts.now;
  const config = loadConfig({ env }).config;
  // The gather's one backlog read has the digest's items when it knew the step would build
  // (RISA-3734); read here only when it didn't (the home just taken by this machine).
  const read = g.closed ? g : readBacklogOf(p.main, { digest: true, sendNotices: handed.sendNotices });
  const items = read.items ?? [];
  return fleet.digestOf({
    project,
    machine,
    account: accountNameOf(account, env),
    release: releaseOf(p.main, config),
    // The release the dispatcher itself runs (null from a checkout): `release` is only the
    // checkout's version for a project with no pin (fleet-backlog's move reads this).
    running: runningRelease(toolRoot, env.HOME || homedir()),
    now,
    facts: { ...g.facts, caps: caps ?? g.facts.caps },
    choice,
    usage: p.usage ? readUsage(p.usage, { now, env, account }) : null,
    items,
    // The closed ids too (RISA-1763): the highest id may be an archived one.
    all: [...items, ...(read.closed ?? []).map((id) => ({ id }))],
    charter: fleet.charterOf(p.main, config),
    offer,
    prefix: idPrefixOf(config),
    down: [...downTopics(g.facts)],
  });
}

export const digestStep: Step<Earlier, void, Facts> = {
  name: "fleet",
  runs: ({ hubDown }) => !hubDown,
  fails: "said",
  step(facts, earlier, say) {
    const { p, g, env, mode } = facts;
    const { fleet } = earlier;
    const target = fleet.targetOf(loadConfig({ env }).config, env);
    if (!target) return;
    const r = fleet.digestStep({
      store: target.store,
      project: target.project,
      state: g.state.fleet,
      build: () => digestNow(facts, earlier, target.project),
      now: g.facts.now,
      dryRun: mode.dryRun,
      // Before the digests cutover, the row goes on the hub too, for the console (RISA-2933).
      env,
      mirror: true,
    });
    if (!mode.dryRun && r.state !== g.state.fleet) updateState(p.state, (s) => void (s.fleet = r.state));
    r.lines.forEach(say);
  },
};
