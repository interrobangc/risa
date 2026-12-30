// The verbs of `risa fleet` that keep a record: `rank`, `ranks`, `prefer`, `prefs` (the backlog's ranks
// and scheduling's ledger) and `budget` (scheduling's account budgets), each write one store write; and
// `account-mode` (the fleet's account mode, providers' row on the hub), one hub write.
import {
  RANKS_FILE,
  checkRank,
  dropRank,
  parseRanks,
  placeOf,
  ranksFor,
  renderRanks,
  setRank,
} from "../../backlog/door.ts";
import { toolCmd } from "../config/config.ts";
import { accountModeOf, accountsOf as machineAccounts, loadMachineConfig } from "../config/machine.ts";
import { machinesNow } from "../fleet/door.ts";
import { fleetModeNow, setFleetMode } from "../providers/door.ts";
import type { FleetMode, FleetModeName } from "../providers/door.ts";
import { checkFable, getRecord, namedSkepticDir } from "../review/door.ts";
import type { SkepticRecord } from "../review/door.ts";
import {
  ACCOUNT_MODES,
  BUDGET_FILE,
  LEDGER_FILE,
  RecordError,
  accountsOf,
  addPref,
  budgetHead,
  checkCites,
  checkLanes,
  checkTarget,
  closedIn,
  dropBudgetIn,
  dropPref,
  markPastRounds,
  modeInForce,
  modeText,
  parseBudgets,
  parseLedger,
  renderLedger,
  setBudgetIn,
  sharesOf,
} from "../scheduling/door.ts";
import type { Ledger } from "../scheduling/door.ts";
import { byText } from "../shared/written-by.ts";
import { hubConfigured } from "../store/hub-outage.ts";
import { UsageError, count, digestsFor, options, recordWrite, recorded, recordsStore } from "./fleet-args.ts";
import type { Ctx, Env } from "./fleet-args.ts";
import { rankLine, settingsOf } from "./fleet-text.ts";
import { FleetError, fleetOf } from "./fleet-view.ts";

/**
 * The why a set writes: refused for `--source fable` without `--hard <id>` naming a
 * filed Fable decision (checkFable), and for `--hard` with another source; a Fable
 * write's why gains " (HARD <trigger>, <id>)".
 */
export function fableWhy(env: Env, source: string, hard: string | undefined, why: string) {
  if (hard !== undefined && source !== "fable")
    throw new FleetError(`not recorded: --hard ${hard} goes with --source fable, not --source ${source}`);
  if (source !== "fable") return why;
  if (hard === undefined)
    throw new FleetError(
      "not recorded: --source fable needs --hard <id>, a Fable decision filed with ask --decided",
    );
  const dir = namedSkepticDir(env);
  if (!dir)
    throw new FleetError(`not recorded: RISA_SKEPTIC_DIR isn't set (run this through ${toolCmd.prd})`);
  const record = getRecord(dir, hard);
  const got = checkFable(record);
  if ("reason" in got) throw new FleetError(`not recorded: ${got.reason}`);
  // checkFable refuses a missing record, so one passed is read.
  const fable = record as SkepticRecord;
  return why.trim() ? `${why} (HARD ${fable.trigger}, ${fable.id})` : why;
}

/**
 * `rank <project>[/<topic>] [--order <n>] [--hold | --no-hold] [--lanes <n>] --why <text>
 * --source <s> [--hard <id>] [--cites <id>]`, and `rank drop <id> --source <s>`. One store write each,
 * the edit running setRank (dropRank) on the tip's copy; a set reads the ledger and the
 * digests first, for the cite, the project and the topic.
 */
