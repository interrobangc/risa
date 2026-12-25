// The queue (fleet-placement-2): one list of the starts the projects' home dispatchers
// offered (each digest's `offer`, fleet-digest.ts; homeStep in claim-steps.ts makes
// it), across projects and weighted by their shares, so a free machine takes the most
// needed start first; and whether this machine could run each one.
//
// fleetQueue (pure) builds it from the store's records: every fresh digest's offer (the
// fleet view's freshness rule: a digest at most DIGEST_STALE_MS old, fleet-text.ts's stale
// mark), less a topic with a running claim (any machine's); each entry
//
//   { project, topic, at, needs, share, running }
//
// `share`: the project's rank row `lanes` (the backlog's), else 1; `running`: the
// digest's `lanes.running` topics and the project's running claims, counted once each (a
// lane placed on another machine is a claim the home's digest doesn't list). Ordered by
// `running / share` ascending (a share of 0 sorts last), then the offer's `at`, then the
// project's name.
//
// runnableHere (pure) is this machine's verdict on one entry, `{ ok, why }`, the first
// refusal of: this machine is the project's home (its own dispatcher starts it there);
// this machine's own record lists the project unready (its reasons) or not at all; the
// plan isn't on origin's trunk in this machine's fetched copy; the project's dispatcher
// here can't act (dispatcherVerdict, over facts the caller reads: none runs, or it is
// paused, draining or limited); a `needs` tag the machine lacks; the
// load gate is busy; the machine's lane cap is full; no account signed in here has room (RISA-1782: the
// dispatcher's own pick, handed in; a view with none skips it). firstRunnable (pure) is the first
// entry it passes.
//
// queueNow reads the store's last fetched copy (no network: digestsNow, ranksNow,
// claimsNow, machinesNow). verdictsHere gathers this machine's side of each verdict (the
// machine config, the homes file's last fetched copy, the load gate, the lanes, each
// project's checkout here, its dispatcher by DISPATCHEROF) for `risa fleet queue` (fleet-verbs.ts), which formatQueue renders.
//
// awayFacts (pure) is the pick's facts on a machine away from the project's home, reduced
// to the topics this machine holds a running claim for (`lanes`): their rows, their
// worktrees (prd/, plan/ and slice/ branches) and their sessions, each kept row waiting on
// AWAY_MARK (an `after` no row is), so the pick over them reopens, asks or does nothing,
// never starts or plans (dispatch.mjs takes its reopen or ask past the home gate).
//
// placeTick (pure, its effects injected) is one placement on a machine away from the
// project's home: the first entry runnableHere passes (HERE: each entry's facts, hereOf
// gathers them); another project's: nothing (that repo's dispatcher places it); this
// project's: `claim` (refused: one line naming the holder, nothing more), then `onTrunk`
// (the main checkout clean and on the trunk branch), `fastForward` (the trunk only, to
// origin's), `ready` (readiness without a fetch) and `start`; a failure after the claim
// calls `drop` and names the step. `{ placed: topic | null, lines }`.
import { join } from "node:path";
import { span } from "../shared/span.ts";
import { ConfigError, branchKinds, configIn, loadConfig, storeNameOf } from "../config/config.ts";
import { HOMES_FILE, digestsNow, homesOf, machinesNow } from "../fleet/door.ts";
import { claimOf } from "./claim-rules.ts";
import { claimsNow } from "./claims.ts";
import type { Claims } from "./claim-rules.ts";
import type { Digest, MachineRecord } from "../fleet/door.ts";
import { DIGEST_STALE_MS } from "./caps.ts";
import type { Ranks } from "../../backlog/door.ts";
import type { PickFacts } from "./pick-facts.ts";
import { runningLanes } from "../sessions/door.ts";
import { ranksNow } from "./rank-overlay.ts";
import { readLoadGate } from "../queueing/door.ts";
import { laneCapOf, tagsOf } from "../config/machine.ts";
import type { Machine } from "../config/machine.ts";
import { publishedPlan } from "../planning/door.ts";

export type Entry = {
  project: string;
  topic: string;
  at: string;
  needs: string[];
  share: number;
  running: number;
};
export type Verdict = { ok: boolean; why: string | null };
export type Here = {
  machine: string;
  records: Record<string, MachineRecord>;
  home: string | null;
  gate: { busy?: boolean } | null;
  laneRoom: { cap: number | null; running: number } | null;
  tags: string[];
  published: boolean;
  dispatcher: Verdict;
  /** Whether an account signed in here has room for a start; unset or null: not judged. */
  account?: Verdict | null;
};

/** The `after` awayFacts adds to each kept row: no row is it, so the pick never starts or plans one. */
export const AWAY_MARK = "its home's dispatcher (started and planned at home only)";

