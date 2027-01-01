#!/usr/bin/env node
// What `risa backlog` runs (RISA-4799), and what every other program runs for it: each command
// goes to the area that has it. The backlog's own command runs its words, handed what it can't
// know: which topics have a plan in the store, the repo's areas, what the machines offer, and which release each machine runs. The words of other
// areas are added here: `plans` (planning's), `prefs` (agent roles') and `memory` (providers'),
// `to-store`, half the backlog's and half planning's (backlog-moves.ts), `unblock`, whose states
// dispatch gathers (backlog-unblock.ts), and `ci-file` (testing's); each is run once the backlog's
// waiting entries are filed. What the backlog says must be told is sent from here. The usage of the first three is below; the rest is
// backlog/backlog.mjs's.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { runBacklog } from "../../backlog/door.ts";
import { loadConfigOrExit } from "../config/config.ts";
import { areasIn } from "../context-map.ts";
import { PLAN_KINDS, storeTopics } from "../planning/door.ts";
import type { WordRun } from "../../backlog/door.ts";

const require = createRequire(import.meta.url);

const USAGE = `
  backlog plans pull <topic> [--dir D]   the store's copies into D (default: this worktree);
                                           refuses over a copy that differs from its base; --new:
                                           a topic in neither the store nor the repo gets an empty base
                                           (a fixes-* one an unsaved plan skeleton);
                                           --keep: a copy that differs stays, an unsaved edit over the store's
  backlog plans save <topic> [-m M|--message M] [--dir D] [--drop]   the changed files, one store commit;
                                           refuses when the store's copy changed since the pull, or when
                                           a heading of the store's copies is in none of the files after
                                           it (a dropped section; --drop: meant to go)
  backlog plans status <topic> [--dir D]   saved, unsaved: <kinds> (exit 1) or in the repo
  backlog plans show <topic> <prd|plan|history> [--ref R]   the text (exit 1: missing)
  backlog prefs pull [--dir D]   the store's copy into D's paths.preferences, excluded from git;
                                           refuses over an unsaved copy; the repo home: nothing
  backlog prefs save [-m M|--message M] [--dir D]   the changed copy, one store commit; refuses when
                                           the store's copy changed since the pull; the repo home:
                                           commit it on the branch. Either refuses an order (a bullet at
                                           the left edge) that doesn't end in what carries it:
                                           [risa: <item id>], [code: <file>] or [code: risa:<file>],
                                           [agents only: <why>]; and a new or changed one whose item or
                                           file isn't there, or whose item waits in a topic on hold
  backlog prefs show [--dir D]   the doc by its home: the store's, else D's file (exit 1: none)
  backlog memory sync [--config-dir D] [--when start|end] [--quiet]   both ways under a lock: the
                                           store's file in one commit, then the local files, then
                                           the base; --when (session.sh): no store read when the
                                           files match the base (start: and it was read under ten
                                           minutes ago); --quiet prints only a failure
  backlog memory status [--config-dir D]   what a sync would do, and the conflict copies open
  backlog memory retire [--config-dir D] [--undo]   retires the project's auto memory for every
                                           machine (loops/providers/memory-retire.ts): a full sync, then
                                           the marker in the store; --undo turns it back; exit 2:
                                           refused, nothing written
  backlog memory notice   the backlog prompt's line (entries to move, or late ones) or nothing; exit 0
`;

/** USAGE by command: its line and those that carry it on. */
const usage = USAGE.trim()
  .split(/\n(?= {2}backlog )/)
  .map((entry, i) => `${i ? "" : "  "}${entry}`.split("\n"));

/** A command line that is wrong, or an act refused: the line to print and the exit code. */
class Refused extends Error {
  code: number;
  constructor(message: string, code = 1) {
    super(message);
    this.code = code;
  }
}

/** The errors an owner refuses with, their message the line to print. */
const REFUSALS = ["PlanError", "PrefsError", "MemoryError"];

/** WORD with its refusals printed as the backlog's own are. Any other error is the command's to map. */
const word = (run: (w: WordRun) => void | Promise<void>) => async (w: WordRun) => {
  try {
    await run(w);
  } catch (e) {
    if (!(e instanceof Refused) && !(e instanceof Error && REFUSALS.includes(e.name))) throw e;
    console.error(`backlog: ${e.message}`);
    process.exitCode = e instanceof Refused ? e.code : 1;
  }
};

