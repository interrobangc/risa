// The entry of `risa backlog` (RISA-3903): backlog.mjs, the door, loads this module after its
// ts hook and calls runBacklog once per run. It loads the config and the modules a setting or
// the command needs, builds the run (backlog-context.ts newRun), checks the arguments, files
// the queue first on the hub, runs the command (each command's module loaded only when it
// runs) and maps an error to its exit code: hub faults 69, a look-alike 3, usage 2, the
// backlog's and the store's refusals 1. The usage is backlog.mjs's header comment. What other
// areas have, its caller hands in (Given): the topics with a plan, and words of its own.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as fmt from "./items.ts";
import { LookAlikeStop, lookAlikeLine } from "./inbox/inbox-edit.ts";
import {
  inboxStore,
  backlogIds,
  loadConfigOrExit,
  planningStore,
  storeNameOf,
  toolCmd,
} from "../loops/config/config.ts";
import { SIX, UsageError, newRun } from "./backlog-context.ts";
import { HUB_EXIT, hubErrorLine, ids, onHubNow, parseArgs } from "./backlog-store-io.ts";
import { write } from "./backlog-store-commit.ts";
import type { BacklogRun, Handed, Loaded } from "./backlog-context.ts";
import type { Opts } from "./backlog-filing.ts";
import type { StoreMove } from "./moves/backlog-moves.ts";
import type { Releases } from "./moves/backlog-to-hub.ts";
import type { QueueLoaded } from "./backlog-filing-queue.ts";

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
}

