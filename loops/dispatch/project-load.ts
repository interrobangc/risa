// What a project's config turns on (cut from run.ts): fleet's door and what goes with it, for one with an
// `inbox`, read again between ticks when the config file changed.
import { statSync } from "node:fs";
import { answersStep } from "../attention/door.ts";
import { configPath, inboxStore, loadConfig } from "../config/config.ts";

/** Fleet's door, when the project has `inbox` (main loads it); null: no homes. */
export let homeModule: typeof import("../fleet/door.ts") | null = null;

/** The digest, the machine record and what goes with them, loaded with the door; null: none. */
export let fleetModule: FleetDigest | null = null;

export type FleetDigest = Pick<
  typeof import("../fleet/door.ts"),
  "digestOf" | "digestStep" | "charterOf" | "targetOf"
> & { answersStep: typeof answersStep } & Partial<
    Pick<
      typeof import("../scheduling/door.ts"),
      | "applyRanks"
      | "ranksNow"
      | "applyClaims"
      | "claimsNow"
      | "claimIn"
      | "renewIn"
      | "landIn"
      | "dropIn"
      | "homeStep"
      | "laneStep"
      | "runningHere"
      | "applyBudget"
      | "budgetsNow"
      | "overBudget"
      | "awayFacts"
      | "placeTick"
      | "queueNow"
      | "hereOf"
    >
  > &
  Partial<
    Pick<
      typeof import("../fleet/door.ts"),
      | "digestBuilds"
      | "digestsNow"
      | "machineStep"
      | "machineRecordOf"
      | "machinesNow"
      | "readyAll"
      | "readinessOf"
    >
  > &
  Partial<Pick<typeof import("../store/live-backend.ts"), "liveBackend">>;

/** The config file's stat when loadHome last read it ("" before any read, null: none there). */
let homeSeen: string | null = "";

/** The stamp loadHome last told a failed config load at (undefined: none told). */
let homeFailTold: string | null | undefined;

/** The config file's inode, size and mtime: what refreshHome compares (RISA-1083); null: no file. */
export function configStamp(env = process.env) {
  try {
    const st = statSync(configPath(env));
    return `${st.ino}:${st.size}:${st.mtimeMs}`;
  } catch (e) {
    // fallback: no config file there
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(`run.ts: couldn't stat the config file: ${e instanceof Error ? e.message : String(e)}`);
    return null;
  }
}

/**
 * Loads fleet's door for a project whose config has `inbox`; else null, loading nothing new
 * and dropping a module an earlier read loaded. A config that doesn't load keeps what
 * was there (a write in progress is no move) and is read again next time.
 */
export async function loadHome(env = process.env) {
  const seen = configStamp(env);
  let gated;
  try {
    gated = Boolean(inboxStore(loadConfig({ env }).config));
  } catch (e) {
    // fallback: keep the last gate; read again next tick, told once per stamp (RISA-3460)
    if (homeFailTold !== seen)
      console.error(
        `run.ts: the config ${configPath(env)} didn't load: ${e instanceof Error ? e.message : String(e)}`,
      );
    homeFailTold = seen;
    homeSeen = "";
    return homeModule;
  }
  homeFailTold = undefined;
  homeSeen = seen;
  homeModule = gated ? await import("../fleet/door.ts") : null;
  // A copy of loops/ without scheduling's door doesn't load: a step is never left out unsaid.
  fleetModule = homeModule ? await loadFleet(homeModule) : null;
  return homeModule;
}

/** DOOR's digest, machine record and readiness, with scheduling's steps and the backend switch. */
async function loadFleet(door: typeof import("../fleet/door.ts")) {
  const scheduling = await import("../scheduling/door.ts");
  const live = await import("../store/live-backend.ts");
  return {
    digestOf: door.digestOf,
    digestStep: door.digestStep,
    charterOf: door.charterOf,
    targetOf: door.targetOf,
    digestBuilds: door.digestBuilds,
    digestsNow: door.digestsNow,
    answersStep,
    applyRanks: scheduling.applyRanks,
    ranksNow: scheduling.ranksNow,
    applyBudget: scheduling.applyBudget,
    budgetsNow: scheduling.budgetsNow,
    overBudget: scheduling.overBudget,
    machineStep: door.machineStep,
    machineRecordOf: door.machineRecordOf,
    machinesNow: door.machinesNow,
    readyAll: door.readyAll,
    readinessOf: door.readinessOf,
    applyClaims: scheduling.applyClaims,
    claimsNow: scheduling.claimsNow,
    claimIn: scheduling.claimIn,
    renewIn: scheduling.renewIn,
    landIn: scheduling.landIn,
    dropIn: scheduling.dropIn,
    homeStep: scheduling.homeStep,
    laneStep: scheduling.laneStep,
    runningHere: scheduling.runningHere,
    liveBackend: live.liveBackend,
    awayFacts: scheduling.awayFacts,
    placeTick: scheduling.placeTick,
    queueNow: scheduling.queueNow,
    hereOf: scheduling.hereOf,
  };
}

/**
 * Between ticks (RISA-1083): the home module for the config as it is now. A config
 * file whose stat is unchanged since loadHome's read is not read again (one stat, no
 * fetch); a changed one is loaded again (LOAD: loadHome), so a project moved to an
 * inbox store (`backlog inbox to-repo`, then the pickup) is home-gated from the next
 * tick, and one whose `inbox` group went is no longer, with no restart.
 */
export async function refreshHome(env = process.env, load = loadHome) {
  if (homeSeen !== "" && configStamp(env) === homeSeen) return homeModule;
  return load(env);
}