const git = (dir: string, ...args: string[]) =>
  execFileSync("git", ["-C", dir, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 120_000,
  }).trim();

/** `--dir`, else the checkout the command runs in. */
const dirOf = ({ opts, here }: WordRun) =>
  resolve((opts.dir as string | undefined) ?? git(here, "rev-parse", "--show-toplevel"));

/** `-m M` (a short flag the parse leaves in the positions, taken out of them), as `--message M`. */
function messageOf({ pos, opts }: WordRun): string | undefined {
  const m = pos.indexOf("-m");
  return (m >= 0 ? pos.splice(m, 2)[1] : opts.message) as string | undefined;
}

/** An owner's answer printed, and its exit code; a text's lines go to stderr, beside it. */
function print(r: { code: number; lines: string[]; text?: string | null }): void {
  if (typeof r.text === "string") process.stdout.write(r.text);
  for (const line of r.lines) ("text" in r ? console.error : console.log)(line);
  if (r.code) process.exitCode = r.code;
}

const PLANS = ["pull", "save", "status", "show"];
const SHOW_KINDS: readonly string[] = PLAN_KINDS;

/**
 * `plans show`'s kind: one that isn't a plan's is a usage error, and a plan's kind where the topic
 * goes, with a topic-shaped kind, says the two look swapped.
 */
function checkKind({ isTopic }: WordRun, topic: string, kind: string | undefined): void {
  if (SHOW_KINDS.includes(kind ?? "")) return;
  const shape = `show <topic> <${SHOW_KINDS.join("|")}>`;
  if (SHOW_KINDS.includes(topic) && isTopic(kind))
    throw new Refused(
      `plans ${shape}: "${topic} ${kind}" looks swapped (try plans show ${kind} ${topic})`,
      2,
    );
  throw new Refused(`plans ${shape}: "${kind ?? ""}" isn't one of ${SHOW_KINDS.join(", ")}`, 2);
}

/** `plans pull|save|status|show`: a topic's plan, by its home. */
async function plans(w: WordRun): Promise<void> {
  const { config, pos, opts } = w;
  const message = messageOf(w);
  const [sub = "", topic = "", kind] = pos;
  if (!PLANS.includes(sub)) {
    console.error(
      pos[0] === undefined ? "backlog: plans needs a command:" : `backlog: unknown plans command "${sub}":`,
    );
    for (const line of w.usage) console.error(line);
    process.exitCode = 2;
    return;
  }
  if (sub === "show") checkKind(w, topic, kind);
  w.checkTopic(topic);
  const { copyStatus, pullPlan, savePlan, showPlan } = await import("../planning/door.ts");
  const dir = dirOf(w);
  if (sub === "show") {
    const r = showPlan(config, w.main, topic, kind as string, { ref: opts.ref as string | undefined });
    // A show that finds no text exits 1 and says so, never silently 0.
    return print(
      r.text || r.code ? r : { ...r, code: 1, lines: [...r.lines, `no ${kind} text for ${topic}`] },
    );
  }
  // A `--dir` that isn't a git work tree: one line, not git's stack (RISA-2140).
  if (!existsSync(dir)) throw new Refused(`--dir ${dir} doesn't exist`);
  let inside = "";
  try {
    inside = git(dir, "rev-parse", "--is-inside-work-tree");
  } catch {
    // fallback: git refuses a folder outside any work tree; said below
  }
  if (inside !== "true")
    throw new Refused(
      `--dir ${dir} is not a git work tree (git init it first, or read the plan from the topic's worktree)`,
    );
  if (sub === "pull")
    return print(pullPlan(config, topic, dir, { fresh: Boolean(opts.new), keep: Boolean(opts.keep) }));
  if (sub === "save") return print(savePlan(config, topic, dir, message, { drop: Boolean(opts.drop) }));
  print(copyStatus(config, topic, dir));
}

