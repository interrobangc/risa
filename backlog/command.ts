// `risa backlog`, the command: ARGV parsed, the queue filed first on the hub, the word run (each
// word's module loaded only when it runs), and an error mapped to its lines and exit code
// (opening.ts failureOf): hub faults 69, a look-alike 3, usage 2, the backlog's and the store's
// refusals 1. The usage is backlog.mjs's header comment. The config, and what other areas have (the
// topics with a plan, words of their own), its caller hands in (Given).
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as fmt from "./items.ts";
import { planningStore, storeNameOf } from "../loops/config/config.ts";
import { ids, parseArgs } from "./arguments.ts";
import { failureOf, opening } from "./opening.ts";
import { UsageError } from "./run.ts";
import { SIX, fileWaiting, runSix } from "./storage/drain.ts";
import { onHubNow } from "./storage/homes.ts";
import type { Opts } from "./arguments.ts";
import type { StoreMove } from "./moves/backlog-moves.ts";
import type { Releases } from "./moves/backlog-to-hub.ts";
import type { Notice } from "./notices.ts";
import type { BacklogRun, Handed, LoadedConfig, Offering, OrderItems, WaitRefusal } from "./run.ts";
import type { QueueLoaded } from "./storage/drain.ts";
import type { TrunkFiling } from "./trunk-filing.ts";
import type { Unblocking } from "./unblock.ts";

/** The file whose header comment is the usage. */
const ENTRY = new URL("./backlog.mjs", import.meta.url);

/** What a word its caller adds is run with, the queue filed before it. */
export interface WordRun {
  config: BacklogRun["config"];
  /** The folder the command runs in, and the project's main checkout. */
  here: string;
  main: string;
  /** Its words after the first, and its `--` options (a flag true, any other its value). */
  pos: string[];
  opts: Opts;
  /** Its own usage lines. */
  usage: string[];
  /** Whether a word is shaped as a topic, and the refusal of one that isn't. */
  isTopic: (topic: string | undefined) => boolean;
  checkTopic: (topic: string) => void;
  /** The backlog's half of `to-store` (moves/backlog-moves.ts). */
  storeMove: () => Promise<StoreMove>;
  /** What the blocked items wait for, and their flips given its states (unblock.ts). */
  unblocking: () => Promise<Unblocking>;
  /** A change of the backlog with a file of the word's own on the trunk (trunk-filing.ts). */
  trunkFiling: () => Promise<TrunkFiling>;
}

/** A command run: what its caller must tell, then its end. */
export interface Ran {
  notices: Notice[];
  /** Ends the command as it ended: a failure's lines and exit code, or nothing. */
  end: () => void;
}

/** What the command is run on, and what its caller hands in. */
export interface Given extends Partial<Handed> {
  config: LoadedConfig;
  /** The command line, its first word the command. */
  argv: string[];
  env: Record<string, string | undefined>;
  /** The folder it runs in. */
  here: string;
  /** Why an item can't wait on another area's id (run.ts): asked when `set` is given one. */
  waitRefusal?: WaitRefusal;
  /** Which items carry an order of the user's (run.ts): asked when one would go into a topic on hold, or its topic is held. */
  orderItems: OrderItems;
  /** What the machines offer (run.ts): asked when a topic shown is marked with a need. */
  offering?: Offering;
  /** Commands of other areas, by their first word; each prints, and sets its own exit code. */
  words?: Record<string, (word: WordRun) => void | Promise<void>>;
  /** Their usage: each command's lines, listed before the topic table's. */
  usage?: string[][];
  /** Which release each machine runs, for `to-hub` (moves/backlog-to-hub.ts). */
  releases?: (config: BacklogRun["config"]) => Promise<Releases>;
}

// ---- usage -----------------------------------------------------------------

/**
 * The usage: ADDED, and the command lines of the entry's header comment (each `backlog …` line and the
 * deeper-indented lines that carry it on), read from the file itself so the comment stays
 * the one source (RISA-1346). Each command's lines, without the comment marks.
 */
function usageEntries(added: string[][] = []): string[][] {
  const header: string[] = [];
  for (const line of readFileSync(fileURLToPath(ENTRY), "utf8").split("\n").slice(1)) {
    if (!line.startsWith("//")) break;
    header.push(line.replace(/^\/\/ ?/, ""));
  }
  const entries: string[][] = [];
  let on = false;
  for (const line of header) {
    if (/^ {2}backlog \S/.test(line)) {
      entries.push([line]);
      on = true;
    } else if (on && /^ {6,}\S/.test(line)) entries[entries.length - 1]?.push(line);
    else on = false;
  }
  const topics = entries.findIndex((e) => /^ {2}backlog prd /.test(e[0] ?? ""));
  entries.splice(topics < 0 ? entries.length : topics, 0, ...added);
  return entries;
}