/** What the command's caller hands in. */
export interface Given extends Partial<Handed> {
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
function printUsage(cmd: string | undefined, added?: string[][]): void {
  const own = cmd ? usageLines(cmd, added) : [];
  const lines = own.length ? own : usageLines(undefined, added);
  console.log(`usage: ${toolCmd.backlog} <command> … (${toolCmd.backlog} <command> --help: just its lines)`);
  for (const line of lines) console.log(line);
}

const HELP = ["help", "--help", "-h"];

/** The flags each checked command takes: any other is a usage error, never dropped (RISA-1377). */
const FLAGS: Record<string, string[]> = {
  add: ["prd", "status", "note", "details", "notify", "anyway"],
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

// ---- the commands the entry runs itself -----------------------------------

/**
 * `to-hub [--refreeze]` (backlog-to-hub.ts): the move, or the frozen files' hashes again.
 * Refused: one line, exit 1.
 */
async function toHub(run: BacklogRun, opts: Opts, releases: Given["releases"]): Promise<void> {
  const m = await import("./moves/backlog-to-hub.ts");
  const { config, nowMs } = run;
  if (opts.refreeze) {
    const r = m.refreeze(config, { now: nowMs() });
    if ("refused" in r) throw new fmt.BacklogError(`not refrozen: ${r.refused}`);
    return console.log(
      r.frozen
        ? `backlog: frozen again at ${r.frozen.slice(0, 7)}`
        : "backlog: the switch file already holds the frozen files' hashes",
    );
  }
  if (!releases)
    throw new fmt.BacklogError(
      `which release each machine runs wasn't handed in: run ${toolCmd.backlog}, not this file`,
    );
  const r = m.moveToHub(config, { releases: await releases(config), now: nowMs() });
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

/** `archive [B-n…]`: landed, staging, live and dropped items (with ids only those) to the archive. */
async function archive(run: BacklogRun, pos: string[]): Promise<void> {
  const reading = await import("./backlog-read.ts");
  const wanted = pos.length ? ids(run, pos) : [];
  const moved = write(
    run,
    "archive",
    (items: { id: string }[]) => ({
      ids: items.map((i) => i.id),
      text: `archive ${items.length} finished item${items.length === 1 ? "" : "s"}`,
    }),
    (b, c) => reading.archiveFinished(run, b, c, wanted),
  );
  console.log(
    moved.length
      ? `archived ${moved.length} to ${run.ARCHIVE_NAME}: ${moved.map((i) => i.id).join(", ")}`
      : "nothing to archive",
  );
}

/** One of the six: on the hub through the filing queue, else written here. */
async function sixCommand(
  run: BacklogRun,
  cmd: string,
  rest: string[],
  pos: string[],
  opts: Opts,
  loaded: QueueLoaded,
): Promise<void> {
  const { six } = await import("./backlog-filing.ts");
  const queue = run.PLANNING ? await import("./backlog-filing-queue.ts") : null;
  // On the hub these six go through the filing queue, hub up or down.
  if (queue && onHubNow(run)) return queue.queueCommand(run, [cmd, ...rest], loaded);
  if (!queue) return void six(run, cmd, pos, opts, console.log, loaded.landed);
  try {
    six(run, cmd, pos, opts, console.log, loaded.landed);
  } catch (e) {
    // RISA-1918: this clone hadn't fetched the switch; the write found it (on the tip, or
    // in the clone after a read fetched it) and stopped before any hub call. Queued, hub
    // up or down, so a stored write whose answer is lost is filed once.
    if ((e as { name?: unknown } | null)?.name === "SwitchFound") {
      run.movedSeen = true;
      run.hubTexts = null;
      return queue.queueCommand(run, [cmd, ...rest], loaded);
    }
    // RISA-1900: a read inside the command found the switch with the hub down. Queued as
    // the queue path would, the hub not tried again for the quiet period.
    if ((e as { name?: unknown } | null)?.name !== "HubDown" || !onHubNow(run)) throw e;
    (run.queueing as NonNullable<BacklogRun["queueing"]>).downMark(run.QUEUE_DIR, run.nowMs());
    return queue.queueCommand(run, [cmd, ...rest], loaded);
  }
}

/** The command line ARGV (the command first) run on RUN. */
async function main(run: BacklogRun, argv: string[], loaded: QueueLoaded, given: Given): Promise<void> {
  const { config, file, inboxFile } = run;
  const [cmd, ...rest] = argv;
  // Help goes before parseArgs, which would take `--help` for an option needing a value.
  if (cmd === undefined || HELP.includes(cmd))
    return printUsage(HELP.includes(rest[0] ?? "") ? "" : rest[0], given.usage);
  if (rest.includes("--help") || rest.includes("-h")) return printUsage(cmd, given.usage);
  if (FLAGS[cmd]) refuseUnknownFlags(cmd, rest);
  const { pos, opts } = parseArgs(rest);
  // On the hub every other command files the queue first.
  if (run.queueing && !SIX.has(cmd)) (await import("./backlog-filing-queue.ts")).fileWaiting(run, loaded);
  const word = given.words && Object.hasOwn(given.words, cmd) ? given.words[cmd] : undefined;
  if (word) {
    const { isTopic, checkTopic } = await import("./topics.ts");
    return word({
      config,
      here: run.here,
      main: run.mainCheckout,
      pos,
      opts,
      usage: usageLines(cmd, given.usage),
      isTopic,
      checkTopic,
      storeMove: async () => (await import("./moves/backlog-moves.ts")).storeMove(run),
    });
  }
  switch (cmd) {
    case "list":
      return (await import("./backlog-read.ts")).list(run, opts);
    case "show":
      return (await import("./backlog-read.ts")).show(run, ids(run, pos)[0] as string);
    case "path":
      if (onHubNow(run, { fetch: true }))
        return console.log(`the hub (${storeNameOf(config)})\n${inboxFile}`);
      return console.log(`${file}\n${inboxFile}`);
    case "inbox": {
      const [sub, ...args] = pos;
      // The move's module only when the command line's second word names it (as before the split).
      if (sub === "to-repo" && argv[1] === "to-repo")
        return (await import("./moves/backlog-moves.ts")).inboxToRepo(run, args);
      return (await import("./inbox/backlog-inbox.ts")).inboxCommand(run, sub, args, opts);
    }
    case "ingest":
      return (await import("./inbox/backlog-ingest.ts")).ingestCommand(run);
    case "similar":
      return (await import("./inbox/backlog-ingest.ts")).similarCommand(run, pos, opts);
    case "add":
    case "set":
    case "note":
    case "claim":
    case "release":
    case "done":
      return sixCommand(run, cmd, rest, pos, opts, loaded);
    case "reopen":
      return (await import("./backlog-filing.ts")).reopen(run, pos, opts);
    case "hotfix-landed":
      return (await import("./backlog-filing.ts")).hotfixLanded(run, pos);
    case "refresh":
      return (await import("./backlog-filing.ts")).refresh(run, opts);
    case "commit":
      return (await import("./backlog-filing.ts")).commit(run, pos);
    case "ci-file":
      return (await import("./backlog-ci-file.ts")).ciFile(run, opts);
    case "doctor":
      return (await import("./backlog-read.ts")).doctor(run, !!opts.fix);
    case "to-store":
      throw new fmt.BacklogError(
        `to-store moves the plans too, and how wasn't handed in: run ${toolCmd.backlog}, not this file`,
      );
    case "to-hub":
      return toHub(run, opts, given.releases);
    case "prd":
      return (await import("./backlog-topics.ts")).prd(run, pos, opts);
    case "unblock":
      return (await import("./backlog-unblock.ts")).unblock(run, opts);
    case "archive":
      return archive(run, pos);
    default:
      throw new fmt.BacklogError(`unknown command "${cmd}" (${toolCmd.backlog} help lists them)`);
  }
}

/** The error E of a run on CONFIG to its exit code and its lines on stderr; any other rethrown. */
function exitFor(e: unknown, config: BacklogRun["config"], store: Loaded["store"]): never {
  const hubLine = hubErrorLine(e, config);
  if (hubLine) {
    console.error(hubLine);
    process.exit(HUB_EXIT);
  }
  if (e instanceof LookAlikeStop) {
    console.error("backlog: this looks like what's already filed or in the inbox; nothing was added:");
    for (const m of e.matches) console.error(`  ${lookAlikeLine(m)}`);
    console.error(
      `Note the existing item (${toolCmd.backlog} note ${backlogIds(config).prefix}<n> …), or rerun with --anyway.`,
    );
    process.exit(3);
  }
  if (e instanceof UsageError) {
    console.error(`backlog: ${e.message}`);
    process.exit(2);
  }
  if (e instanceof fmt.BacklogError || (store && e instanceof store.StoreError)) {
    console.error(`backlog: ${(e as Error).message}`);
    process.exit(1);
  }
  if (e && typeof e === "object" && "stderr" in e && e.stderr) console.error(String(e.stderr));
  throw e;
}

/** What a run of CMD needs, on the loaded config: its modules and its context. */
async function openRun(
  cmd: string | undefined,
  { config, path: configFile }: NonNullable<ReturnType<typeof loadConfigOrExit>>,
  { planned, areas }: Partial<Handed>,
): Promise<{ run: BacklogRun; queueLoaded: QueueLoaded; store: Loaded["store"]; home: Loaded["home"] }> {
  // Loaded only with a store: a trunk-only project loads nothing more than before.
  const store = inboxStore(config)
    ? {
        ...(await import("./inbox/inbox-commands.ts")),
        ...(await import("../loops/store/private-store-read.ts")),
        ...(await import("../loops/store/private-store-write.ts")),
      }
    : null;
  /** With `inbox.planning` (the store files the backlog and archive are). */
  const planning = planningStore(config) !== null;
  // Loaded only for the commands that fetch the store for a reason of their own (prd list
  // --fetch, ingest, doctor): on a moved project they check the frozen files.
  const frozen =
    planning && ["prd", "ingest", "doctor"].includes(cmd ?? "")
      ? { ...(await import("./backlog-frozen.ts")), send: (await import("../loops/asks/message.ts")).send }
      : null;
  const loaded: Loaded = {
    store,
    home: planning ? await import("./backlog-home.ts") : null,
    queueing: planning ? await import("./backlog-queue.ts") : null,
    frozen,
  };
  // A new context per run: the in-process tests evaluate the door afresh while this module stays loaded.
  const run = newRun(config, process.env, { configFile, loaded, planned, areas });
  const queueLoaded: QueueLoaded = {
    // The message sender, to tell refused entries: loaded only when the queue holds an entry.
    send:
      loaded.queueing && loaded.queueing.hasEntries(run.QUEUE_DIR)
        ? (await import("../loops/asks/message.ts")).send
        : null,
    // Only a claim reads main's log for commits naming its items (RISA-1734).
    landed: cmd === "claim" ? (await import("./landed-names.ts")).landedNames : null,
  };
  return { run, queueLoaded, store, home: loaded.home };
}

/** One run of `risa backlog`, on process.argv, the environment, the folder it runs in and what its caller hands in. */
export async function runBacklog(given: Given = {}): Promise<void> {
  const argv = process.argv.slice(2);
  // A config that doesn't load has exited (2) inside.
  const loadedConfig = loadConfigOrExit("backlog");
  const { config } = loadedConfig;
  const { run, queueLoaded, store, home } = await openRun(argv[0], loadedConfig, given);
  // The command's backlog reads and writes on the hub run in this process, on one connection
  // (RISA-4475); to-hub's move keeps hubCall. The URL is looked up at the first call.
  const held = home ? (await import("../loops/store/hub-worker.ts")).heldHub() : null;
  if (home && held) {
    let call: BacklogRun["hub"];
    run.hub = (op, args) => (call ??= home.hubOf(config, process.env, undefined, held.call))(op, args);
  }
  let failed: { e: unknown } | null = null;
  try {
    await main(run, argv, queueLoaded, given);
  } catch (e) {
    failed = { e };
  }
  // Before exitFor, which ends the process.
  held?.drop();
  if (failed) exitFor(failed.e, config, store);
}

/** A project's config and the file it is from, as loadConfig gives them. */
export type LoadedConfig = NonNullable<ReturnType<typeof loadConfigOrExit>>;
type Hub = NonNullable<BacklogRun["hub"]>;

/**
 * The backlog for a caller in its own process, on the config it hands in and the folder it runs
 * in: each `on(cmd, fn)` is FN on a run of its own (what CMD loads, the queue filed first),
 * as the command's own process would be. The hub calls share one connection, which `drop` ends.
 */
async function inProcess(config: LoadedConfig, handed: Handed) {
  let held: { call: Hub; drop(): void } | null = null;
  return {
    async on<T>(cmd: string, fn: (run: BacklogRun) => T | Promise<T>): Promise<T> {
      const { run, queueLoaded, home } = await openRun(cmd, config, handed);
      if (home) {
        const { call: hubCall } = (held ??= (await import("../loops/store/hub-worker.ts")).heldHub());
        let call: BacklogRun["hub"];
        run.hub = (op, args) =>
          (call ??= home.hubOf(config.config, process.env, undefined, hubCall))(op, args);
      }
      (await import("./backlog-filing-queue.ts")).fileWaiting(run, queueLoaded);
      return fn(run);
    },
    drop: () => held?.drop(),
  };
}

/** `prd list --json`'s rows: the store's plans listed from the copy last fetched (RISA-4593). */
const rowsIn = async (run: BacklogRun) =>
  (await import("./backlog-topics.ts")).listRows(run, { fetchPlans: false }).rows;

/**
 * `prd list --json`'s rows by CONFIG for a caller in its own process (status, RISA-4483). Throws where the command would exit.
 */
export async function prdRows(config: LoadedConfig, handed: Handed) {
  const backlog = await inProcess(config, handed);
  try {
    return await backlog.on("prd", rowsIn);
  } finally {
    backlog.drop();
  }
}

/**
 * The close-out's backlog for rm's checks in their own process (commands/rm-checks.ts, RISA-4577):
 * the registry's rows, `prd sweep`'s write (the ids swept) and a topic's items with their statuses
 * from git. Each throws the command's own line where it would exit; `drop` ends the hub
 * connection they share.
 */
export async function closeOut(config: LoadedConfig, handed: Handed) {
  const backlog = await inProcess(config, handed);
  const on = async <T>(cmd: string, fn: (run: BacklogRun) => T | Promise<T>): Promise<T> => {
    try {
      return await backlog.on(cmd, fn);
    } catch (e) {
      const line = hubErrorLine(e, config.config) ?? `backlog: ${e instanceof Error ? e.message : e}`;
      throw new Error(line, { cause: e });
    }
  };
  return {
    rows: () => on("prd", rowsIn),
    sweep: (topic: string): Promise<string[]> =>
      on("prd", async (run) => (await import("./backlog-topics.ts")).sweep(run, topic)),
    items: (topic: string) =>
      on("list", async (run) =>
        (await import("./backlog-read.ts"))
          .listedItems(run, { all: true, prd: topic })
          .map(({ id, status }) => ({ id, status })),
      ),
    drop: backlog.drop,
  };
}