/**
 * The pick's facts reduced to the claimed LANES' rows, worktrees and sessions, nothing
 * startable or plannable. FACTS is left as it was. Pure.
 */
export function awayFacts<F extends PickFacts>(facts: F, { lanes }: { lanes: string[] }): F {
  const claimed = new Set(lanes);
  const kinds = branchKinds();
  /** The topic a worktree's branch works on: prd/<t>, plan/<t> or a slice of <t>; else null. */
  const topicOf = (branch: string) => {
    const kind = kinds.kindOf(branch);
    if (kind === "prd" || kind === "plan") return kinds.nameOf(branch, kind);
    return kinds.sliceOf(branch)?.topic ?? null;
  };
  const sessionOf = (name: string) => [...claimed].some((t) => name === `prd-${t}` || name === `plan-${t}`);
  return {
    ...facts,
    rows: (facts.rows ?? [])
      .filter((r) => claimed.has(r.topic))
      .map((r) => ({ ...r, after: [...(r.after ?? []), AWAY_MARK] })),
    worktrees: (facts.worktrees ?? []).filter((w) => claimed.has(topicOf(w.branch) ?? "")),
    sessions: (facts.sessions ?? []).filter((s) => sessionOf(s.name)),
  };
}

/** The ordered offers. Pure. */
export function fleetQueue({
  digests,
  ranks,
  claims,
  now,
}: {
  digests: Record<string, Digest>;
  ranks?: Ranks | null;
  claims?: Claims | null;
  now: number;
}): Entry[] {
  const out: Entry[] = [];
  for (const [project, d] of Object.entries(digests)) {
    const offer = d.offer;
    if (!offer?.topic) continue;
    const at = Date.parse(d.at ?? "");
    if (!Number.isFinite(at) || now - at > DIGEST_STALE_MS) continue;
    if (claims && claimOf(claims, { project, topic: offer.topic })?.state === "running") continue;
    const row = ranks?.ranks.find((r) => r.project === project && r.topic === null);
    const running = new Set([
      ...(d.lanes?.running ?? []),
      ...(claims?.claims ?? [])
        .filter((c) => c.project === project && c.state === "running")
        .map((c) => c.topic),
    ]).size;
    out.push({
      project,
      topic: offer.topic,
      at: offer.at,
      needs: [...(offer.needs ?? [])],
      share: typeof row?.lanes === "number" ? row.lanes : 1,
      running,
    });
  }
  const ratio = (e: Entry) => (e.share > 0 ? e.running / e.share : Infinity);
  return out.sort(
    (a, b) =>
      ratio(a) - ratio(b) || String(a.at).localeCompare(String(b.at)) || a.project.localeCompare(b.project),
  );
}

/** Whether this machine could run ENTRY: the first refusal's reason, else ok. Pure. */
export function runnableHere(
  entry: Entry,
  { machine, records, home, gate, laneRoom, tags, published, dispatcher, account }: Here,
): Verdict {
  const no = (why: string) => ({ ok: false, why });
  if (home === machine) return no(`this machine is ${entry.project}'s home: its own dispatcher starts it`);
  const own = records[machine];
  if (!own) return no(`this machine has no record in the store`);
  const p = (own.projects ?? []).find((r) => r.project === entry.project);
  if (!p) return no(`this machine's record doesn't list ${entry.project}`);
  if (!p.ready)
    return no(`${entry.project} isn't ready here: ${(p.why ?? []).join("; ") || "no reason given"}`);
  if (!published) return no(`its plan isn't on origin's trunk in this machine's fetched copy`);
  if (!dispatcher.ok) return no(`${entry.project}'s dispatcher here can't act: ${dispatcher.why}`);
  const missing = entry.needs.filter((n) => !tags.includes(n));
  if (missing.length) return no(`this machine lacks ${missing.join(", ")}`);
  if (gate?.busy) return no(`the machine is busy`);
  if (laneRoom && laneRoom.cap !== null && laneRoom.running >= laneRoom.cap)
    return no(`the machine's lane cap is full (${laneRoom.running} of ${laneRoom.cap})`);
  if (account && !account.ok) return no(`no account signed in here has room: ${account.why}`);
  return { ok: true, why: null };
}

/**
 * The first entry of QUEUE runnableHere passes, with every entry's verdict before it.
 * HEREOF: an entry's facts. Pure.
 */
export function firstRunnable(
  queue: Entry[],
  hereOf: (e: Entry) => Here,
): { entry: Entry | null; verdicts: { entry: Entry; verdict: Verdict }[] } {
  const verdicts: { entry: Entry; verdict: Verdict }[] = [];
  for (const entry of queue) {
    const verdict = runnableHere(entry, hereOf(entry));
    verdicts.push({ entry, verdict });
    if (verdict.ok) return { entry, verdicts };
  }
  return { entry: null, verdicts };
}

