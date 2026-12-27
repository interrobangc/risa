// `node loops/commands/state-tender.ts ranked`: what a tender of this release would rank on this machine, tried
// beside the one that runs (RISA-5638). Each round is the tender's own, one scan and one ranking in one
// startRound, all rounds in one process, so what is kept from round to round is kept here too. It publishes
// nothing, takes no lock and writes nothing: the hub connection is read-only and never tries a staged password
// (which would be promoted), and the scan notes no login. One JSON line a round, safe to send on: ids and marks,
// never a question's text, and no hub URL.
import { planningStore, storeNameOf } from "../config/config.ts";
import { machineName } from "../config/machine-name.ts";
import { HUB_VAR, accountsOf, loadMachineConfig } from "../config/machine.ts";
import type { Machine } from "../config/machine.ts";
import { asksConfigOf, asksDirOf } from "../attention/door.ts";
import { tenderFacts, tenderFault } from "../fleet/door.ts";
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

/** The seconds between two rounds, by default the tender's own (fleet's SCAN_SEC). */
const EVERY_SEC = 5;

/** `[--rounds <n>] [--every <s>]`, or null when ARGS are neither. */
export function tryArgs(args: string[]): { rounds: number; every: number } | null {
  const asked: Record<string, number> = { "--rounds": 1, "--every": EVERY_SEC };
  for (let i = 0; i < args.length; i += 2) {
    const n = /^\d+$/.test(args[i + 1] ?? "") ? Number(args[i + 1]) : NaN;
    if (!Object.hasOwn(asked, args[i]) || !(n >= 1)) return null;
    asked[args[i]] = n;
  }
  return { rounds: asked["--rounds"], every: asked["--every"] };
}

/** A connection to the hub at URL on which every transaction is read-only. */
async function readOnly(url: string, env: Env): Promise<Db> {
  // For a server it is said as each connection opens, so a new one after a break has it too.
  const server = /^postgres(ql)?:/.test(url) ? new URL(url) : null;
  server?.searchParams.set("default_transaction_read_only", "on");
  const db = await connect(server ? server.href : url, { env, staged: false });
  if (!server) await db.query("set default_transaction_read_only = on");
  return db;
}

/** TEXT with no hub URL in it. */
const noUrl = (text: string) => text.replace(/\b(?:postgres(?:ql)?|pglite):\S+/g, "(the hub)");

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

/** The project in the checkout MAIN: its store's name, and the age in seconds of its store clone's last good fetch (null: none seen, or it reads no clone). */
function projectAt(main: string, env: Env): { store: string | null; cloneAgeSec: number | null } {
  try {
    const config = asksConfigOf(asksDirOf(main, {}), env as NodeJS.ProcessEnv);
    const repo = planningStore(config)?.repo;
    const at = repo ? storeFor(repo, { env }).lastFetch() : null;
    return {
      store: storeNameOf(config),
      cloneAgeSec: at === null ? null : Math.round((Date.now() - at) / 1000),
    };
  } catch {
    // fallback: a config that doesn't load is told by the ranking's own line, of the same round
    return { store: null, cloneAgeSec: null };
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

/** Runs the rounds on SCANNERS, each told to PRINT as one line; the exit code. */
export async function tryRanked(
  scanners: Scanners,
  {
    rounds,
    every,
    env: given = process.env,
    print = console.log,
  }: { rounds: number; every: number; env?: Env; print?: (line: string) => void },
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
    db = await readOnly(url, env);
    const held = db;
    // The backlog's read takes a lock, which a read-only connection refuses: from a snapshot instead.
    const call = (op: string, args: Record<string, unknown>) =>
      scanners.call(held, op, op === "backlog.read" ? { ...args, snapshot: true } : args);
    for (let round = 1; round <= rounds; round++) {
      const machine = loadMachineConfig({ env });
      const said: string[] = [];
      const log = (line: string) => said.push(noUrl(line));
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
          log,
          parsed: () => parsed++,
        });
      } finally {
        endRound();
      }
      const ended = Date.now();
      const homes = await homesOn(call);
      const listings = [...listingsOf(machine, env)].map(([name, n]) => [name, n - (before.get(name) ?? 0)]);
      print(
        JSON.stringify({
          round,
          at: new Date(began).toISOString(),
          scanMs: scanned - began,
          rankMs: ended - scanned,
          listings: Object.fromEntries(listings),
          backlogsParsed: parsed,
          projects: checkouts.map(([key, main]) => {
            const { store, cloneAgeSec } = projectAt(main, env);
            const fact = facts.find((f) => f.key === key && (!store || f.fact.project === store))?.fact;
            return {
              project: store ?? key,
              home: homes(store),
              row: Boolean(fact),
              questions: fact?.questions.map(({ id, urgency, push }) => ({ id, urgency, push })) ?? null,
              cloneAgeSec,
            };
          }),
          said,
        }),
      );
      if (round < rounds) await new Promise((r) => setTimeout(r, every * 1000));
    }
    return 0;
  } catch (e) {
    console.error(`state-tender: ${noUrl(tenderFault(e))}`);
    return 1;
  } finally {
    await db?.end().catch(() => {});
  }
}