export function rank({ main, args, env }: Ctx) {
  if (args[0] === "drop") {
    const { opts, rest } = options("fleet rank drop", args.slice(1), { "--source": "value" });
    if (rest.length !== 1) throw new UsageError("fleet rank drop needs one rank id");
    if (!opts["--source"]) throw new UsageError("fleet rank drop needs --source user|opus|fable");
    const { store, by } = recordsStore(main, env);
    let dropped: any = null;
    recordWrite(
      store,
      RANKS_FILE,
      (t) => {
        const r = dropRank(parseRanks(t, RANKS_FILE), rest[0], opts["--source"]);
        dropped = r.dropped;
        return renderRanks(r.ranks);
      },
      `fleet: drop rank ${rest[0]} from ${by.machine}`,
    );
    console.log(
      `dropped ${dropped.id} (${placeOf(dropped)}: ${settingsOf(dropped)}, set by ${dropped.source})`,
    );
    return;
  }
  const { opts, rest } = options("fleet rank", args, {
    "--order": "value",
    "--hold": "flag",
    "--no-hold": "flag",
    "--lanes": "value",
    "--why": "value",
    "--source": "value",
    "--hard": "value",
    "--cites": "list",
  });
  if (rest.length !== 1) throw new UsageError("fleet rank needs one <project>[/<topic>]");
  if (opts["--hold"] && opts["--no-hold"])
    throw new UsageError("fleet rank takes --hold or --no-hold, not both");
  if (!opts["--source"]) throw new UsageError("fleet rank needs --source user|opus|fable");
  const [project, ...topicParts] = rest[0].split("/");
  const topic = topicParts.length ? topicParts.join("/") : null;
  if (!project || topic === "") throw new UsageError(`fleet rank: ${rest[0]} isn't <project>[/<topic>]`);
  const why = fableWhy(env, opts["--source"], opts["--hard"], opts["--why"] ?? "");
  const row = {
    project,
    topic,
    order: count("fleet rank", "--order", opts["--order"]),
    hold: opts["--hold"] ? true : opts["--no-hold"] ? false : null,
    lanes: count("fleet rank", "--lanes", opts["--lanes"]),
    why,
    cites: opts["--cites"] ?? [],
    source: opts["--source"],
  };
  const { store, by } = recordsStore(main, env);
  const digests = digestsFor(main, env, project);
  let ledger: Ledger;
  try {
    checkTarget(digests, project, topic);
    ledger = parseLedger(store.read(LEDGER_FILE, { fetch: false }), LEDGER_FILE);
  } catch (e) {
    if (e instanceof RecordError) throw new FleetError(`not recorded: ${e.message}`);
    throw e;
  }
  let got: any = null;
  recordWrite(
    store,
    RANKS_FILE,
    (t) => {
      const tip = parseRanks(t, RANKS_FILE);
      checkLanes(row);
      checkRank(row);
      checkCites(ledger, row);
      got = setRank(tip, { ...row, by, now: Date.now() });
      return renderRanks(got.ranks);
    },
    `fleet: rank ${placeOf(row)} (${row.source}) from ${by.machine}`,
  );
  const r = got.rank;
  console.log(
    `${got.replaced ? "replaced" : "set"} ${r.id} ${placeOf(r)}: ${settingsOf(r)} (${r.source}, ${byText(by)}): ${r.why}`,
  );
  // A rank's lanes only lower the dispatcher's cap (scheduling's applyRanks), RISA-2040.
  if (row.lanes !== null)
    console.log("the dispatcher's cap still applies: lanes above it change nothing (dispatch --cap)");
}

/**
 * `ranks [--for <project>] [--json]`: the ranks, closed ones marked.
 */
export function ranks({ main, args, env }: Ctx) {
  const { opts, rest } = options("fleet ranks", args, { "--for": "value", "--json": "flag" });
  if (rest.length) throw new UsageError(`fleet ranks: unexpected ${rest.join(" ")}`);
  const fleet = fleetOf({ main, env, fetch: true });
  if (!fleet.store) recordsStore(main, env);
  const bad = fleet.problems.find((p) => p.startsWith(`${RANKS_FILE}:`));
  if (bad) throw new FleetError(bad);
  const all = fleet.ranks ?? parseRanks(null);
  const marked = new Map(closedIn(all, fleet.projects).map((r) => [r.id, r]));
  const projects = opts["--for"] ? [opts["--for"]] : [...new Set(all.ranks.map((r) => r.project))].sort();
  const list = projects.flatMap((p) => ranksFor(all, p).map((r) => marked.get(r.id) as any));
  if (opts["--json"]) {
    console.log(JSON.stringify(list, null, 2));
    return;
  }
  if (!list.length) {
    console.log(opts["--for"] ? `no ranks for ${opts["--for"]}` : "no ranks");
    return;
  }
  for (const r of list) console.log(`${rankLine(r)}  (${byText(r.by)}, ${r.at})`);
}

