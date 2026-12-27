// `node loops/commands/state-tender.ts ranked`: what a tender of this release would rank on this machine, tried
// beside the one that runs (RISA-5638). Each round is the tender's own, one scan and one ranking in one
// startRound, all rounds in one process, so what is kept from round to round is kept here too. It publishes
// nothing, takes no lock and writes nothing: the hub connection is read-only and never tries a staged password
// (which would be promoted), and the scan notes no login and keeps no index of ended sessions (scanners' KEEP). One JSON line a round, safe to send on: ids and marks,
// never a question's text, and no hub URL.
import { planningStore, storeNameOf } from "../config/config.ts";
import { machineName } from "../config/machine-name.ts";
import { HUB_VAR, accountsOf, loadMachineConfig } from "../config/machine.ts";
import type { Machine } from "../config/machine.ts";
import { asksConfigOf, asksDirOf } from "../attention/door.ts";
import { tenderFacts, tenderFault, tenderScanSec, tenderToldOnce } from "../fleet/door.ts";
import type { Scanners } from "../fleet/door.ts";
import { accountKey, accountsProgram } from "../providers/door.ts";
import { endRound, startRound } from "../shared/tick-memo.ts";
import { connect } from "../store/hub-db.ts";
import type { Db } from "../store/hub-db.ts";
import { hubEnv } from "../store/live-backend.ts";
import { storeFor } from "../store/private-store-write.ts";
import { rankScan } from "./ask-rank-scan.ts";

type Env = Record<string, string | undefined>;
type Checkouts = Parameters<Scanners["ranked"]>[0]["checkouts"];

/** `[--rounds <n>] [--every <s>]`, the seconds between two rounds by default the tender's own; null when ARGS are neither. */
export function tryArgs(args: string[]): { rounds: number; every: number } | null {
  const asked: Record<string, number> = { "--rounds": 1, "--every": tenderScanSec() };
  for (let i = 0; i < args.length; i += 2) {
    const n = /^\d+$/.test(args[i + 1] ?? "") ? Number(args[i + 1]) : NaN;
    if (!Object.hasOwn(asked, args[i]) || !(n >= 1)) return null;
    asked[args[i]] = n;
  }
  return { rounds: asked["--rounds"], every: asked["--every"] };
}

/** A connection to the hub at URL on which every transaction is read-only. */
async function readOnly(url: string, env: Env): Promise<Db> {
  // A folder's database is made or locked by opening it, before any word of read-only.
  if (!/^postgres(ql)?:/.test(url))
    throw new Error("this machine's hub is no Postgres server: only one can be read with no effect");
  // Said as each connection opens, so a new one after a break has it too.
  const server = new URL(url);
  server.searchParams.set("default_transaction_read_only", "on");
  return connect(server.href, { env, staged: false });
}

/** What E says, with no hub URL in it and no other URL's user or password (tenderFault). */
const said = (e: unknown) => tenderFault(e).replace(/\b(?:postgres(?:ql)?|pglite):\S+/g, "(the hub)");

/** How often each account's sessions have been listed by this process, by its name in MACHINE. */
function listingsOf(machine: Machine | null, env: Env): Map<string, number> {
  const out = new Map<string, number>();
  for (const [dir, n] of accountsProgram().listings?.() ?? []) {
    const key = accountKey(dir, env);
    const name = accountsOf(machine).find((a) => accountKey(a.dir, env) === key)?.name;
    out.set(name ?? "another", (out.get(name ?? "another") ?? 0) + n);
  }
  return out;
}

/** The project in the checkout MAIN: its store's name, and the age in seconds of its store clone's last good fetch (null: none seen, or it reads no clone). A clone that can't be looked at is told to LOG. */
function projectAt(
  main: string,
  env: Env,
  log: (line: string) => void,
): { store: string | null; cloneAgeSec: number | null } {
  let config: ReturnType<typeof asksConfigOf>;
  try {
    config = asksConfigOf(asksDirOf(main, {}), env as NodeJS.ProcessEnv);
  } catch (e) {
    // Said here too: the ranking read it before, and may have read it well.
    log(`the config of ${main} can't be read for its store and clone: ${tenderFault(e)}`);
    return { store: null, cloneAgeSec: null };
  }
  const store = storeNameOf(config);
  try {
    const repo = planningStore(config)?.repo;
    const at = repo ? storeFor(repo, { env }).lastFetch() : null;
    return { store, cloneAgeSec: at === null ? null : Math.round((Date.now() - at) / 1000) };
  } catch (e) {
    log(`the clone of ${store} (${main}): its last fetch can't be told: ${tenderFault(e)}`);
    return { store, cloneAgeSec: null };
  }
}

