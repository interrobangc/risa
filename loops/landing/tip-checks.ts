// The checks of a branch's tip that no CI tier makes, as a phase of the landing (phase-result.ts):
//
//   context   the context map (docs/context-map.json) is docs to the tiers, the tooling tests and a
//             carried CI verdict, so a landing that changes it runs the context check, then the map's
//             format check, on the tip: it is what catches a bad merge of the map (RISA-2444, RISA-2449).
//   tooling   at tier none in the landing queue, a change check-plan's quick mode calls tooling runs the
//             project's tooling tests (commands.toolingTests, else its check) on the tip, under a check
//             lease (RISA-1585), unless a passing run of them is recorded for it. A tip that lacks the
//             trunk answers `sync` first, so the tests run on the landing's merge (RISA-2813).
//
// tip-acts.ts asks both in its own process.
//
// A go names `checkline`, the landing report's line, when something was checked or read.
import { spawn, spawnSync } from "node:child_process";
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, rmSync } from "node:fs";
import { constants, tmpdir } from "node:os";
import { join } from "node:path";

import { checkPlanFor, isDocsFile } from "../check-plan.ts";
import { MAP_PATH, configPath, loadConfig, sharedNames } from "../config/config.ts";
import { runLogIn } from "../shared/run-log-path.ts";
import { type Cause, type PhaseResult } from "./phase-result.ts";
import { gitIn, trimmed } from "./phase-run.ts";
import { appendEvent } from "./run-log.ts";

const LOOPS = join(import.meta.dirname, "..");
const short = (sha: string) => sha.slice(0, 7);
const refuse = (why: string, exit = 1, cause: Cause = "ci"): PhaseResult => ({
  outcome: "refuse",
  cause,
  why,
  exit,
});
const checked = (checkline: string): PhaseResult => ({ outcome: "go", values: { checkline } });

type Ran = { ok: boolean; out: string };

/** What the context gate reads, each where it is first needed. */
export type ContextFacts = {
  branch: string;
  tip: string;
  worktree: string;
  /** whether the tip holds the map's reader: Risa's own repo does */
  hasReader: boolean;
  /** the worktree is there, at the tip and clean */
  ready(): boolean;
  check(): Ran;
  /** the map's format check; null on a tip cut before there was one */
  format(): Ran | null;
  say(line: string): void;
  warn(text: string): void;
};

/** The context gate of a branch that changes the map. */
export function contextGate(f: ContextFacts): PhaseResult {
  if (!f.hasReader) return { outcome: "go" };
  const at = short(f.tip);
  if (!f.ready())
    return refuse(
      `${f.branch} changes ${MAP_PATH}, whose context check runs in its worktree at its tip, and ${f.worktree} isn't there, at ${at} and clean: nothing landed`,
    );
  const read = f.check();
  if (!read.ok) {
    f.warn(read.out);
    return refuse(`${f.branch}'s ${MAP_PATH} fails the context check on ${at}: nothing landed`, 5);
  }
  const format = f.format();
  if (format && !format.ok) {
    f.warn(format.out);
    return refuse(`${f.branch}'s ${MAP_PATH} fails the format check on ${at}: nothing landed`, 5);
  }
  const line = `context check passed on ${at} (${read.out})${format ? "; format ok" : ""}`;
  f.say(`check: ${line}`);
  return checked(line);
}

/** What a recorded check is judged by, each read only when the ones before leave it open. */
export type RecordFacts = {
  tip: string;
  /** whether COMMIT's tree is the tip's: an amended commit, or the same work committed again */
  sameTree(commit: string): boolean;
  holdsTrunk(): boolean;
  isTrunk(commit: string): boolean;
  /** a merge on the tip's own line since the trunk; null when git can't say, and the record doesn't count */
  mergedSince(): boolean | null;
};

/**
 * What the worktree's check record (`<tip> full|quick <base> …`, which `check` writes) says of
 * the tip: a passing check to read in place of a run (`read`, RISA-1980), one narrowed past its
 * cap (`capped`, RISA-2174: it left tests to a CI that tier none never runs), or nothing. A full
 * check counts on the tip's tree, whichever commit it ran on (RISA-4624); a quick one only on the
 * tip itself, holding the trunk with no merge since, its diff begun at that trunk: check-hook.sh
 * moves a quick base to the last merge, so the record's base alone doesn't say what it tested.
 */