/**
 * `prefer "<the user's words>" [--scope <project>]`, `prefer drop <id>…` and `prefer past-rounds <id>`: one
 * store write each, however many it drops (RISA-5894; one it can't drop, and none is), the edit running addPref (dropPref, markPastRounds) on the tip's copy. A scope other than
 * `all` must be a project the digests know.
 */
export function prefer({ main, args, env }: Ctx) {
  if (args[0] === "drop" || args[0] === "past-rounds") {
    const verb = args[0];
    const { rest } = options(`fleet prefer ${verb}`, args.slice(1), {});
    if (verb === "drop" ? !rest.length : rest.length !== 1)
      throw new UsageError(`fleet prefer ${verb} needs ${verb === "drop" ? "an" : "one"} entry id`);
    const ids: string[] = [...new Set<string>(rest)];
    const { store, by } = recordsStore(main, env);
    let prefs: any[] = [];
    recordWrite(
      store,
      LEDGER_FILE,
      (t) => {
        // From the start each time: the write is tried again on a newer copy.
        prefs = [];
        let ledger = parseLedger(t, LEDGER_FILE);
        for (const id of ids) {
          const got = verb === "drop" ? dropPref(ledger, id, Date.now()) : markPastRounds(ledger, id);
          ledger = got.ledger;
          prefs.push(got.pref);
        }
        return renderLedger(ledger);
      },
      `fleet: ${verb === "drop" ? "drop preference" : "past-rounds order"} ${ids.join(", ")} from ${by.machine}`,
    );
    const did = verb === "drop" ? "dropped" : "work past its review rounds may land on";
    for (const pref of prefs) console.log(`${did} ${pref.id}: "${pref.text}"`);
    return;
  }
  const { opts, rest } = options("fleet prefer", args, { "--scope": "value" });
  if (rest.length !== 1)
    throw new UsageError('fleet prefer needs the user\'s words in one argument: "<words>"');
  // A preference is a sentence: one bare word (list, show, a drop typo) is a mistyped
  // command, refused before any store access (RISA-2314).
  const word = rest[0].trim();
  if (word && !/\s/.test(word))
    throw new UsageError(
      `fleet prefer takes the user's words as a sentence, not one word ("${word}"); read the ledger with fleet prefs, drop an entry with fleet prefer drop <id>`,
    );
  const scope = opts["--scope"] && opts["--scope"] !== "all" ? opts["--scope"] : "all";
  const { store, by } = recordsStore(main, env);
  if (scope !== "all") {
    try {
      checkTarget(digestsFor(main, env, scope), scope, null);
    } catch (e) {
      if (e instanceof RecordError) throw new FleetError(`not recorded: ${e.message}`);
      throw e;
    }
  }
  let got: any = null;
  recordWrite(
    store,
    LEDGER_FILE,
    (t) => {
      got = addPref(parseLedger(t, LEDGER_FILE), { text: rest[0], scope, by, now: Date.now() });
      return renderLedger(got.ledger);
    },
    `fleet: preference (${scope}) from ${by.machine}`,
  );
  console.log(`recorded ${got.pref.id} (${scope}): "${got.pref.text}"`);
}

/**
 * `prefs [--json]`: the ledger's live entries (--json: every entry, dropped ones too).
 */
