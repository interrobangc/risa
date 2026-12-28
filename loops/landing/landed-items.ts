// The topics that landed whole, and what is left of a topic's items (cut from landed.ts, RISA-5042).
//
//   - landedTopics(repo, topics, trunk): for the dispatcher's guard, the topics
//     whose last landing is in the trunk, with nothing but docs past it and no
//     slice left in the branch's plan (with inbox.planning, the plan's home's): { [topic]: { sha } }. A plan with no
//     slice table left (RISA-1197: a close-out that rewrote _Status_ and dropped
//     it, or removed the plan) counts as finished once a landing brought code:
//     a landing of the plan alone doesn't. A branch with no commits of its own (the
//     dispatcher restarted the topic once its landed branch was gone, RISA-4519) is
//     read from the trunk (restartedLanding): landed only when the trunk holds its
//     slices, every planned one is finished, no item is left, not even a triaged or
//     in-progress one, and its row isn't standing (OPTS: the rows and items the
//     caller has read, else read as children, for such a branch alone).
//   - itemsLeft(items): the ids of a topic's items that aren't finished (landed,
//     staging, live or dropped), from `backlog list --all --prd <t> --json`.
//   - itemsOf(repo, topic): that list ({ id, status }), run as a child in REPO;
//     null when it can't be read. itemsLeftOf(repo, topic): itemsLeft of it.
//   - inProgressOf(items): the ids of the in-progress ones.
//   - blockedOf(items): the ids of the blocked ones (status blocked: waiting on
//     another item, RISA-1268).
//   - triagedOf(items): the ids of the triaged ones (follow-ups filed during the
//     run, awaiting rehome by the backlog session, RISA-2504).
//   - workItemsLeft(left, inProgress, slicesLeft, blocked, triaged): the item ids
//     truly left (RISA-1308), what finish's decision and the dispatcher's guard
//     both read: LEFT (itemsLeft), less INPROGRESS once no slice is left
//     (slicesLeft is []): rm's close-out sweep lands those (RISA-1293); less
//     BLOCKED then too, and less TRIAGED when given (rm's work-left, finish and the guard pass
//     it): a topic left with only blocked or triaged items frees its lane, never
//     marked done (itemsLeft still lists them). Inbox and open items stay left.
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { join } from "node:path";
import { TS_HOOK_ARGS } from "../shared/ts-hook-args.ts";
import { branchKinds, loadConfig } from "../config/config.ts";
import { planText } from "../planning/door.ts";
import { type Config, factsFor, planLeft, restartedLanding, tailOf } from "./landed-slices.ts";
import { type Bounds, eachTopic, gitSaid, msLeftHere, trunkNames, unreadHere } from "./trunk-facts.ts";

const require = createRequire(import.meta.url);
const BACKLOG = join(import.meta.dirname, "../commands/backlog-front.ts");

/** A topic's backlog item, as `backlog list --json` gives it. */
export type Item = { id: string; status: string };

/** A PRD registry row, as `backlog prd list --json` gives it. */
export type RegistryRow = { topic: string; flags: string[] };

/** TOPIC's plan at BRANCH by CONFIG; "" when missing, or when it can't be read (said). */
export function planOn(config: Config, repo: string, branch: string, topic: string): string {
  try {
    const fetchMs = msLeftHere();
    const gitMs = fetchMs;
    const by = fetchMs === undefined ? undefined : Date.now() + fetchMs;
    // Only where a gitWithin hears it: UNREAD bounds the read, and one killed unheard would pass for no plan left.
    const unread =
      fetchMs === undefined
        ? undefined
        : (e: unknown) => unreadHere(`${topic}'s plan can't be read: ${gitSaid(e)}`);
    return planText(config, repo, topic, "plan", { ref: branch, fetchMs, gitMs, by, unread }) ?? "";
  } catch (e) {
    unreadHere(`${topic}'s plan can't be read: ${gitSaid(e)}`);
    console.error(`landed: couldn't read the plan of ${topic}: ${(e as Error).message}`);
    return "";
  }
}

/**
 * The topics the dispatcher must never start or reopen: a prd/ branch whose last
 * landing is in the trunk, nothing but docs past it, and no slice left in its
 * plan (the branch's copy; with inbox.planning, the plan's home's). With no slice table to read (a close-out dropped it,
 * RISA-1197), a landing that brought code stands for the plan: a topic whose
 * landings brought only Markdown (its plan) isn't one. A topic with no branch,
 * no landing or a code tail isn't one. A branch with no commits of its own is read
 * from the trunk (restartedLanding), never a standing topic's nor one with an item
 * left, an unreadable row or item list counting as either; ROWS and ITEMS stand in
 * for those reads. Never throws: an unreadable repo gives {}, and with BOUNDS (eachTopic) a topic git gives no
 * answer on is told as unread and left out.
 */