export function checkRecord(line: string, f: RecordFacts): { mode: string; says: "read" | "capped" } | null {
  const [tip = "", mode = "", base = "", rest = ""] = line.trim().split(/\s+/);
  if (!tip || !(tip === f.tip || (mode === "full" && f.sameTree(tip)))) return null;
  if (base === "--capped" || (mode === "quick" && rest.startsWith("--capped")))
    return { mode, says: "capped" };
  if (mode === "full") return { mode, says: "read" };
  const covers =
    f.holdsTrunk() && mode === "quick" && Boolean(base) && f.isTrunk(base) && f.mergedSince() === false;
  return covers ? { mode, says: "read" } : null;
}

/** Whether the check record of the worktree HOME says a full check passed on the commit at DIR, uncapped, or on its very tree. */
export function fullCheckPassed(
  home: string,
  dir: string,
  config: Record<string, any>,
  warn: (text: string) => void,
): boolean {
  const git = gitIn(dir, "ignore");
  const own = gitIn(home, "ignore")("rev-parse", "--absolute-git-dir");
  if (!own) return false;
  const tree = (commit: string) => git("rev-parse", "-q", "--verify", `${commit}^{tree}`);
  const never = () => false;
  const read = checkRecord(recordLine(join(own, sharedNames(config).checked), warn), {
    tip: git("rev-parse", "HEAD") ?? "",
    sameTree: (commit) => tree(commit) !== null && tree(commit) === tree("HEAD"),
    // What a quick check's record is judged by: that one never stands for the whole static check.
    ...{ holdsTrunk: never, isTrunk: never, mergedSince: never },
  });
  return read?.says === "read";
}

/** What a tooling run's record (`<tree> <state> <command>`, tooling-record.ts) says of TREE and COMMAND. */
export function runRecord(line: string, tree: string, command: string): "pass" | "capped" | null {
  const m = /^\s*(\S+)\s+(\S+)\s+(.*?)\s*$/.exec(line.split("\n")[0] ?? "");
  if (!m || m[1] !== tree || m[3] !== command) return null;
  return m[2] === "pass" || m[2] === "capped" ? m[2] : null;
}

/** A record's first line; "" with no FILE, and with one that can't be read, which WARN names: the tests run then. */
export function recordLine(file: string, warn: (text: string) => void): string {
  try {
    return existsSync(file) ? (readFileSync(file, "utf8").split("\n")[0] ?? "") : "";
  } catch (e) {
    warn(`the check record ${file} can't be read (${(e as Error).message}): the tests run`);
    return "";
  }
}

/** What the tooling gate reads and does, each where it is first needed. */
export type ToolingFacts = {
  branch: string;
  tip: string;
  /** the trunk as the landing sees it */
  trunk: string;
  worktree: string;
  /** the landing has answered this gate's `sync` already: what it changes was judged then */
  synced: boolean;
  /** the branch's changed files; null when they can't be read */
  changed(): string[] | null;
  /** whether FILES, none of them docs, change tooling; null when the check plan can't tell */
  tooling(files: string[]): boolean | null;
  /** the project's tooling tests; null when its config sets none */
  command(): string | null;
  ready(): boolean;
  record: RecordFacts;
  /** the worktree's check record, and its tooling run's; "" with none */
  checkedLine(): string;
  ranLine(): string;
  tree(): string;
  /** the tests in the worktree, under a check lease: their exit code, their output's last lines and their seconds */
  run(command: string): Promise<{ code: number; tail: string; seconds: number }>;
  /** the run log's land-tooling line; RECORD names a passing run read in place of one */
  log(exit: number, seconds: number, record?: string): void;
  /** whether the branch still points at the tip */
  still(): boolean;
  say(line: string): void;
  warn(text: string): void;
};

/** Whether a branch's change, docs left out, is one the tooling tests run for; or what couldn't read its files. */
function judgeTooling(f: Pick<ToolingFacts, "changed" | "tooling">): { tests: boolean } | { unread: string } {
  const changed = f.changed();
  if (!changed) return { unread: "git" };
  const code = changed.filter((file) => !isDocsFile(file));
  const tests = code.length > 0 && f.tooling(code);
  return tests === null ? { unread: "check-plan.mjs" } : { tests };
}

