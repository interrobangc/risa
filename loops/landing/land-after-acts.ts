#!/usr/bin/env node
// The program of the steps past a merge (land-after.ts has their order): what each does, from
// the landing's journal. land.sh starts it by run_phase, after a merge or on a resume.
//
//   node landing/land-after-acts.ts --out <file> --from <step> --branch <b> --main <checkout>
//       --loops <its .loops> --trunk <t> --worktree <name> --skeptic-dir <d> --land-pid <pid>
//       [--resume] [--queued] [--local-only <why>] [--backlog-config <risa.json>|none]
//
// The project's config is the environment's; the backlog's programs run on --backlog-config,
// which land.sh chooses (backlog-config.sh; none: it could not be read, so they fail). The backlog, the reports' store, the notice, the
// messages, CI's filing and the services are programs it starts, with the words land.sh had.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { noticesDirOf } from "../attention/door.ts";
import { isDocsFile } from "../check-plan.ts";
import { loadConfig } from "../config/config.ts";
import { hasHook, startHook } from "../config/hooks.ts";
import { planFile, slicesLeft } from "../planning/door.ts";
import { markLanded } from "../review/door.ts";
import { isAncestor, isMain } from "../shared/is-main.mjs";
import { runLogIn } from "../shared/run-log-path.ts";
import { withLock } from "../shared/lock.ts";
import { ciFiling, ciQuarantine } from "../testing/door.ts";
import {
  type Acts,
  type Landed,
  installRefusal,
  installsNothing,
  landAfter,
  needsInstall,
  restartSkip,
} from "./land-after.ts";
import { main as journalCommand } from "./land-journal.ts";
import { LANDED_AS } from "./land-report.ts";
import { type Item, itemsLeft } from "./landed-items.ts";
import { doneFlags } from "./landed.ts";
import { hookLines, nextSteps } from "./landing-hook.ts";
import { owedRun } from "./local-check.ts";
import { type PhaseResult, writePhase } from "./phase-result.ts";
import { trimmed } from "./phase-run.ts";
import { type QuarantineLines, quarantineLines } from "./quarantine-drop.ts";
import { queueLive } from "./land-line.ts";
import { appendEvent, readRunLog } from "./run-log.ts";
import { isUnsaved } from "./land-preconditions.ts";

const HERE = import.meta.dirname;
const LOOPS = join(HERE, "..");

/** How long the project's own command after a landing (hooks.landed) may take. */
const LANDED_LIMIT_MS = 10 * 60_000;
/** How long filing CodeRabbit's findings may take. */
const CODERABBIT_LIMIT_MS = 2 * 60_000;
/** How long judging the quarantine's lines may take: the project's own check, once a line. */
const QUARANTINE_LIMIT_MS = 5 * 60_000;

/** A journal call that failed: the landing stops there, saying what it couldn't write. */
class JournalFailed extends Error {}

type Options = {
  from: string;
  branch: string;
  main: string;
  loops: string;
  trunk: string;
  worktree: string;
  skepticDir: string;
  landPid: number;
  resume: boolean;
  localOnly: string;
  backlogConfig: string;
};

const lastLine = (s: string) => s.split("\n").at(-1) ?? "";

/** ACT, or what stopped it, said: the landing is in and goes on. Only the journal's failure ends it. */
function attempt(act: () => void): void {
  try {
    act();
  } catch (e) {
    passOver(e);
  }
}
function passOver(e: unknown): void {
  if (e instanceof JournalFailed) throw e;
  console.error(`warning: ${(e as Error).message} (ignored)`);
}
const remove = (file: string) => void (file && attempt(() => rmSync(file, { force: true })));

