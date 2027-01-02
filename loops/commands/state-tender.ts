// The state tender's process: fleet's tender (loops/fleet/state-tender.ts) handed what fleet may not know,
// each scan read from the area that owns it. fleet's ensureTender starts it; the watchdog calls that.
//
//   node loops/commands/state-tender.ts run     the tender, until it is stopped
//   node loops/commands/state-tender.ts facts   this machine's facts once, as JSON (the hub drill's)
//   node loops/commands/state-tender.ts ranked [--rounds <n>] [--every <s>]
//                                              what it would rank, once or in N rounds, to no effect (state-tender-try.ts)
import { loadMachineConfig } from "../config/machine.ts";
import { dispatcherHere } from "../dispatch/door.ts";
import { drainLineFor, planOf } from "../scheduling/door.ts";
import { runTender, tenderFacts, tenderFault } from "../fleet/door.ts";
import type { Scanners } from "../fleet/door.ts";
import { publishTurns } from "../messaging/door.ts";
import type { Cursor, Stuck } from "../messaging/door.ts";
import {
  activityRows,
  presenceFacts,
  readPendings,
  readRecords,
  scanSessions,
  sessionsDirOf,
} from "../sessions/door.ts";
import type { SessionRecord } from "../sessions/door.ts";
import { isMain } from "../shared/is-main.mjs";
import { keptFolder } from "../shared/kept-files.ts";
import { commandLine } from "../shared/processes.ts";
import { dropSeatLaunch } from "../store/seat-launch.ts";
import { nightlyIfDue } from "../store/db-dump.ts";
import { OPS } from "../store/hub-ops.ts";
import { readAccounts, staleMsOf, usageFolder } from "../usage/door.ts";
import { rankScan } from "./ask-rank-scan.ts";
import { providerUsageScan } from "./provider-usage-scan.ts";
import { seatScan } from "./seat-scan.ts";
import { tryArgs, tryRanked } from "./state-tender-try.ts";
import { tellStuck } from "./stuck-turns.ts";

/** The real scanners. The turn publisher's cursors, the processes' account folders, the session records by their files' stamps and what the accounts' programs said of their limits are kept for their life: one set per tender. KEEP false: a scan that writes nothing on this machine. */
export function scanners({ keep = true } = {}): Scanners {
  const cursors = new Map<string, Cursor>();
  const refused = new Set<string>();
  const stuck = new Map<string, Stuck>();
  const seen = new Map();
  const sessionFiles = keptFolder<SessionRecord>();
  return {
    sessions: (o) => scanSessions({ ...o, seen, keep }),
    activity: ({ path, now, config }) =>
      activityRows(sessionsDirOf(path), { jobs: { main: path }, now, config, keep }),
    presence: presenceFacts,
    *sessionRecords(path) {
      const dir = sessionsDirOf(path);
      const pending = readPendings(dir);
      for (const { name, record } of readRecords(dir, undefined, { kept: sessionFiles }))
        yield { name, record, pending: pending.get(name) ?? null };
    },
    dispatcher(path) {
      const { pid, alive } = dispatcherHere(path, {
        unread: (file, e) => {
          throw new Error(`${file}: ${e.message}`);
        },
      });
      return alive && pid !== null ? commandLine(pid) : false;
    },
    readings: ({ repos, accounts, now, env }) =>
      readAccounts({ folders: repos.map((r) => usageFolder(r)), accounts, now, staleMs: staleMsOf(env) }),
    planOf(dir, env) {
      const plan = planOf(dir, env);
      return { key: plan?.key ?? null, drainLine: drainLineFor(plan) };
    },
    turns: ({ repos, ...rows }) =>
      publishTurns({
        ...rows,
        dirs: new Map([...repos].map(([project, path]) => [project, sessionsDirOf(path)])),
        cursors,
        refused,
        stuck,
        tellStuck: (what) => tellStuck(what, { repos }),
      }),
    ranked: rankScan,
    seats: (o) => seatScan(o, (main) => readRecords(sessionsDirOf(main), undefined, { kept: sessionFiles })),
    usage: keep ? providerUsageScan() : async () => {},
    call: (db, op, args) => (OPS as Record<string, (db: any, args: any) => Promise<any>>)[op](db, args),
    nightly: (o) => nightlyIfDue(o),
  };
}

/** This machine's facts now. A machine config that doesn't load is told, and counts as none. */
function factsNow() {
  let machine = null;
  try {
    machine = loadMachineConfig({ env: process.env });
  } catch (e) {
    console.error(`state-tender: machine config not read: ${e instanceof Error ? e.message : e}`);
  }
  return tenderFacts(scanners(), { machine });
}

if (isMain(import.meta.url)) {
  const [cmd, ...args] = process.argv.slice(2);
  const tried = cmd === "ranked" ? tryArgs(args) : null;
  if (cmd !== "run" && cmd !== "facts" && !tried) {
    process.stderr.write(
      "usage: node loops/commands/state-tender.ts run|facts|ranked [--rounds <n>] [--every <s>]\n",
    );
    process.exit(2);
  }
  if (cmd === "facts")
    try {
      console.log(JSON.stringify(factsNow()));
    } catch (e) {
      console.error(`state-tender: ${tenderFault(e)}`);
      process.exitCode = 1;
    }
  else if (tried)
    tryRanked(scanners({ keep: false }), tried).then((code) => {
      process.exitCode = code;
    });
  else {
    // It outlives the session that started it, and acts for none.
    dropSeatLaunch(process.env);
    runTender(scanners()).then(
      (code) => process.exit(code),
      (e) => {
        process.stderr.write(`state-tender: ${tenderFault(e)}\n`);
        process.exit(1);
      },
    );
  }
}