/** The usage lines of one command (`prd`: every `backlog prd …` entry), or all of them, ADDED's too. */
function usageLines(cmd?: string, added?: string[][]): string[] {
  const entries = usageEntries(added).filter((e) => !cmd || (e[0] ?? "").trim().split(/\s+/)[1] === cmd);
  return entries.flat();
}

/** Prints the usage (one command's, when it has lines) on stdout. */
function printUsage(tool: string, cmd: string | undefined, added?: string[][]): void {
  const own = cmd ? usageLines(cmd, added) : [];
  const lines = own.length ? own : usageLines(undefined, added);
  console.log(`usage: ${tool} <command> … (${tool} <command> --help: just its lines)`);
  for (const line of lines) console.log(line);
}

const HELP = ["help", "--help", "-h"];

/** The flags each checked command takes: any other is a usage error, never dropped (RISA-1377). */
const FLAGS: Record<string, string[]> = {
  add: ["prd", "status", "note", "details", "notify", "anyway", "said", "filled", "open"],
  set: ["note", "archived"],
  note: ["archived"],
  unblock: ["dry-run", "json", "tell"],
  "to-hub": ["refreeze"],
};

/** Refuses a `--flag` that `cmd` doesn't take (exit 2, with its usage lines). */
function refuseUnknownFlags(cmd: string, argv: string[]): void {
  const takes = FLAGS[cmd] ?? [];
  const bad = argv.find((a) => a.startsWith("--") && !takes.includes(a.slice(2)));
  if (bad === undefined) return;
  throw new UsageError([`${cmd} takes no ${bad}; usage:`, ...usageLines(cmd)].join("\n"));
}

// ---- the words ---------------------------------------------------------------

/**
 * `to-hub [--refreeze]` (backlog-to-hub.ts): the move, or the frozen files' hashes again.
 * Refused: one line, exit 1.
 */
async function toHub(run: BacklogRun, opts: Opts, releases: Given["releases"]): Promise<void> {
  const m = await import("./moves/backlog-to-hub.ts");
  const { config, env, nowMs } = run;
  if (opts.refreeze) {
    const r = m.refreeze(config, { env, now: nowMs() });
    if ("refused" in r) throw new fmt.BacklogError(`not refrozen: ${r.refused}`);
    return console.log(
      r.frozen
        ? `backlog: frozen again at ${r.frozen.slice(0, 7)}`
        : "backlog: the switch file already holds the frozen files' hashes",
    );
  }
  if (!releases)
    throw new fmt.BacklogError(
      `which release each machine runs wasn't handed in: run ${run.form.tool.backlog}, not this file`,
    );
  const r = m.moveToHub(config, { releases: await releases(config), env, now: nowMs() });
  if ("refused" in r) throw new fmt.BacklogError(`not moved: ${r.refused}`);
  if ("already" in r) return console.log("backlog: already on the hub");
  const { items, archived, topics } = r.moved;
  console.log(
    `backlog: moved to the hub (${items} items, ${archived} archived, ${topics} topics); the git files stay, frozen`,
  );
  for (const machine of r.unchecked)
    console.log(
      `not checked: ${machine} (an older release there reads the frozen copy until it is on this release)`,
    );
}

/** The commands only a caller's word completes, with what each needs of other areas. */
const JOINED = {
  "to-store": "how the plans move",
  unblock: "the states of what is waited for",
  "ci-file": "what becomes of CI's findings",
};

/** One word's run: its positional words and options, its command line, and what the command was given. */
interface Words {
  pos: string[];
  opts: Opts;
  argv: string[];
  loaded: QueueLoaded;
  given: Given;
}

const print = (lines: string[]): void => {
  for (const line of lines) console.log(line);
};

const six = (run: BacklogRun, { argv, loaded }: Words): void => print(runSix(run, argv, loaded));

/** A word a caller completes, run without it: refused. */
const alone = (run: BacklogRun, { argv: [cmd = ""] }: Words): never => {
  throw new fmt.BacklogError(
    `${cmd} needs ${JOINED[cmd as keyof typeof JOINED]}, which wasn't handed in: run ${run.form.tool.backlog}, not this file`,
  );
};

const items = () => import("./command-items.ts");