/** Each project's machine on the hub, by its digest and by its lead's lease: where they differ, or the first is none, no row is the home's. */
async function homesOn(call: (op: string, args: Record<string, unknown>) => Promise<any>) {
  const digests: { key: string; record?: { machine?: string } }[] = await call("records.list", {
    kind: "digest",
  });
  const { leads = [] }: { leads?: { project: string; machine: string }[] } = await call("leads.list", {});
  return (store: string | null) => ({
    digest: digests.find((d) => d.key === store)?.record?.machine ?? null,
    lead: leads.find((l) => l.project === store)?.machine ?? null,
  });
}

/** Runs the rounds on SCANNERS, each told to PRINT as one line; the exit code. OPEN: the read-only connection, for tests. */
export async function tryRanked(
  scanners: Scanners,
  {
    rounds,
    every,
    env: given = process.env,
    print = console.log,
    open = readOnly,
  }: { rounds: number; every: number; env?: Env; print?: (line: string) => void; open?: typeof readOnly },
): Promise<number> {
  const env: Env = { ...given, RISA_LOGIN_CHECK: "off" };
  const url = String(hubEnv(env as NodeJS.ProcessEnv)[HUB_VAR] ?? "");
  if (!url) {
    console.error("state-tender: no hub URL on this machine: nothing to rank by");
    return 1;
  }
  let db: Db | null = null;
  const cache = new Map();
  try {
    db = await open(url, env);
    const held = db;
    // The backlog's read takes a lock, which a read-only connection refuses: from a snapshot instead.
    const call = (op: string, args: Record<string, unknown>) =>
      scanners.call(held, op, op === "backlog.read" ? { ...args, snapshot: true } : args);
    let lines: string[] = [];
    const log = (line: string) => lines.push(said(line));
    const tellRank = tenderToldOnce(log);
    for (let round = 1; round <= rounds; round++) {
      const machine = loadMachineConfig({ env });
      lines = [];
      const faults: string[] = [];
      const fault = (line: string) => faults.push(line);
      const before = listingsOf(machine, env);
      const began = Date.now();
      let checkouts: Checkouts = [];
      let parsed = 0;
      let scanned = began;
      let facts: Awaited<ReturnType<typeof rankScan>>;
      startRound();
      try {
        tenderFacts(scanners, {
          env,
          machine,
          now: began,
          cache,
          log,
          onRows: (r) => (checkouts = r.checkouts),
        });
        scanned = Date.now();
        facts = await rankScan({
          checkouts,
          machine: machineName(env),
          now: Date.now(),
          env,
          call,
          log: fault,
          parsed: () => parsed++,
        });
      } finally {
        endRound();
      }
      const ended = Date.now();
      const homes = await homesOn(call);
      const listings = [...listingsOf(machine, env)].map(([name, n]) => [name, n - (before.get(name) ?? 0)]);
      const projects = checkouts.map(([key, main]) => {
        const { store, cloneAgeSec } = projectAt(main, env, fault);
        const fact = facts.find((f) => f.key === key && (!store || f.fact.project === store))?.fact;
        return {
          project: store ?? key,
          home: homes(store),
          row: Boolean(fact),
          questions: fact?.questions.map(({ id, urgency, push }) => ({ id, urgency, push })) ?? null,
          cloneAgeSec,
        };
      });
      tellRank(faults);
      print(
        JSON.stringify({
          round,
          at: new Date(began).toISOString(),
          scanMs: scanned - began,
          rankMs: ended - scanned,
          listings: Object.fromEntries(listings),
          backlogsParsed: parsed,
          projects,
          said: lines,
        }),
      );
      if (round < rounds) await new Promise((r) => setTimeout(r, every * 1000));
    }
    return 0;
  } catch (e) {
    console.error(`state-tender: ${said(e)}`);
    return 1;
  } finally {
    await db
      ?.end()
      .catch((e) => console.error(`state-tender: the hub's connection didn't close: ${said(e)}`));
  }
}