export function landedTopics(
  repo: string,
  topics: string[],
  trunk?: string,
  opts: {
    rows?: { topic: string; flags?: string[] }[] | null;
    items?: (topic: string) => Item[] | null;
    bounds?: Bounds;
  } = {},
): Record<string, { sha: string }> {
  let rows = opts.rows;
  const mayFinish = (topic: string) => {
    rows ??= rowsOf(repo);
    return !!rows && !rows.find((r) => r.topic === topic)?.flags?.includes("standing");
  };
  const noItemLeft = (topic: string) => {
    const items = opts.items ? opts.items(topic) : itemsOf(repo, topic);
    return !!items && !itemsLeft(items).length;
  };
  try {
    const kinds = branchKinds();
    const tr = trunk ?? kinds.trunk;
    return eachTopic(
      topics,
      () => ({ config: loadConfig().config as Config, ...factsFor(repo, tr, topics) }),
      (topic, { config, heads, t }) => {
        const branch = kinds.branch("prd", topic);
        if (!t || !heads.has(branch)) return undefined;
        const tail = tailOf(repo, branch, tr, topic, t);
        if (!tail.landing && tail.kind === "merged") {
          if (!trunkNames(t, topic) || !mayFinish(topic)) return undefined;
          const sha = restartedLanding(repo, tr, topic, planOn(config, repo, branch, topic), t);
          return sha && noItemLeft(topic) ? { sha } : undefined;
        }
        if (!tail.landing || tail.kind === "unlanded" || tail.kind === "code") return undefined;
        const left = planLeft(repo, branch, tr, planOn(config, repo, branch, topic), t);
        return left && !left.length ? { sha: tail.landing } : undefined;
      },
      opts.bounds,
    );
  } catch (e) {
    // fallback: the repo can't be read: no guard, as before
    unreadHere(`the landed topics: ${(e as Error).message}`);
    return {};
  }
}

/** The ids of the items not finished. */
export function itemsLeft(items: Item[]): string[] {
  // Loaded here: project-check.ts reads this module in a copy of loops/ with no backlog/ beside it.
  const { isFinished }: typeof import("../../backlog/door.ts") = require("../../backlog/door.ts");
  return items.filter((i) => !isFinished(i)).map((i) => i.id);
}

/** The ids of the in-progress items. */
export function inProgressOf(items: Item[]): string[] {
  return items.filter((i) => i.status === "in-progress").map((i) => i.id);
}

/** The ids of the blocked items (RISA-1268). */
export function blockedOf(items: Item[]): string[] {
  return items.filter((i) => i.status === "blocked").map((i) => i.id);
}

/** The ids of the triaged items (RISA-2504). */
export function triagedOf(items: Item[]): string[] {
  return items.filter((i) => i.status === "triaged").map((i) => i.id);
}

/**
 * The blocked and triaged ids, as rm's close line names them (RISA-3930): `<ids> blocked; <ids>
 * triaged`, either part left out when empty.
 */
export function parkedPhrase(items: Item[]): string {
  const parts: [string[], string][] = [
    [blockedOf(items), "blocked"],
    [triagedOf(items), "triaged"],
  ];
  return parts
    .filter(([ids]) => ids.length)
    .map(([ids, word]) => `${ids.join(", ")} ${word}`)
    .join("; ");
}

/**
 * The item ids truly left of a topic's work (RISA-1308): LEFT (itemsLeft), less INPROGRESS when the
 * plan has no slice left (SLICES_LEFT is []), since rm's close-out sweep lands those (RISA-1293),
 * and less BLOCKED then too: a topic left with only blocked items is closed, not done (RISA-1268);
 * less TRIAGED as well when given (RISA-2504; rm, finish and the guard alike, RISA-4392): follow-ups awaiting rehome.
 * A slice left, or no table to read (null), keeps them left.
 */
export function workItemsLeft(
  left: string[],
  inProgress: string[] | undefined,
  slicesLeft: string[] | null | undefined,
  blocked: string[] = [],
  triaged: string[] = [],
): string[] {
  const out = new Set(slicesLeft?.length === 0 ? [...(inProgress ?? []), ...blocked, ...triaged] : []);
  return left.filter((id) => !out.has(id));
}

/**
 * The topic's items (`backlog list --all --prd <topic> --json`, run in REPO as a child), or null
 * when the list can't be read, or takes longer than LIMITMS.
 */
export function itemsOf(
  repo: string,
  topic: string,
  env: NodeJS.ProcessEnv = process.env,
  limitMs?: number,
): Item[] | null {
  try {
    const out: string = execFileSync(
      process.execPath,
      [...TS_HOOK_ARGS, BACKLOG, "list", "--all", "--prd", topic, "--json"],
      {
        cwd: repo,
        env,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        maxBuffer: 64 * 1024 * 1024,
        ...(limitMs === undefined ? {} : { timeout: limitMs, killSignal: "SIGKILL" as const }),
      },
    );
    return JSON.parse(out);
  } catch (e) {
    console.error(`landed: couldn't list the items of ${topic}: ${(e as Error).message}`);
    return null;
  }
}

/** The registry's rows (`backlog prd list --json`, run in REPO as a child), or null when unreadable. */
function rowsOf(repo: string): RegistryRow[] | null {
  try {
    const out = execFileSync(process.execPath, [...TS_HOOK_ARGS, BACKLOG, "prd", "list", "--json"], {
      cwd: repo,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 64 * 1024 * 1024,
    });
    return JSON.parse(out);
  } catch (e) {
    console.error(`landed: couldn't list the PRD rows: ${(e as Error).message}`);
    return null;
  }
}

/**
 * The topic's items not finished (itemsOf), or null when the list can't be read.
 */
export function itemsLeftOf(
  repo: string,
  topic: string,
  env: NodeJS.ProcessEnv = process.env,
): string[] | null {
  const items = itemsOf(repo, topic, env);
  return items && itemsLeft(items);
}