/**
 * One step's outcome, as the effects give it: ok, or why not.
 */
type Step = { ok: boolean; why?: string | null };

/** STEP run, a throw its failure. */
const tryStep = (step: () => Step): Step => {
  try {
    return step();
  } catch (e) {
    return { ok: false, why: e instanceof Error ? e.message : String(e) };
  }
};

const BUDGET_STEP = "the account's budget";

/**
 * One away tick's placement: the first entry of QUEUE HERE passes, claimed, checked and
 * started when it is PROJECT's; a failure after the claim drops it. A refused claim with
 * no holder is one never written (the hub down). BUDGET, asked first after the claim: whether the claim
 * fits its account's budget across the fleet (RISA-1782), its `why` the line's words. Pure but for the effects.
 */
export function placeTick({
  project,
  queue,
  here,
  claim,
  budget,
  onTrunk,
  fastForward,
  ready,
  start,
  drop,
  now,
}: {
  project: string;
  queue: Entry[];
  here: (e: Entry) => Here;
  claim: (e: Entry, o: { at: string }) => { ok: boolean; holder: string | null; over?: string };
  budget?: (e: Entry) => Step;
  onTrunk: (e: Entry) => Step;
  fastForward: (e: Entry) => Step;
  ready: (e: Entry) => Step;
  start: (e: Entry) => Step;
  drop: (e: Entry) => void;
  now: number;
}): { placed: string | null; entry: Entry | null; lines: string[] } {
  const { entry } = firstRunnable(queue, here);
  if (!entry || entry.project !== project) return { placed: null, entry: null, lines: [] };
  const name = `${entry.project}/${entry.topic}`;
  let got: { ok: boolean; holder: string | null; over?: string };
  try {
    got = claim(entry, { at: new Date(now).toISOString() });
  } catch (e) {
    return {
      placed: null,
      entry,
      lines: [`fleet: claiming ${name} failed (${e instanceof Error ? e.message : String(e)}); not placed`],
    };
  }
  if (!got.ok)
    return {
      placed: null,
      entry,
      lines: [
        got.over
          ? `fleet: ${name} not placed: ${got.over} is at its budget across the fleet`
          : got.holder
            ? `fleet: ${name} is claimed by ${got.holder}; not placed`
            : `fleet: ${name}: the claim couldn't be written (hub down?); not placed`,
      ],
    };
  const steps: [string, (e: Entry) => Step][] = [
    ...(budget ? [[BUDGET_STEP, budget] as [string, (e: Entry) => Step]] : []),
    ["the trunk check", onTrunk],
    ["the fast-forward", fastForward],
    ["the readiness", ready],
    ["the start", start],
  ];
  for (const [label, step] of steps) {
    const r = tryStep(() => step(entry));
    if (r.ok) continue;
    let dropped = "its claim dropped";
    try {
      drop(entry);
    } catch (e) {
      dropped = `dropping its claim failed (${e instanceof Error ? e.message : String(e)})`;
    }
    const line =
      label === BUDGET_STEP
        ? `fleet: ${name} not started: ${r.why}; ${dropped}`
        : `fleet: placing ${name} stopped at ${label}${r.why ? ` (${r.why})` : ""}; ${dropped}`;
    return { placed: null, entry, lines: [line] };
  }
  return { placed: entry.topic, entry, lines: [`fleet: placed ${name} here (claimed from the queue)`] };
}

/** What a project's dispatcher here says of itself: its lock's pid (null: none), whether that runs, the pause and the drain's state. */
export type DispatcherFacts = {
  pid: number | null;
  alive: boolean;
  paused: boolean;
  drain: string | null;
};

/** Whether the dispatcher those facts are of can act: a live one, neither paused nor draining or limited. Pure. */
export function dispatcherVerdict({ pid, alive, paused, drain }: DispatcherFacts): Verdict {
  if (pid === null) return { ok: false, why: "no dispatcher runs (no .dispatch.lock)" };
  if (!alive) return { ok: false, why: `no dispatcher runs (pid ${pid} is gone)` };
  if (paused) return { ok: false, why: "it is paused" };
  if (drain === "draining" || drain === "limited") return { ok: false, why: `it is ${drain}` };
  return { ok: true, why: null };
}

/** Whether TOPIC has a published plan in the repo whose main checkout is MAIN, by MAIN's own config. Never throws. */
export function publishedIn(
  main: string,
  topic: string,
  env: Record<string, string | undefined> = process.env,
) {
  try {
    const { config } = loadConfig({ path: configIn(main) ?? join(main, "risa.json"), env });
    return publishedPlan(config, main, topic, { env }) !== null;
  } catch (e) {
    console.error(`fleet: ${topic}'s published plan unread: ${(e as Error).message}`);
    return false;
  }
}