export async function toolingGate(f: ToolingFacts): Promise<PhaseResult> {
  const at = short(f.tip);
  const unread = (what: string) => refuse(`${what} for its tooling tests: nothing landed`);
  if (!f.synced) {
    const judged = judgeTooling(f);
    if ("unread" in judged) return unread(`${judged.unread} couldn't read ${f.branch}'s changed files`);
    if (!judged.tests) return { outcome: "go" };
  }
  const command = f.command();
  if (command === null)
    return refuse(
      `the config sets neither commands.toolingTests nor commands.check, for ${f.branch}'s tooling tests: nothing landed`,
    );
  if (!f.synced && !f.record.holdsTrunk())
    return { outcome: "sync", reason: `its tooling tests run on the merge with ${f.trunk}` };
  if (!f.ready())
    return refuse(
      `${f.branch} changes tooling, whose tests run in its worktree at its tip, and ${f.worktree} isn't there, at ${at} and clean: nothing landed`,
    );
  const passed = (line: string) => {
    f.say(`check: ${line}`);
    return checked(line);
  };
  const recorded = checkRecord(f.checkedLine(), f.record);
  if (recorded?.says === "read") {
    f.log(0, 0, recorded.mode);
    return passed(`tooling tests not run again: read the passing ${recorded.mode} check recorded on ${at}`);
  }
  if (recorded)
    f.say(
      `the ${recorded.mode} check recorded on ${at} was capped (its unit step narrowed past RISA_AFFECTED_CAP, leaving tests to CI): not reading it`,
    );
  const ran = runRecord(f.ranLine(), f.tree(), command);
  if (ran === "pass") {
    f.log(0, 0, "tooling-run");
    return passed(
      `tooling tests not run again: read the passing \`${command}\` run recorded on ${at}'s tree`,
    );
  }
  if (ran)
    f.say(
      `the tooling run (\`${command}\`) recorded on ${at}'s tree was capped (a step narrowed past its cap, leaving tests to CI): not reading it`,
    );
  f.say(
    `tier none, and ${f.branch} changes tooling: running its tooling tests (\`${command}\`) on ${at} at the landing queue's head`,
  );
  const { code, tail, seconds } = await f.run(command);
  f.log(code, seconds);
  if (code) f.warn(tail);
  if (code === 75)
    return refuse(
      `no check lease came free for ${f.branch}'s tooling tests (or they exited 75): nothing landed; land again`,
      75,
    );
  if (code)
    return refuse(`the tooling tests (\`${command}\`) failed on ${at} (exit ${code}): nothing landed`, 5);
  if (!f.still())
    return refuse(`${f.branch}'s tip moved during the tooling tests: nothing landed`, 1, "tip-moved");
  return passed(`tooling tests (\`${command}\`) passed on ${at}`);
}

/**
 * Whether FILES are all Markdown that no check of the project's code reads, by the config ENV and the
 * repo at DIR give. Markdown under its tooling isn't, nor a changelog: its checks may read either
 * (Risa's own hold its role docs' headings to a line of CHANGELOG.md).
 */
export const plainDocs = (files: string[], env: NodeJS.ProcessEnv, dir: string): boolean =>
  files.every((file) => file.endsWith(".md") && !/(^|\/)CHANGELOG\.md$/.test(file) && isDocsFile(file)) &&
  !checkPlanFor(loadConfig({ path: configPath(env, dir) }), { repo: dir }).planCheck(files, "quick").tooling;

type Options = {
  branch: string;
  tip: string;
  base: string;
  main: string;
  loops: string;
  worktree: string;
  /** what git reads of the branch, and the builder's worktree: tip-readings.ts Options */
  ref: string;
  home: string;
  synced: boolean;
};

const say = (line: string) => console.log(line);
const warn = (text: string) => void (text && console.error(text));
const node = (cwd: string, ...args: string[]): Ran => {
  const r = spawnSync("bash", ["-c", 'node "$@" 2>&1', "node", ...args], { cwd, encoding: "utf8" });
  return { ok: r.status === 0, out: trimmed(r.stdout) };
};

/** The worktree is there, at the tip and clean. */
const readyAt = (o: Options) => () => {
  const git = gitIn(o.worktree);
  return existsSync(o.worktree) && git("rev-parse", "HEAD") === o.tip && git("status", "--porcelain") === "";
};

export function contextChecks(o: Options): PhaseResult {
  const ask = gitIn(o.main, "ignore");
  const holds = (file: string) => ask("cat-file", "-e", `${o.tip}:${file}`) !== null;
  // A tip cut before mjs-to-ts holds the reader as .mjs.
  const reader = ["loops/context-map.ts", "loops/context-map.mjs"].find(holds);
  const format = "loops/checks/format-check.ts";
  return contextGate({
    branch: o.branch,
    tip: o.tip,
    worktree: o.worktree,
    hasReader: Boolean(reader),
    ready: readyAt(o),
    check: () => node(o.worktree, reader ?? "", "--check"),
    format: () => (holds(format) ? node(o.worktree, format, "--check", MAP_PATH) : null),
    say,
    warn,
  });
}