export async function runAfter(o: Options, queued: boolean): Promise<PhaseResult> {
  const { config } = loadConfig();
  // dev-sync moves the checkout this program runs from: what it asks after it is loaded before it.
  attempt(() => void itemsLeft([]));
  const env = process.env;
  const say = (line: string) => console.log(line);
  const warn = (line: string) => console.error(`warning: ${line}`);
  const git = (...args: string[]) => {
    const r = spawnSync("git", ["-C", o.main, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    return r.status === 0 ? trimmed(r.stdout) : null;
  };

  // The journal, by its own command, in this process.
  const journal = (verb: string, ...words: string[]) => {
    let out = "";
    let err = "";
    const code = journalCommand([verb, "--branch", o.branch, "--root", o.loops, ...words], {
      out: (s) => void (out += s),
      err: (s) => void (err += `${s}\n`),
    });
    return { code, out, err: trimmed(err) };
  };
  const prd = config.tool.prd;
  const resumeCommand = `${prd} land --resume ${o.branch}`;
  let at = "";
  const must = (what: string, r: { code: number; err: string }) => {
    if (r.code !== 0)
      throw new JournalFailed(
        `land: the landing journal of ${o.branch} couldn't ${what} (${r.err || "no error given"}): the landing stopped there; once the journal answers, \`${resumeCommand}\` finishes or undoes what it recorded`,
      );
  };
  // The tests' cut-off: the script that started this one dies as a crash would leave it, and this too.
  const cutOff = (step: string) => {
    if (env.RISA_LAND_KILL_AT !== step || !o.branch.includes("throwaway")) return;
    process.kill(o.landPid, "SIGKILL");
    process.kill(process.pid, "SIGKILL");
  };
  const note = (field: string, value = "1") =>
    must(`note ${field} at its ${at} step`, journal("note", `${field}=${value}`));

  const read = journal("fields");
  must("be read", read);
  const cells = read.out.split("\0");
  const f: Record<string, string> = {};
  for (let i = 0; i + 1 < cells.length; i += 2) f[cells[i] ?? ""] = cells[i + 1] ?? "";
  const prefixes = config.branches.prefixes;
  const topic = o.branch.slice(o.branch.indexOf("/") + 1);
  const slug = topic.replaceAll("/", "-");
  const changed = f.changed ? f.changed.split("\n") : [];
  const tip = f.tip || o.branch;
  const landed: Landed = {
    path: f.path === "local" ? "local" : "pr",
    branch: o.branch,
    kind: o.branch.startsWith(prefixes.prd)
      ? "prd"
      : o.branch.startsWith(prefixes.hotfix)
        ? "hotfix"
        : "plan",
    number: f.number ?? "",
    code: Boolean(f.wantToTest),
    report: Boolean(f.toTest || f.toTestStem),
    flakes: f.gateFlakes === "1",
    resume: o.resume,
    noticed: Boolean(f.noticed),
    splitsFiled: Boolean(f.splitsFiled),
    quarantined: Boolean(f.quarantined),
  };
  const local = landed.path === "local";

  // The backlog's programs, on the config land.sh chose for them.
  const backlogEnv = o.backlogConfig
    ? { ...env, RISA_CONFIG: o.backlogConfig, RISA_CONFIG_FOUND: undefined }
    : env;
  const backlog = (words: string[], { input, timeout }: { input?: string; timeout?: number } = {}) => {
    if (o.backlogConfig === "none") return { ok: false, out: "", err: "" };
    const r = spawnSync("node", [join(LOOPS, "commands/backlog-front.ts"), ...words], {
      cwd: o.main,
      env: backlogEnv,
      encoding: "utf8",
      input,
      timeout,
      maxBuffer: 64 * 1024 * 1024,
    });
    return {
      ok: r.status === 0,
      out: trimmed(r.stdout),
      err: trimmed(r.stderr) || (r.error?.message ?? ""),
    };
  };
  const json = <T>(words: string[]): T | null => {
    const r = backlog(words);
    if (!r.ok) return null;
    try {
      return JSON.parse(r.out) as T;
    } catch {
      // fallback: its caller says what it couldn't read
      return null;
    }
  };

  /** The landed commit: origin's trunk on the PR path, else the trunk. */
  const landedCommit = (...short: string[]) =>
    (local ? null : git("rev-parse", ...short, `origin/${o.trunk}`)) ??
    git("rev-parse", ...short, o.trunk) ??
    "";
  /** The main checkout past the landing, one read for the install and the restart (RISA-3465). */
  let seen: { landed: string; head: string; ref: string } | null = null;
  const checkout = () => {
    if (seen) return seen;
    const read = (ref: string) => git("rev-parse", ref, "HEAD", "--symbolic-full-name", "HEAD");
    const [commit = "", head = "", ref = ""] = (
      (local ? null : read(`origin/${o.trunk}`)) ??
      read(o.trunk) ??
      ""
    ).split("\n");
    seen = { landed: commit || landedCommit(), head, ref };
    return seen;
  };
  const kindName = landed.kind === "plan" ? "plan" : landed.kind;
  const session = `${kindName}-${landed.kind === "prd" ? topic : slug}`;
  const notices = { ...env, RISA_NOTICES_DIR: noticesDirOf(o.main, env) };
  const postNotice = (text: string) =>
    spawnSync(
      "node",
      [
        join(LOOPS, "attention/notice.ts"),
        "notice",
        "--session",
        session,
        "--topic",
        topic,
        "--for",
        "360",
        text,
      ],
      { env: notices, stdio: "ignore" },
    ).status === 0;

  // The report: its body was written before the merge; here it gets the commit and its place.
  let reportName = f.toTestName ?? "";
  let reportFile = f.toTest ?? "";
  const store = (...words: string[]) =>
    spawnSync("node", [join(HERE, "landings.ts"), ...words], { cwd: o.main, encoding: "utf8" });
  const freeFile = (stem: string) => {
    for (let n = 1; ; n++) {
      const file = join(o.main, "to-test", `${stem}${n === 1 ? "" : `-${n}`}.md`);
      if (!existsSync(file)) return file;
    }
  };
  const report = () => {
    if (!landed.code || !landed.report) return;
    const shown = (name: string) =>
      `landing report: ${name} (inbox store) · open: ${prd} landings show ${name}`;
    if (reportName) return say(`${shown(reportName)} (already written)`);
    if (reportFile && existsSync(reportFile)) return say(`to-test file: ${reportFile} (already written)`);
    const body = f.toTestBody ?? "";
    if (!existsSync(body)) {
      reportFile = "";
      return say(`couldn't write the to-test file: its body (${body}) is gone`);
    }
    if (!local) git("fetch", "-q", "origin", o.trunk);
    const text = () => readFileSync(body, "utf8").replace(LANDED_AS, landedCommit("--short"));
    if (!reportFile) {
      const from = `${body.replace(/\.md$/, "")}.landed.md`;
      // A copy that can't be made is a store that can't be written: the checkout's file has it then.
      let wrote: { status: number | null; stdout?: string; stderr?: string };
      let failed = "couldn't write the landing report to the store";
      try {
        writeFileSync(from, text());
        wrote = store("write", "--name", f.toTestStem ?? "", "--from", from);
      } catch (e) {
        wrote = { status: 1, stderr: (e as Error).message };
        failed = "couldn't make the landing report's copy for the store";
      }
      remove(from);
      if (wrote.status === 0) {
        reportName = trimmed(wrote.stdout ?? "");
        note("toTestName", reportName);
        cutOff("to-test-written");
        return say(shown(reportName));
      }
      const lines = (wrote.stderr ?? "").split("\n").filter(Boolean);
      const why = (lines.find((l: string) => l.startsWith("landings: ")) ?? lines[0] ?? "").replace(
        /^landings: /,
        "",
      );
      say(`${failed}: ${why || "landings write failed"}`);
      reportFile = freeFile(f.toTestStem ?? "");
      note("toTest", reportFile);
    }
    try {
      mkdirSync(dirname(reportFile), { recursive: true });
      writeFileSync(reportFile, text());
      say(`to-test file: ${reportFile}`);
    } catch (e) {
      console.error((e as Error).message);
      say(`couldn't write ${reportFile}`);
      reportFile = "";
    }
  };
  const addToReport = (text: string) => {
    if (reportName) {
      const r = store("append", reportName, "--text", text);
      if (r.stderr) process.stderr.write(r.stderr);
      if (r.status !== 0) console.error(`couldn't add a line to the landing report ${reportName}`);
    } else if (reportFile) attempt(() => writeFileSync(reportFile, `${text}\n`, { flag: "a" }));
  };

  // By the commit that landed: the branch here may be past it.
  const landedAt = f.tip ? ["--sha", f.tip] : [];
  const gate = ["--base", f.gateBase ?? "", "--run", f.gateRun ?? ""];
  const flakeWords = ["file", o.branch, ...landedAt, ...gate, ...(local && o.localOnly ? ["--no-push"] : [])];
  const flakeRetry = () => (landed.flakes ? `${prd} ci ${flakeWords.join(" ")}` : "");

  const splits = () => {
    const full = git("rev-parse", tip) ?? "";
    const chain =
      full && git("rev-list", "--ancestry-path", "--merges", "--parents", `${full}..refs/heads/${o.trunk}`);
    const merge = (chain || "")
      .split("\n")
      .map((l) => l.split(" "))
      .findLast((p) => p[2] === full)?.[0];
    let why = `couldn't find the merge of ${full.slice(0, 7)} in ${o.trunk}`;
    if (merge) {
      const words = ["--repo", o.main, "--base", `${merge}^1`, "--head", merge, "--topic", topic];
      const r = spawnSync(
        "node",
        [
          join(LOOPS, "checks/line-limit.ts"),
          "file-splits",
          ...words,
          "--backlog",
          join(LOOPS, "commands/backlog-front.ts"),
        ],
        { cwd: o.main, env: backlogEnv, stdio: "inherit" },
      );
      if (r.status === 0) return;
      why = `checks/line-limit.ts file-splits exited ${r.status ?? r.signal} (above)`;
    }
    console.error(`landed, but the split items for files pushed past the line limit weren't filed: ${why}`);
    const range = `--base ${merge ?? "<merge>"}^1 --head ${merge ?? "<merge>"}`;
    addToReport(
      `- The split items for files pushed past the line limit weren't filed: ${why}. File them by hand: \`node loops/checks/line-limit.ts follow-ups ${range}\` lists the files.`,
    );
  };

  const checkpoints = () => {
    const due = spawnSync("node", [join(LOOPS, "scheduling/checkpoint-due.ts"), "--followed", topic], {
      cwd: o.main,
      env: backlogEnv,
      encoding: "utf8",
    });
    const lines = due.status === 0 ? trimmed(due.stdout) : "";
    if (!lines) return;
    say(lines);
    const sent = spawnSync(
      "node",
      [join(LOOPS, "commands/message-front.ts"), "message", config.name, lines, "--main", o.main],
      { stdio: "ignore" },
    );
    if (sent.status !== 0) warn("couldn't message the backlog session the checkpoints due above");
  };
  /** The topic is done when its plan has no slice left and every item of it is landed. */
  const topicDone = () => {
    const shown =
      config.inbox?.planning === true ? backlog(["plans", "show", topic, "plan", "--ref", tip]) : null;
    const plan = shown
      ? shown.ok
        ? shown.out
        : null
      : git("show", `${tip}:${planFile(config, topic, "plan")}`);
    const left = plan === null ? null : slicesLeft(plan);
    if (!left || left.length) return;
    const rows = json<Parameters<typeof doneFlags>[0]>(["prd", "list", "--json"]);
    const done = rows && doneFlags(rows, topic);
    if (!done || "skip" in done) return;
    const items = json<Item[]>(["list", "--all", "--prd", topic, "--json"]);
    const open = items && itemsLeft(items);
    if (!open || open.length)
      return say(
        `Not marking ${topic} done: no slice is left, but ${open?.join(", ") || "its items (unreadable)"} aren't landed`,
      );
    // Done would take the hold off, and the dispatcher's finish would then remove what it keeps (RISA-6159).
    if (rows.find((r) => r.topic === topic)?.flags.includes("hold"))
      return say(
        `Not marking ${topic} done: it is on hold, which keeps its worktree and stack. Once the hold is lifted the dispatcher closes it`,
      );
    const flags = done.flags.join(",");
    // The builder may have edited the plan while the landing ran: new parts in it are not in the store's.
    const home = join(o.loops, topic);
    const status = shown && existsSync(home) ? backlog(["plans", "status", topic, "--dir", home]) : null;
    if (status && (!status.ok || isUnsaved(status.out)))
      return say(
        `Not marking ${topic} done: ${
          isUnsaved(status.out)
            ? `the plan in ${home} has edits that aren't saved (${config.tool.backlog} plans save ${topic})`
            : `whether the plan in ${home} has edits that aren't saved can't be read (${status.err || status.out || "no reason given"})`
        }; if it has no part left, then: ${config.tool.backlog} prd set ${topic} flags=${flags}`,
      );
    const set = backlog(["prd", "set", topic, `flags=${flags}`]);
    if (set.err) console.error(set.err);
    if (!set.ok)
      return warn(`couldn't mark ${topic} done (${config.tool.backlog} prd set ${topic} flags=${flags})`);
    say(`Marked ${topic} done in the PRD registry (its last landing: no slice left, every item landed)`);
    checkpoints();
  };

  /** The main checkout's install, in the one safe case; else why not. */
  const installed = (commit: string): string => {
    const command = config.commands?.install ?? "";
    const wanted = "dependencies changed, but the main checkout's install didn't run";
    if (installsNothing(command)) {
      const why = `commands.install is \`${command.trim()}\`, which installs nothing`;
      say(`${wanted}: ${why}. Install the new dependencies in ${o.main} by hand`);
      return why;
    }
    const state = {
      branch: git("branch", "--show-current") ?? "",
      holds: () => isAncestor(o.main, commit, "HEAD"),
      status: () => git("status", "--porcelain", "--", "pnpm-lock.yaml", ":(glob)**/package.json"),
    };
    let why = installRefusal(state, commit, o.trunk);
    let kept = "";
    if (!why) {
      // One log at a fixed path, removed on success: at most one failed install's is ever kept (RISA-1310).
      const log = git("rev-parse", "--path-format=absolute", "--git-path", "risa-land-install.log") ?? "";
      const r = spawnSync(
        "bash",
        // As land.sh's own shell: a pipeline fails with any of its commands.
        ["-c", `set -uo pipefail\n{ ${command}\n} > "$1" 2>&1`, "install", log],
        { cwd: o.main },
      );
      if (r.status === 0) {
        say(`dependencies changed: installed them in the main checkout (${command})`);
        remove(log);
        return "";
      }
      const said = trimmed(readFileSync(log, "utf8"));
      for (const line of said ? said.split("\n").slice(-20) : []) say(`  ${line}`);
      why = "the install failed";
      kept = ` (its log: ${log})`;
    }
    say(`${wanted}: ${why}${kept}. Run \`${command}\` in ${o.main} by hand`);
    return why;
  };

  /** The project's own command after a landing: what kept it from passing is said, reported and told to the coordinator. */
  const landedHook = async () => {
    if (!hasHook("landed", env)) return;
    const { landed: commit, head, ref } = checkout();
    const holds = () => isAncestor(o.main, commit, "HEAD");
    const skip = commit
      ? restartSkip({ landed: commit, head, ref, holds }, o.trunk)
      : "no landed commit found";
    let why = skip && `it wasn't run: ${skip}`;
    if (!skip) {
      say(`hooks.landed: running, for up to ${LANDED_LIMIT_MS / 60_000} min`);
      const r = await startHook("landed", [o.branch, commit, o.trunk], { env, limitMs: LANDED_LIMIT_MS });
      if (r.ok) return say("hooks.landed: passed");
      for (const line of [r.out, r.err].filter(Boolean).join("\n").split("\n").slice(-20)) say(`  ${line}`);
      why = r.timedOut
        ? `it was ended after ${LANDED_LIMIT_MS / 60_000} min`
        : `it failed (exit ${r.status})${r.err ? `: ${lastLine(r.err)}` : ""}`;
    }
    const text = `${o.branch} landed as ${commit.slice(0, 7)}, but the project's hooks.landed did not do its work: ${why}. The landing stands; run it by hand in ${o.main}`;
    console.error(text);
    addToReport(`- ${text}`);
    const words = ["message", config.name, text, "--to", "coordinator", "--main", o.main];
    const sent = spawnSync("node", [join(LOOPS, "commands/message-front.ts"), ...words], { stdio: "ignore" });
    if (sent.status !== 0) warn("couldn't tell the coordinator (ignored)");
  };

  // The one thing read before the steps that only one of them needs: it stops none of the others.
  const quarantine = await quarantineLines({
    main: o.main,
    topic,
    trunk: o.trunk,
    closing: f.closing ?? "",
    list: config.paths?.quarantine ?? "",
  }).catch((e: Error): QuarantineLines => {
    const drop = () => warn(`the quarantine's lines for ${f.closing} stay: ${e.message} (ignored)`);
    return { owed: () => false, drop };
  });

  // The project's own stale-entry check, for the lines this landing may have made stale; its reader is loaded here too.
  const listed = hasHook("quarantineCheck", env) && config.paths?.quarantine;
  const entriesOf = listed ? (await ciQuarantine()).quarantineLines : null;
  /**
   * A test the trunk listed after this branch's last sync, and the branch renamed or removed: no gate saw
   * the two together, and the line would fail the project's own check on every later run (RISA-6347).
   */
  const staleQuarantine = () => {
    const file = listed && join(o.main, listed);
    if (!entriesOf || !file || !existsSync(file) || o.backlogConfig === "none") return;
    const files = entriesOf(readFileSync(file, "utf8")).map((e) => e.file);
    // A file moved away is in the landing's changes by its new name alone.
    const mine = [...new Set(files)].filter((p) => changed.includes(p) || !existsSync(join(o.main, p)));
    if (!mine.length) return;
    const push = local && o.localOnly ? [] : ["--push"];
    const input = JSON.stringify({ findings: [], landed: mine });
    const r = backlog(["ci-file", ...push], { input, timeout: QUARANTINE_LIMIT_MS });
    if (!r.ok)
      return warn(
        `couldn't judge the quarantine's lines for ${mine.join(", ")} (${lastLine(r.err) || "no reason given"}): one this landing made stale fails ${o.trunk}'s checks until it is taken out of ${listed} (ignored)`,
      );
    type Entry = { id: string; file: string; name: string; detail: string };
    const said = JSON.parse(lastLine(r.out)) as {
      gone?: (Entry & { noted: boolean })[];
      unjudged?: Entry[];
      pushed?: boolean | null;
    };
    for (const g of said.gone ?? []) {
      const line = `${g.id}'s line left ${listed}: the project's stale-entry check refuses "${g.name}" in ${g.file}${g.detail && ` (${g.detail})`}; ${g.noted ? "the item has a note" : "no such item was found to note"}`;
      say(line);
      addToReport(`- ${line}`);
    }
    for (const u of said.unjudged ?? [])
      warn(
        `the project's stale-entry check didn't judge ${u.id}'s line in ${listed} ("${u.name}" in ${u.file}): ${u.detail} (ignored)`,
      );
    if (said.pushed === false)
      warn(`couldn't push ${o.trunk}'s quarantine commit to origin: it goes with the next push`);
  };

  const acts: Acts = {
    say,
    resumeCommand,
    record(step) {
      cutOff(step);
      at = step;
      must(`record its ${step} step`, journal("step", step));
    },
    pass(step) {
      cutOff(step);
      at = step;
    },
    note: (field) => note(field),
    mark() {
      // A hotfix's code rounds are kept under its worktree's name (RISA-2329).
      for (const t of new Set([topic, landed.kind === "hotfix" ? `hotfix-${slug}` : topic]))
        try {
          markLanded(o.skepticDir, t);
        } catch {
          // fallback: the landing is in; the next one's declines start too early
          warn("couldn't mark the landing in the skeptic store (ignored)");
        }
    },
    report,
    notice() {
      const sha = landedCommit("--short");
      const text = `landed ${o.branch} in ${o.trunk} as ${sha}: sync at your next wave boundary (${prd} sync), not mid-wave`;
      if (postNotice(text)) say(`notice posted: ${topic} landed as ${sha} (six hours)`);
      else warn("couldn't post the landing notice (ignored)");
    },
    quarantineQueues() {
      try {
        return quarantine.owed() && queueLive();
      } catch {
        // fallback: a queue that can't be read isn't live
        return false;
      }
    },
    devSync: () =>
      spawnSync(
        "bash",
        [
          "-c",
          'set -euo pipefail; source "$1"; dev_sync "$2"',
          "dev-sync",
          join(LOOPS, "landing/landing-lib.sh"),
          o.branch,
        ],
        {
          stdio: ["ignore", "inherit", "inherit"],
        },
      ).status === 0,
    dropQuarantine() {
      const git = spawnSync(
        "git",
        ["-C", o.main, "rev-parse", "--path-format=absolute", "--git-common-dir"],
        {
          encoding: "utf8",
        },
      );
      const lock = join(trimmed(git.stdout), `${config.name}-backlog.lock`);
      try {
        withLock(lock, () => quarantine.drop("commit"), { what: "the backlog" });
      } catch (e) {
        console.error((e as Error).message);
        warn(`the quarantine's lines for ${f.closing} stay (ignored)`);
      }
    },
    async fileFlakes() {
      const r = spawnSync("node", [join(HERE, "../../ci/ci.mjs"), ...flakeWords], {
        cwd: o.main,
        encoding: "utf8",
        stdio: ["inherit", "pipe", "inherit"],
      });
      process.stdout.write(r.stdout ?? "");
      // A flake that may be this branch's: its test imports what the branch changed (RISA-4133).
      const { MAYBE_OWN } = await ciFiling();
      for (const line of (r.stdout ?? "").split("\n"))
        if (line.startsWith(MAYBE_OWN)) addToReport(`- ${line.trim()}`);
      if (r.status === 0) return true;
      console.error(`landed, but the flakes weren't all filed. Retry: ${flakeRetry()}`);
      addToReport(`- The flakes weren't all filed. Retry: \`${flakeRetry()}\``);
      return false;
    },
    flakeRetry,
    fileSplits: splits,
    staleQuarantine,
    hotfixItems() {
      const r = backlog(["hotfix-landed", o.branch, tip]);
      const last = lastLine(r.ok ? r.out : r.err || r.out);
      if (r.ok && r.err) console.error(r.err);
      if (!r.ok)
        warn(
          `couldn't mark the items ${o.branch} names landed (${last}): \`${config.tool.backlog} hotfix-landed ${o.branch} ${tip}\``,
        );
      else if (last && last !== "landed: none") say(`Hotfix items ${last}`);
    },
    topicDone,
    install() {
      if (!needsInstall(changed)) return;
      const why = installed(checkout().landed);
      if (!why) return;
      const text = `dependencies changed in ${topic}'s landing; the main checkout needs its install by hand: ${why}`;
      if (postNotice(text)) say("notice posted for the dev keeper: the main checkout's install");
      else warn("couldn't post the install notice (ignored)");
    },
    landed: () => landedHook().catch(passOver),
    owedRun() {
      if (!f.gateRun) return;
      const log = runLogIn(env, o.loops);
      const owed = owedRun(readRunLog(log), f.gateRun);
      if (!owed) return;
      const { tier, branches } = owed;
      const why = `GitHub runs jobs again, and ${branches.join(", ")} landed on a check of this machine alone`;
      const words = ["ci", "run", tier, "--ref", o.trunk];
      const r = spawnSync("node", [join(HERE, "../../ci/ci.mjs"), ...words.slice(1)], {
        cwd: o.main,
        stdio: "inherit",
      });
      const text =
        r.status === 0
          ? `${why}: asked for a CI run of ${o.trunk} at ${tier}; read it with \`${config.tool.prd} ci ${o.trunk}\``
          : `${why}, but ${o.trunk}'s CI run couldn't be asked for: \`${config.tool.prd} ${words.join(" ")}\`, or the next landing asks again`;
      if (r.status === 0) appendEvent(log, "land-local-run", { branch: o.branch, tier });
      say(text);
      addToReport(`- ${text}`);
    },
    services() {
      if (changed.length && changed.every(isDocsFile))
        return say("services not restarted: the landing changed only docs");
      const { landed: commit, head, ref } = checkout();
      if (!commit) return warn("no landed commit to restart services on (ignored)");
      const holds = () => isAncestor(o.main, commit, "HEAD");
      const skip = restartSkip({ landed: commit, head, ref, holds }, o.trunk);
      // Commands for the waiter, which runs them long after this landing: one prints the release to
      // restart from, one posts the notice piped to it.
      const quoted = (s: string) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replaceAll("'", `'\\''`)}'`);
      const rootFrom = `node ${quoted(join(LOOPS, "fleet/service-root.ts"))} ${quoted(o.main)}`;
      const notify = `env -u RISA_SESSION node ${quoted(join(LOOPS, "attention/notice.ts"))} notice "$(cat)" --for 360`;
      const words = ["--main", o.main, "--sha", commit, "--root-from", rootFrom, "--notify", notify];
      const r = spawnSync(
        "node",
        [join(LOOPS, "jobs/service-landed.ts"), "request", ...words, ...(skip ? ["--skip", skip] : [])],
        {
          env: notices,
          stdio: ["ignore", "inherit", 1],
        },
      );
      if (r.status !== 0) warn("couldn't ask for the services' restart (ignored)");
    },
    codeRabbit() {
      if (!config.codeRabbit?.topic || o.backlogConfig === "none") return;
      const words = ["findings", "--file"];
      const r = spawnSync("node", [join(HERE, "coderabbit-timing.ts"), ...words], {
        cwd: o.main,
        env: backlogEnv,
        encoding: "utf8",
        timeout: CODERABBIT_LIMIT_MS,
      });
      for (const line of trimmed(r.stdout ?? "")
        .split("\n")
        .filter(Boolean))
        say(`CodeRabbit: ${line}`);
      if (r.status !== 0)
        warn(
          `CodeRabbit's findings weren't all filed (${lastLine(trimmed(r.stderr ?? "")) || r.error?.message || `exit ${r.status}`}); the next landing tries again (ignored)`,
        );
    },
    dropJournal() {
      remove(f.toTestBody ?? "");
      const r = journal("drop");
      if (r.code !== 0)
        console.error(
          `land: the landing journal of ${o.branch} couldn't be dropped (${r.err || "no error given"})`,
        );
      return r.code === 0;
    },
    nextSteps() {
      const hook = () => hookLines(config.hooks?.landing, ["notes"], `${f.changed ?? ""}\n`);
      const l = {
        path: landed.path,
        prd: landed.kind === "prd",
        worktree: o.worktree,
        localOnly: o.localOnly,
      };
      for (const line of nextSteps(l, { main: o.main, trunk: o.trunk, prdCommand: prd }, hook))
        say(`  ${line}`);
    },
  };
  // The step it stopped at, for land.sh's land-end event.
  const stopped = (r: PhaseResult): PhaseResult => ({ ...r, values: { ...r.values, step: at } });
  try {
    const warns = [
      "report",
      "notice",
      "fileSplits",
      "staleQuarantine",
      "hotfixItems",
      "topicDone",
      "install",
      "owedRun",
      "services",
      "codeRabbit",
      "nextSteps",
    ] as const;
    const only = Object.fromEntries(warns.map((name) => [name, () => attempt(acts[name])]));
    return stopped(await landAfter(landed, o.from, { ...acts, ...only }, queued));
  } catch (e) {
    if (!(e instanceof JournalFailed)) throw e;
    return stopped({ outcome: "refuse", cause: "fence", why: e.message, exit: 1 });
  }
}

if (isMain(import.meta.url)) {
  const text = { type: "string", default: "" } as const;
  const flag = { type: "boolean", default: false } as const;
  const { values: v } = parseArgs({
    options: {
      ...{ out: text, from: text, branch: text, main: text, loops: text, trunk: text, worktree: text },
      ...{ "skeptic-dir": text, "land-pid": text, "local-only": text, "backlog-config": text },
      ...{ resume: flag, queued: flag },
    },
  });
  try {
    const o = { ...v, skepticDir: v["skeptic-dir"], landPid: Number(v["land-pid"]) };
    const chosen = { localOnly: v["local-only"], backlogConfig: v["backlog-config"] };
    writePhase(v.out, await runAfter({ ...o, ...chosen }, v.queued));
  } catch (e) {
    if (!(e instanceof JournalFailed)) throw e;
    writePhase(v.out, { outcome: "refuse", cause: "fence", why: e.message, exit: 1 });
  }
}