/** `prefs pull|save|show`: the preferences, by their home. */
async function prefs(w: WordRun): Promise<void> {
  const { pullPrefs, savePrefs, showPrefs } = await import("../roles/door.ts");
  const message = messageOf(w);
  const [sub] = w.pos;
  const dir = dirOf(w);
  if (sub === "pull") return print(pullPrefs(w.config, dir));
  if (sub === "save") {
    const { markKnown } = await import("./order-facts.ts");
    return print(savePrefs(w.config, dir, message, { known: markKnown(dir) }));
  }
  if (sub === "show") return print(showPrefs(w.config, dir));
  throw new Refused(`unknown prefs command "${sub ?? ""}" (pull, save, show)`);
}

/** `memory sync|status|retire|notice`: the project's Claude memory through its store. */
async function memory({ config, main, pos, opts }: WordRun): Promise<void> {
  const own = await import("../providers/door.ts");
  const roles = await import("../roles/door.ts");
  /** Retiring asks whether the preferences are in the store: they take what the memory held. */
  const prefsHome = (o: { fetch?: boolean }) => roles.prefsHome(config, o);
  const [sub] = pos;
  const how = opts["config-dir"] ? { configDir: resolve(opts["config-dir"] as string) } : {};
  const when = opts.when;
  if (when !== undefined && when !== "start" && when !== "end")
    throw new Refused(`--when takes start or end, not "${when}"`);
  if (sub === "notice") {
    const line = own.memoryNotice(config, { prefsHome });
    if (line) console.log(line);
    return;
  }
  if (sub === "retire") {
    const done = opts.undo
      ? own.restoreMemory(config)
      : own.retireMemory(config, main, { ...how, prefsHome });
    for (const line of done.lines) (done.status === "refused" ? console.error : console.log)(line);
    if (done.status === "refused") process.exitCode = 2;
    return;
  }
  if (sub !== "sync" && sub !== "status")
    throw new Refused(`unknown memory command "${sub ?? ""}" (sync, status, retire, notice)`);
  const r =
    sub === "sync"
      ? own.syncMemory(config, main, { ...how, ...(when ? { when: when as "start" | "end" } : {}) })
      : own.memoryStatus(config, main, how);
  // A skipped sync (busy) is the one line --quiet still prints.
  if (opts.quiet && r.status !== "busy") return;
  for (const line of r.lines) console.log(line);
}

/** Why nothing can wait on WAITS: an ask that is a report is never answered (RISA-3215), or the asks can't be read to tell. */
function waitRefusal(main: string, waits: string): string | null {
  if (!/^a\d+$/i.test(waits)) return null;
  // The door inside this one check: every `risa backlog` call loads this file.
  const { asksDirOf, getAsk } = require("../attention/door.ts") as typeof import("../attention/door.ts");
  try {
    return getAsk(asksDirOf(main), waits.toLowerCase())?.kind === "report"
      ? "it is a report, which is never answered: file the call as a question and wait on that"
      : null;
  } catch (e) {
    const why = (e instanceof Error ? e.message : String(e)).split("\n")[0];
    return `the asks can't be read to see whether it is a question (${why}): run this again once they can`;
  }
}

/** The one-time moves' joins: loaded only for them. */
const moves = () => import("./backlog-moves.ts");

// A broken config stops here, under the command's name: the parsers would name this file.
const config = loadConfigOrExit("backlog");
const ran = await runBacklog({
  config,
  argv: process.argv.slice(2),
  env: process.env,
  here: process.cwd(),
  planned: storeTopics,
  areas: areasIn,
  waitRefusal,
  // Loaded only where an item meets a hold: every `risa backlog` call loads this file.
  orderItems: (at) => (require("./order-facts.ts") as typeof import("./order-facts.ts")).orderItems(at),
  offering: (at) =>
    (require("./project-machines.ts") as typeof import("./project-machines.ts")).offeringPort(at),
  words: {
    plans: word(plans),
    prefs: word(prefs),
    memory: word(memory),
    "to-store": word(async (w) => (await moves()).toStore(w)),
    unblock: async (w) => (await import("./backlog-unblock.ts")).unblock(w),
    // The door inside this word alone: every `risa backlog` call loads this file.
    "ci-file": async (w) => (await (await import("../testing/door.ts")).ciFiling()).ciFile(w),
  },
  releases: async (config) => (await moves()).releases(config),
  usage,
});
if (ran.notices.length) (await import("./backlog-notices.ts")).sendNotices(ran.notices);
ran.end();