/** The backlog's own words. */
const WORDS: Record<string, (run: BacklogRun, w: Words) => void | Promise<void>> = {
  list: async (run, { opts }) => (await items()).list(run, opts),
  show: async (run, { pos }) => (await items()).show(run, ids(run, pos)[0] as string),
  path: (run) =>
    print([
      onHubNow(run, { fetch: true }) ? `the hub (${storeNameOf(run.config)})` : run.file,
      run.inboxFile,
    ]),
  inbox: async (run, { pos: [sub, ...args], opts, argv }) => {
    // The move only when the command line's second word names it, not one after an option.
    if (sub === "to-repo" && argv[1] === "to-repo")
      return (await import("./moves/backlog-moves.ts")).inboxToRepo(run, args);
    return (await import("./inbox/backlog-inbox.ts")).inboxCommand(run, sub, args, opts);
  },
  ingest: async (run) => (await import("./inbox/backlog-ingest.ts")).ingestCommand(run),
  similar: async (run, { pos, opts }) =>
    (await import("./inbox/backlog-ingest.ts")).similarCommand(run, pos, opts),
  ...Object.fromEntries([...SIX].map((word) => [word, six])),
  reopen: async (run, { pos, opts }) => print((await items()).reopen(run, pos, opts)),
  "hotfix-landed": async (run, { pos }) => (await items()).hotfixLanded(run, pos),
  refresh: async (run, { opts }) => (await items()).refresh(run, opts),
  commit: async (run, { pos }) => (await items()).commit(run, pos),
  archive: async (run, { pos }) => (await items()).archive(run, pos),
  doctor: async (run, { opts }) => (await import("./doctor.ts")).doctor(run, !!opts.fix),
  prd: async (run, { pos, opts }) => (await import("./command-topics.ts")).prd(run, pos, opts),
  "to-hub": (run, { opts, given }) => toHub(run, opts, given.releases),
  "to-store": alone,
  unblock: alone,
  "ci-file": alone,
};

/** What a caller's word CMD is run with. */
async function wordRun(run: BacklogRun, cmd: string, { pos, opts, given }: Words): Promise<WordRun> {
  const { isTopic, checkTopic } = await import("./topics.ts");
  return {
    config: run.config,
    here: run.here,
    main: run.mainCheckout,
    pos,
    opts,
    usage: usageLines(cmd, given.usage),
    isTopic,
    checkTopic,
    storeMove: async () => (await import("./moves/backlog-moves.ts")).storeMove(run),
    unblocking: async () => (await import("./unblock.ts")).unblocking(run),
    trunkFiling: async () => (await import("./trunk-filing.ts")).trunkFiling(run),
  };
}

/** The command line of GIVEN on RUN. */
async function runWords(run: BacklogRun, given: Given): Promise<void> {
  const { argv, usage, words = {} } = given;
  const [cmd, ...rest] = argv;
  const tool = run.form.tool.backlog;
  // Help goes before parseArgs, which would take `--help` for an option needing a value.
  if (cmd === undefined || HELP.includes(cmd))
    return printUsage(tool, HELP.includes(rest[0] ?? "") ? "" : rest[0], usage);
  if (rest.includes("--help") || rest.includes("-h")) return printUsage(tool, cmd, usage);
  if (FLAGS[cmd]) refuseUnknownFlags(cmd, rest);
  const { pos, opts } = parseArgs(rest);
  // Only a claim reads main's log for commits naming its items (RISA-1734).
  const loaded = { landed: cmd === "claim" ? (await import("./landed-names.ts")).landedNames : null };
  // On the hub every other command files the queue first.
  if (!SIX.has(cmd)) fileWaiting(run, loaded);
  const w: Words = { pos, opts, argv, loaded, given };
  if (Object.hasOwn(words, cmd)) return words[cmd]?.(await wordRun(run, cmd, w));
  const word = Object.hasOwn(WORDS, cmd) ? WORDS[cmd] : undefined;
  if (!word) throw new fmt.BacklogError(`unknown command "${cmd}" (${tool} help lists them)`);
  return word(run, w);
}

/** The commands that fetch the store for a reason of their own: they check the frozen files too. */
const DRIFT = ["prd", "ingest", "doctor"];

/** One run of `risa backlog`, as GIVEN. The caller sends the notices, then calls `end`. */
export async function runBacklog(given: Given): Promise<Ran> {
  const { config, argv, env, here, planned, areas, waitRefusal, orderItems, offering } = given;
  const checkDrift = planningStore(config.config) !== null && DRIFT.includes(argv[0] ?? "");
  const open = opening(config, { env, here, checkDrift, planned, areas, waitRefusal, orderItems, offering });
  const run = open.run();
  let failed: { e: unknown } | null = null;
  try {
    await runWords(run, given);
  } catch (e) {
    failed = { e };
  } finally {
    open.close();
  }
  return {
    notices: run.notices,
    end: () => {
      if (!failed) return;
      const { e } = failed;
      const failure = failureOf(e, config);
      if (!failure) {
        if (e && typeof e === "object" && "stderr" in e && e.stderr) console.error(String(e.stderr));
        throw e;
      }
      for (const line of failure.lines) console.error(line);
      process.exit(failure.code);
    },
  };
}