/** COMMAND in the branch's worktree, under a check lease taken from the main checkout; TERM and INT end it, then this. */
async function runTests(o: Options, command: string) {
  const dir = mkdtempSync(join(tmpdir(), "risa-land-tooling-"));
  const log = join(dir, "log");
  const fd = openSync(log, "w");
  const started = Date.now();
  const inside = ["bash", "-c", 'cd "$1" && eval "$2"', "tooling-tests", o.worktree, command];
  const child = spawn(
    join(LOOPS, "lease.sh"),
    ["run", "check", "--label", `tooling tests of ${o.branch}`, "--", ...inside],
    { cwd: o.main, env: { ...process.env, RISA_LEASE_PRIORITY: "1" }, stdio: ["ignore", fd, fd] },
  );
  let stopped = false;
  const stop = () => {
    stopped = true;
    child.kill("SIGTERM");
  };
  process.on("SIGTERM", stop).on("SIGINT", stop);
  const code = await new Promise<number>((resolve) => {
    child.on("error", () => resolve(127));
    child.on("close", (n: number | null, signal: NodeJS.Signals | null) =>
      resolve(n ?? 128 + (signal ? constants.signals[signal] : 0)),
    );
  });
  process.off("SIGTERM", stop).off("SIGINT", stop);
  closeSync(fd);
  const tail = trimmed(readFileSync(log, "utf8")).split("\n").slice(-20).join("\n");
  rmSync(dir, { recursive: true, force: true });
  if (stopped) process.exit(143);
  return { code, tail, seconds: Math.floor((Date.now() - started) / 1000) };
}

/** The files O's branch changed against the trunk; null when git can't say. */
const changedBy = (o: Pick<Options, "main" | "base" | "ref">): string[] | null =>
  gitIn(o.main)("diff", "--name-only", "--no-renames", `${o.base}...${o.ref}`)?.split("\n").filter(Boolean) ??
  null;

/** Whether FILES, none of them docs, change PROJECT's tooling; null when the check plan can't tell, which is said. */
function isTooling(o: Pick<Options, "main">, files: string[], project = loadConfig()): boolean | null {
  try {
    return Boolean(checkPlanFor(project, { repo: o.main }).planCheck(files, "quick").tooling);
  } catch (e) {
    warn(`check-plan: ${(e as Error).message}`);
    return null;
  }
}

/**
 * Whether the tooling gate runs its tests for O's branch: a sync at tier none has
 * them to read its result (RISA-6255). What can't be read is no.
 */
export function testsTooling(o: Pick<Options, "main" | "base" | "ref">): boolean {
  const judged = judgeTooling({ changed: () => changedBy(o), tooling: (files) => isTooling(o, files) });
  return "tests" in judged && judged.tests;
}

export async function toolingChecks(o: Options): Promise<PhaseResult> {
  const project = loadConfig();
  const { config } = project;
  const git = gitIn(o.main);
  const ask = gitIn(o.main, "ignore");
  const names = sharedNames(config);
  const inGitDir = (name: string) => () => {
    // The builder's: a landing's own worktree is new, and a record says itself which tip or tree it is of.
    const dir = gitIn(o.home, "ignore")("rev-parse", "--absolute-git-dir");
    return dir ? recordLine(join(dir, name), warn) : "";
  };
  const commit = (ref: string) => ask("rev-parse", "-q", "--verify", `${ref}^{commit}`);
  const tree = () => git("rev-parse", `${o.tip}^{tree}`) ?? "";
  return toolingGate({
    branch: o.branch,
    tip: o.tip,
    trunk: o.base,
    worktree: o.worktree,
    synced: o.synced,
    changed: () => changedBy(o),
    tooling: (files) => isTooling(o, files, project),
    command: () => config.commands?.toolingTests ?? config.commands?.check ?? null,
    ready: readyAt(o),
    record: {
      tip: o.tip,
      sameTree: (sha) => ask("rev-parse", "-q", "--verify", `${sha}^{tree}`) === tree(),
      holdsTrunk: () => ask("merge-base", "--is-ancestor", o.base, o.tip) !== null,
      isTrunk: (sha) => commit(sha) !== null && commit(sha) === commit(o.base),
      mergedSince() {
        const merge = git("rev-list", "--first-parent", "--merges", "-n", "1", o.tip, "--not", o.base);
        return merge === null ? null : merge !== "";
      },
    },
    checkedLine: inGitDir(names.checked),
    ranLine: inGitDir(names.toolingRun),
    tree,
    run: (command) => runTests(o, command),
    log: (exit, seconds, record) =>
      void appendEvent(runLogIn(process.env, o.loops), "land-tooling", {
        ...{ branch: o.branch, tip: o.tip, exit, seconds },
        ...(record ? { record } : {}),
      }),
    still: () => git("rev-parse", o.ref) === o.tip,
    say,
    warn,
  });
}
