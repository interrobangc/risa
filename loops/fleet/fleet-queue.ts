// The queue (fleet-placement-2): one list of the starts the projects' home dispatchers
// offered (each digest's `offer`, fleet-digest.ts; homeStep in fleet-claims.ts makes
// it), across projects and weighted by their shares, so a free machine takes the most
// needed start first; and whether this machine could run each one.
//
// fleetQueue (pure) builds it from the store's records: every fresh digest's offer (the
// fleet view's freshness rule: a digest at most DIGEST_STALE_MS old, fleet.ts's stale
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
// here can't act (dispatcherHere: no live pid in `.loops/.dispatch.lock`, or paused,
// draining or limited in `.loops/.dispatch.json`); a `needs` tag the machine lacks; the
// load gate is busy; the machine's lane cap is full. firstRunnable (pure) is the first
// entry it passes.
//
// queueNow reads the store's last fetched copy (no network: digestsNow, ranksNow,
// claimsNow, machinesNow). verdictsHere gathers this machine's side of each verdict (the
// machine config, the homes file's last fetched copy, the load gate, the lanes, each
// project's checkout here) for `risa fleet queue` (fleet.ts), which formatQueue renders.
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
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { span } from "../shared/span.ts";
import { ConfigError, branchKinds, configIn, loadConfig } from "../config/config.ts";
import { digestsNow } from "./fleet-budget.ts";
import { claimOf, claimsNow } from "./fleet-claims.ts";
import type { Claims } from "./fleet-claims.ts";
import type { Digest } from "./fleet-digest.ts";
import type { MachineRecord } from "./fleet-machine.ts";
import type { Ranks } from "../../backlog/door.ts";
import type { PickFacts } from "../dispatch/dispatch-pick.ts";
import { machinesNow, runningLanes } from "./fleet-machine.ts";
import { ranksNow } from "../scheduling/rank-overlay.ts";
import { HOMES_FILE, homesOf } from "./home.ts";
import { readLoadGate } from "../queueing/door.ts";
import { laneCapOf, tagsOf } from "../config/machine.ts";
import type { Machine } from "../config/machine.ts";
import { storeNameOf } from "./peers.ts";
import { TS_HOOK_ARGS } from "../shared/ts-hook-args.ts";

const HERE = dirname(fileURLToPath(import.meta.url));

/** A digest older than this is stale: left out of the queue, marked in the fleet view. */
export const DIGEST_STALE_MS = 45 * 60_000;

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
  { machine, records, home, gate, laneRoom, tags, published, dispatcher }: Here,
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

/**
 * One away tick's placement: the first entry of QUEUE HERE passes, claimed, checked and
 * started when it is PROJECT's; a failure after the claim drops it. A refused claim with
 * no holder is one never written (the hub down). Pure but for the effects.
 */
export function placeTick({
  project,
  queue,
  here,
  claim,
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
  claim: (e: Entry, o: { at: string }) => { ok: boolean; holder: string | null };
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
  let got: { ok: boolean; holder: string | null };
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
        got.holder
          ? `fleet: ${name} is claimed by ${got.holder}; not placed`
          : `fleet: ${name}: the claim couldn't be written (hub down?); not placed`,
      ],
    };
  const steps: [string, (e: Entry) => Step][] = [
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
    return {
      placed: null,
      entry,
      lines: [`fleet: placing ${name} stopped at ${label}${r.why ? ` (${r.why})` : ""}; ${dropped}`],
    };
  }
  return { placed: entry.topic, entry, lines: [`fleet: placed ${name} here (claimed from the queue)`] };
}

/** Whether `kill(pid, 0)` finds PID (EPERM: it does, someone else's). */
const signalable = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
};

/**
 * Whether PID is alive: signalable, not a zombie or exiting (`ps` stat `Z…` or holding
 * `E`; an empty or failed `ps` says not dying), and still signalable after the `ps` (a
 * zombie reaped in between reads as gone, RISA-3715). A copy of dispatch-tick.ts's
 * `pidAlive`, kept in step with it by sessions/tend-pid.test.mjs (RISA-2518).
 */
const pidAlive = (pid: number) => {
  if (!signalable(pid)) return false;
  const r = spawnSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8", timeout: 2000 });
  const stat = r.status === 0 && typeof r.stdout === "string" ? r.stdout.trim() : "";
  if (stat.startsWith("Z") || stat.includes("E")) return false;
  return signalable(pid);
};

/**
 * Whether the dispatcher of the repo whose main checkout is MAIN can act: a live pid in
 * its `.loops/.dispatch.lock`, and its `.loops/.dispatch.json` neither paused nor draining
 * or limited (the drain's state).
 */
export function dispatcherHere(
  main: string,
  { alive = pidAlive }: { alive?: (pid: number) => boolean } = {},
): Verdict {
  const loops = join(main, ".loops");
  let pid: number | null = null;
  try {
    const n = Number(readFileSync(join(loops, ".dispatch.lock"), "utf8").trim());
    if (Number.isInteger(n) && n > 0) pid = n;
  } catch {
    // no lock: no dispatcher
  }
  if (pid === null) return { ok: false, why: "no dispatcher runs (no .dispatch.lock)" };
  if (!alive(pid)) return { ok: false, why: `no dispatcher runs (pid ${pid} is gone)` };
  let state: Record<string, any> = {};
  try {
    state = JSON.parse(readFileSync(join(loops, ".dispatch.json"), "utf8")) ?? {};
  } catch {
    // no state file: never paused
  }
  if (state.paused) return { ok: false, why: "it is paused" };
  const drain = state.drain?.state;
  if (drain === "draining" || drain === "limited") return { ok: false, why: `it is ${drain}` };
  return { ok: true, why: null };
}

/**
 * Whether TOPIC's plan is on origin's trunk in the last fetched copy of the repo whose
 * main checkout is MAIN (as dispatch.mjs publishedPlan, with MAIN's own config). Never throws.
 */
export function publishedIn(
  main: string,
  topic: string,
  env: Record<string, string | undefined> = process.env,
) {
  try {
    const config = loadConfig({ path: configIn(main) ?? join(main, "risa.json"), env }).config;
    const trunk = `origin/${branchKinds(config).trunk}`;
    const opts = {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 10_000,
    } as const;
    if (config.inbox?.planning === true)
      execFileSync(
        process.execPath,
        [
          ...TS_HOOK_ARGS,
          join(HERE, "../commands/backlog-front.ts"),
          "plans",
          "show",
          topic,
          "plan",
          "--ref",
          trunk,
        ],
        { ...opts, cwd: main, env },
      );
    else execFileSync("git", ["-C", main, "show", `${trunk}:${config.paths.plans}/${topic}-plan.md`], opts);
    return true;
  } catch {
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
 * trunk). A project with no checkout here: no plan, no dispatcher. SELF: the calling
 * dispatcher's own project, whose dispatcher is the caller (its brakes its own to check) and
 * whose plan PUBLISHED says.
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
}: {
  store: ReadStore;
  records: Here["records"];
  machine: string;
  config: Machine | null;
  env: Record<string, string | undefined>;
  now: number;
  gate?: { busy?: boolean } | null;
  self?: { project: string; published: (topic: string) => boolean };
}): (e: Entry) => Here {
  let homes: Record<string, { machine: string }> = {};
  try {
    homes = homesOf(store.read(HOMES_FILE, { fetch: false }));
  } catch {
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
          ? dispatcherHere(main)
          : { ok: false, why: "no checkout of it here" },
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