export function prefs({ main, args, env }: Ctx) {
  const { opts, rest } = options("fleet prefs", args, { "--json": "flag" });
  if (rest.length) throw new UsageError(`fleet prefs: unexpected ${rest.join(" ")}`);
  const fleet = fleetOf({ main, env, fetch: true });
  if (!fleet.store) recordsStore(main, env);
  const bad = fleet.problems.find((p) => p.startsWith(`${LEDGER_FILE}:`));
  if (bad) throw new FleetError(bad);
  const all = (fleet.ledger ?? parseLedger(null)).prefs;
  if (opts["--json"]) {
    console.log(JSON.stringify(all, null, 2));
    return;
  }
  const live = all.filter((p) => !p.droppedAt);
  if (!live.length) {
    console.log("no preferences in the ledger");
    return;
  }
  for (const p of live)
    console.log(
      `${p.id} (${p.scope}, ${byText(p.by)}, ${p.at}${p.pastRounds ? ", for landings past the review rounds" : ""}): "${p.text}"`,
    );
}

/**
 * `budget [--json]`, `budget <account> <lanes> --why <text> --source <s> [--hard <id>]` and `budget
 * <account> --drop --source <s>`. A write is one store write, its edit running setBudget
 * (dropBudget) on the tip's copy; a set reads the digests first, for the account.
 */
export function budget({ main, args, env }: Ctx) {
  const { opts, rest } = options("fleet budget", args, {
    "--why": "value",
    "--source": "value",
    "--hard": "value",
    "--drop": "flag",
    "--json": "flag",
  });
  if (!rest.length) {
    if (opts["--why"] || opts["--source"] || opts["--hard"] || opts["--drop"])
      throw new UsageError("fleet budget: a set or a drop needs an <account>");
    const fleet = fleetOf({ main, env, fetch: true });
    if (!fleet.store) recordsStore(main, env);
    const bad = fleet.problems.find((p) => p.startsWith(`${BUDGET_FILE}:`));
    if (bad) throw new FleetError(bad);
    const all = (fleet.budgets ?? parseBudgets(null)).budgets;
    if (opts["--json"]) {
      console.log(JSON.stringify(all, null, 2));
      return;
    }
    if (!all.length) {
      console.log("no budgets");
      return;
    }
    for (const b of [...all].sort((x, y) => x.account.localeCompare(y.account))) {
      console.log(`${budgetHead(b)}: ${b.why}  (${byText(b.by)}, ${b.at})`);
      const shares = sharesOf(b.account, fleet.projects, fleet.ranks);
      if (!shares.length) console.log("  no project's digest names it");
      for (const s of shares)
        console.log(
          `  ${s.project}: ${s.share === null ? "no share" : `share ${s.share}`}, running ${s.running}${s.machine ? ` (${s.machine})` : ""}`,
        );
    }
    return;
  }
  if (opts["--json"]) throw new UsageError("fleet budget: --json goes with the list alone");
  const account = rest[0];
  if (!opts["--source"]) throw new UsageError("fleet budget needs --source user|opus|fable");
  if (opts["--drop"]) {
    if (rest.length !== 1) throw new UsageError("fleet budget --drop needs one <account>, no lanes");
    if (opts["--why"]) throw new UsageError("fleet budget --drop takes no --why");
    if (opts["--hard"]) throw new UsageError("fleet budget --drop takes no --hard");
    const { store, by } = recordsStore(main, env);
    const dropped = recorded(() => dropBudgetIn(store, account, opts["--source"], by));
    console.log(
      `dropped ${dropped.id} (${dropped.account}: ${dropped.lanes} lanes, set by ${dropped.source})`,
    );
    return;
  }
  if (rest.length !== 2) throw new UsageError("fleet budget needs <account> <lanes>");
  const lanes = count("fleet budget", "<lanes>", rest[1]) as number;
  const why = fableWhy(env, opts["--source"], opts["--hard"], opts["--why"] ?? "");
  const { store, by } = recordsStore(main, env);
  const accounts = accountsOf(digestsFor(main, env, null));
  const got = recorded(() =>
    setBudgetIn(store, { account, lanes, why, source: opts["--source"], by }, { accounts }),
  );
  const b = got.budget;
  console.log(
    `${got.replaced ? "replaced" : "set"} ${b.id} ${b.account}: ${b.lanes} lane${b.lanes === 1 ? "" : "s"} (${b.source}, ${byText(by)}): ${b.why}`,
  );
}