type ReadStore = {
  names: (o?: { fetch?: boolean }) => string[];
  read: (file: string, o?: { fetch?: boolean }) => string | null;
};

/**
 * The queue and the machine records from the store's last fetched copy (no network).
 * Throws the records' own errors (a claims or ranks file that can't be read), and the
 * HubDown of digests on a hub that can't serve them (LOG takes its one line).
 */
export function queueNow({
  store,
  env = process.env,
  now,
  log,
}: {
  store: ReadStore;
  env?: Record<string, string | undefined>;
  now: number;
  log?: (line: string) => void;
}) {
  const digests = digestsNow({ store, env: env as NodeJS.ProcessEnv, log });
  const ranks = ranksNow({ store, env });
  const claims = claimsNow({ store });
  const records = machinesNow({ store, now });
  return { queue: fleetQueue({ digests, ranks, claims, now }), records };
}

/**
 * This machine's facts for runnableHere on each entry, as a function of the entry: the
 * machine config's lanes and tags, the load gate (GATE, else read), the homes file's last
 * fetched copy, and each project's checkout here (its dispatcher, its plan on origin's
 * trunk). DISPATCHEROF: the facts of the dispatcher of a main checkout, asked only of another
 * project's. A project with no checkout here: no plan, no dispatcher. SELF: the calling
 * dispatcher's own project, whose dispatcher is the caller (its brakes its own to check) and
 * whose plan PUBLISHED says. ACCOUNT: whether a start of a topic has an account with room here (the tick's
 * pick), asked once an entry is judged; unset: not judged.
 */
export function hereOf({
  store,
  records,
  machine,
  config,
  env,
  now,
  gate,
  self,
  dispatcherOf,
  account,
}: {
  store: ReadStore;
  records: Here["records"];
  machine: string;
  config: Machine | null;
  env: Record<string, string | undefined>;
  now: number;
  gate?: { busy?: boolean } | null;
  self?: { project: string; published: (topic: string) => boolean };
  dispatcherOf: (main: string) => DispatcherFacts;
  account?: (topic: string) => Verdict;
}): (e: Entry) => Here {
  let homes: Record<string, { machine: string }> = {};
  try {
    homes = homesOf(store.read(HOMES_FILE, { fetch: false }));
  } catch {
    // fallback: homes that don't read name none, so no project is this machine's own
    homes = {};
  }
  const mains: Record<string, string> = {};
  for (const repo of config?.repos ?? []) {
    try {
      const name = storeNameOf(
        loadConfig({ path: configIn(repo.path) ?? join(repo.path, "risa.json"), env }).config,
      );
      mains[name] ??= repo.path;
    } catch (e) {
      if (!(e instanceof ConfigError)) throw e;
    }
  }
  const load = gate === undefined ? readLoadGate(env) : gate;
  const laneRoom = { cap: laneCapOf(config), running: runningLanes(config, { now }) };
  const tags = tagsOf(config);
  return (entry) => {
    const main = mains[entry.project];
    const own = self?.project === entry.project;
    return {
      machine,
      records,
      home: homes[entry.project]?.machine ?? null,
      gate: load,
      laneRoom,
      tags,
      published: own ? self.published(entry.topic) : main ? publishedIn(main, entry.topic, env) : false,
      dispatcher: own
        ? { ok: true, why: null }
        : main
          ? dispatcherVerdict(dispatcherOf(main))
          : { ok: false, why: "no checkout of it here" },
      ...(account ? { account: account(entry.topic) } : {}),
    };
  };
}

/** This machine's verdict on each entry of QUEUE (hereOf's facts). */
export function verdictsHere(
  queue: Entry[],
  opts: Parameters<typeof hereOf>[0],
): { entry: Entry; verdict: Verdict }[] {
  const here = hereOf(opts);
  return queue.map((entry) => ({ entry, verdict: runnableHere(entry, here(entry)) }));
}

/**
 * The queue view: one line per entry in order with its verdict here; an empty queue one
 * line. Pure.
 */
export function formatQueue(rows: { entry: Entry; verdict: Verdict }[], { now }: { now: number }) {
  if (!rows.length) return "no offers in the queue";
  return rows
    .map(({ entry: e, verdict: v }, i) => {
      const t = Date.parse(e.at ?? "");
      const age = Number.isFinite(t) ? `offered ${span(now - t)} ago` : "offered at no time";
      const needs = e.needs.length ? `needs ${e.needs.join(", ")}` : "needs nothing";
      const here = v.ok ? "can run here" : `not here: ${v.why}`;
      return `${i + 1}. ${e.project}/${e.topic}  ${age}, ${needs}, share ${e.share}, running ${e.running}: ${here}`;
    })
    .join("\n");
}