/** The fleet's row in a line. */
const fleetModeLine = (row: FleetMode) =>
  `${row.mode}${row.account ? ` to ${row.account}` : ""}: ${row.why}  (${byText(row.by as any)}, ${row.at})`;

/**
 * `account-mode [--json]`: the fleet's row and the mode in force on this machine. `account-mode <mode>
 * [<account>] --why <text>`: sets the fleet's row, one hub write. `fleet-locked` names an account that this
 * machine or some machine's record lists; the other modes take none. Refused with no hub configured: the
 * row has no other home.
 */
export function accountMode({ main, args, env }: Ctx) {
  const { opts, rest } = options("fleet account-mode", args, { "--why": "value", "--json": "flag" });
  const machine = loadMachineConfig({ env });
  const inForce = () => modeInForce({ fleet: fleetModeNow(env), machine: accountModeOf(machine) });
  if (!rest.length) {
    if (opts["--why"]) throw new UsageError("fleet account-mode: --why goes with a <mode>");
    const fleet = fleetModeNow(env);
    const here = inForce();
    if (opts["--json"]) {
      console.log(JSON.stringify({ fleet: fleet === "unread" ? null : fleet, here }, null, 2));
      return;
    }
    console.log(
      fleet === "unread"
        ? "fleet: couldn't be read (the hub can't serve)"
        : fleet
          ? `fleet: ${fleetModeLine(fleet)}`
          : `fleet: no mode set${hubConfigured(env) ? "" : " (no hub configured)"}`,
    );
    console.log(`this machine: ${modeText(here)}`);
    return;
  }
  if (opts["--json"]) throw new UsageError("fleet account-mode: --json goes with the view alone");
  const mode = rest[0] as FleetModeName;
  if (!ACCOUNT_MODES.includes(mode))
    throw new UsageError(`fleet account-mode: ${rest[0]} isn't a mode (${ACCOUNT_MODES.join(", ")})`);
  const why = (opts["--why"] ?? "").trim();
  if (!why) throw new UsageError('fleet account-mode needs --why "<text>"');
  const locked = mode === "fleet-locked";
  if (locked && rest.length !== 2)
    throw new UsageError("fleet account-mode fleet-locked needs one <account>");
  if (!locked && rest.length !== 1)
    throw new UsageError(`fleet account-mode ${mode} takes no account (only fleet-locked names one)`);
  if (!hubConfigured(env))
    throw new FleetError("not recorded: the fleet's account mode is kept on the hub, and none is configured");
  let by: unknown = { machine: null };
  const known = new Set(machineAccounts(machine).map((a) => a.name));
  try {
    const got = recordsStore(main, env);
    by = got.by;
    if (locked)
      for (const r of Object.values(machinesNow({ store: got.store, now: Date.now(), env })))
        for (const a of r.accounts ?? []) if (typeof a?.name === "string") known.add(a.name);
  } catch (e) {
    // A machine with no inbox store knows its own accounts alone.
    if (!(e instanceof FleetError)) throw e;
  }
  if (locked && !known.has(rest[1]))
    throw new FleetError(
      `not recorded: no machine lists an account named ${rest[1]}${known.size ? ` (${[...known].sort().join(", ")})` : ""}`,
    );
  const row: FleetMode = {
    mode,
    ...(locked ? { account: rest[1] } : {}),
    why,
    by,
    at: new Date().toISOString(),
  };
  setFleetMode(row, { env });
  console.log(`set the fleet's account mode: ${fleetModeLine(row)}`);
  console.log(`this machine: ${modeText(inForce())}`);
  if (locked)
    console.log(
      `every machine opens new sessions on ${rest[1]} alone from its next start; when it runs out or is logged out nothing starts anywhere until it resets or the mode is set again`,
    );
}
