// rm-checks.ts: what commands/rm.sh decides before it removes anything, in one Node (RISA-4577:
// a plain rm started one for each question, about a dozen, and more per side of a cross-repo
// topic). In order, each refusal ending it with nothing removed:
//
// 0. With --judged (the finish of a landed topic, dispatch/finish-act.ts), the start of each session it judged, held
//    first, so that all below is read, and done, with none opening there (holdSessions).
// 1. The first refusals (build's rmFirst, build/rm-rules.ts, on what rm-first.ts reads): where the
//    name's work is, a removal cut off earlier, --replan's combinations, uncommitted changes, an
//    unsaved plan copy, live slice worktrees, a caller standing inside the worktree.
//    Then the start of the worktree's session, a slice's too, held for rm as well (RISA-5882): one on its way up, or
//    that came up since rm began, refuses.
//    Then what a landing of the branch still has (landingRefusal, RISA-4996): one that runs, or
//    commits on its own branch that no other holds.
// 2. A cross-repo topic's sides (landing/cross.ts, RISA-820): each `Repo` of its plan, found on
//    this machine, with its marker; an unmerged one refuses without --force.
// 3. The cost hub (usage/ledger.ts checkHub), which takes the ledger before the worktree
//    goes: down or too old refuses. No hub configured: a line, and rm records nothing.
// 4. The registry step (--registry on a prd/ worktree): whether the topic is marked done, its
//    tail, the close-out sweep of its in-progress items, --replan's tail, a held topic's way out
//    and the refusals for work left. rm.sh's header says what each means.
// 5. Whether git's admin folder for the worktree can be written (RISA-4378).
//
// The lines for the user go to stdout and stderr as they come; the facts rm.sh goes on with are
// `key=value` lines on fd 3, written only when every check passed. Exit 1: refused (said on
// stderr), or anything that went wrong here; 3: kept for a session (build's RM_KEPT); a git read that ended the script under `set -e` ends
// this with git's words and exit. rm.sh removes nothing unless this exits 0. One refusal is the
// script's to say: `left=<line>` on fd 3 with exit 1, before which it releases what a cut-off
// removal left.
//
// The facts: gone=1, branch=, record=, detached_plan=, slice_merged=true|false, end_self=<pid>,
// held=<session> (one a start held for rm, which rm.sh lets go), end=<session>:<process>:<pid> (one judged idle, for rm.sh to end),
// real_dir=, cost_topic=, topic=, home_topic=, slice_record=<a slice's session record>, tail_act=drop|land, mark=1 (the record is marked as
// being removed), config=<path> or config_unset=1 (the config the later steps take, when the one
// set goes with the worktree; config_said=<line> what looking for it said), cost=ok|none,
// side=<name>\t<main>\t<topic>\t<worktree>\t<config> (one a side), done=<topic>, flags=<its flags>,
// tail=<kind>, tail_n=<commits>, replan_tail=<kind>, parked=<topic>, held_free=<topic>,
// landing_tree=1 (a landing may start from it, or a killed one left its worktree), clear_hot=<topic>, backlog_config=<path> (the config the backlog's later writes take, so rm.sh
// need not look it up again), and checked=1 last: rm.sh removes nothing on an answer without it.
//
// The backlog's modules run here on the config `risa backlog` takes (backlog-config.ts) from the
// main checkout, chosen before any of them loads.
//
// CLI (commands/rm.sh's; never through bin/risa):
//   node rm-checks.ts --main <main> --loops <its .loops> --dir <worktree> --name <name>
//     --project <name> --trunk <trunk> --sessions <dir> --prefixes "<prd> <slice> <plan> <hotfix>"
//     [--force 1] [--keep 1] [--registry 1] [--replan 1] [--planning 1] [--hold <rm's pid>] [--held-by <pid>]
//     [--judged "<session>[:<process>:<pid>] …"]
//   node rm-checks.ts side-dirs <project> <home topic> <side topic> <side main>
//     a cross-repo side's slice folders to remove, one name a line (build's sideDirs)
//   node rm-checks.ts landing-tree <main> <worktree> <branch> <rm's pid>
//     the worktree a killed landing left, removed (landing's dropLeftover)
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";
import { recordOf, rmRules } from "../build/door.ts";
import type { Judged } from "../sessions/door.ts";
import { isMain } from "../shared/is-main.mjs";
import { backlogConfig } from "./backlog-config.ts";
import { firstFacts, siblingsOf } from "./rm-first.ts";
import { type Asked, Ended, Refused, captured, git, merged, message, refuse } from "./rm-read.ts";
import { registryStep } from "./rm-registry-step.ts";
import { onHeldHub } from "./held-hub.ts";
import { toolCmd } from "../config/config.ts";

const HERE = import.meta.dirname;

export type { Asked } from "./rm-read.ts";

/** `--key value` pairs; an unknown shape throws. */
export function parseAsked(args: string[]): Asked {
  const asked: Asked = {};
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i];
    const value = args[i + 1];
    if (!key?.startsWith("--") || value === undefined)
      throw new Error(`rm-checks: bad argument ${key ?? ""}`);
    asked[key.slice(2)] = value;
  }
  for (const need of ["main", "dir", "name", "project", "trunk", "sessions"])
    if (!asked[need]) throw new Error(`rm-checks: --${need} is needed`);
  return asked;
}

/** The topic's plan where --plan says it is, or null when it has none to read. */
async function planOf(a: Asked, main: string, topic: string): Promise<string | null> {
  const branch = a.branch ?? "";
  try {
    const { planFileIn, planText } = await import("../planning/door.ts");
    if (a.plan !== "home" && a.plan !== "branch")
      return readFileSync(planFileIn(a.dir ?? "", topic, "plan"), "utf8");
    const { loadConfig } = await import("../config/config.ts");
    return planText(loadConfig().config, main, topic, "plan", { ref: branch });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(`rm: couldn't read ${topic}'s plan: ${message(e)}`);
    return null;
  }
}

/** The topic's sides to remove with it, one fact line each (the header's 1). */
async function sidesOf(a: Asked, topic: string, plan: string): Promise<string[]> {
  const { projectNamed, readMarker, sideNames, sideRepos } = await import("../landing/door.ts");
  const { loadConfig } = await import("../config/config.ts");
  const { name = "", project = "", force } = a;
  let repos: string[] = [];
  try {
    repos = sideRepos(plan);
  } catch (e) {
    if (!force)
      refuse(
        `rm: ${message(e)}; nothing was removed (fix the plan's Repo field, or pass --force to remove ${name} without its sides)`,
      );
    console.error(`rm: ${message(e)}; removing ${name} without its sides (--force)`);
  }
  const sides: string[] = [];
  for (const side of repos) {
    const p = projectNamed(side, { who: "rm" });
    if (!p.ok) {
      const { refusal } = p as { refusal: string };
      if (!force) refuse(`${refusal}; nothing was removed (or pass --force to leave ${side}'s worktrees)`);
      console.error(`${refusal}; ${side}'s worktrees are left (--force)`);
      continue;
    }
    let names: ReturnType<typeof sideNames>;
    try {
      names = sideNames(project, topic, loadConfig({ path: p.configPath }).config);
    } catch (e) {
      return refuse(`rm: couldn't read side ${side}'s names (${p.main}: ${message(e)}); nothing was removed`);
    }
    if (!readMarker(p.main, names.topic)) {
      console.log(`Side ${side}: ${names.topic} was never started there (no marker); skipped`);
      continue;
    }
    if (
      !force &&
      git(p.main, "rev-parse", "--verify", "--quiet", `refs/heads/${names.prd}`) !== null &&
      !merged(p.main, names.prd, names.trunk)
    )
      refuse(
        `rm: side ${side}'s ${names.prd} isn't merged into its ${names.trunk} yet (${p.main}): land it there first, or pass --force; nothing was removed`,
      );
    sides.push([side, p.main, names.topic, join(p.main, names.worktree), p.configPath].join("\t"));
  }
  return sides;
}

/** Whether the cost hub takes the ledger (the header's 2): `ok`, or `none` with none configured. */
async function costHub(project: string): Promise<"ok" | "none"> {
  const { checkHub, hubConfigured, hubDownLine, hubFault } = await import("../usage/door.ts");
  if (!hubConfigured()) return "none";
  try {
    await onHeldHub((hub) => checkHub(project, { hub }));
    return "ok";
  } catch (e) {
    return refuse(
      hubFault(e)
        ? hubDownLine(e, "nothing was removed")
        : `cost: the hub check failed, and nothing was removed (${message(e)})`,
    );
  }
}

/** `plans status` of TOPIC's pulled copy in DIR, as the backlog's own run gives it on the config chosen for it; "" when it gave none. */
function planStatusOf(main: string, dir: string, configFault: unknown) {
  return (topic: string): string => {
    if (configFault) return "";
    const r = spawnSync(
      process.execPath,
      [join(HERE, "backlog-front.ts"), "plans", "status", topic, "--dir", dir],
      {
        cwd: main,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      },
    );
    return captured(r.stdout ?? "");
  };
}

/** Whether git's removal can write its admin folders: a probe file proves it, since a sandbox may deny a write that the mode allows (RISA-4378). */
function adminWritable(a: Asked): void {
  const { dir = "", name = "" } = a;
  const rules = rmRules();
  for (const folder of rules.adminFolders(git(dir, "rev-parse", "--absolute-git-dir") ?? "", dirname)) {
    const probe = join(folder, `.risa-rm-probe-${process.pid}`);
    try {
      writeFileSync(probe, "");
    } catch {
      // fallback: no write there is the refusal itself
      refuse(rules.cantWriteRefusal(name, folder));
    }
    rmSync(probe, { force: true });
  }
}

/** The record's file as the mark asks of it: read, there but unreadable, or not there (as `sessions.ts get` ended 0, 3 or 1). */
async function recordState(sessions: string, record: string): Promise<"read" | "unreadable" | "none"> {
  const { readRecordStrict } = await import("../sessions/door.ts");
  const there = () =>
    statSync(join(sessions, `${record}.json`), { throwIfNoEntry: false }) ? "unreadable" : "none";
  try {
    return readRecordStrict(sessions, record) ? "read" : there();
  } catch {
    // fallback: a file that won't read or parse is there all the same; a name no record can have has none
    return there();
  }
}

/** The config the steps after the removal take, when the one set goes with the worktree; what looking for it said. */
async function repointOf(env: NodeJS.ProcessEnv, main: string, realDir: string): Promise<string[]> {
  const config = env.RISA_CONFIG ?? "";
  let configFolder = "";
  try {
    configFolder = config ? realpathSync(dirname(config)) : "";
  } catch {
    // fallback: a folder that can't be entered is no worktree's
  }
  const { ConfigError, configIn } = await import("../config/config.ts");
  let said = "";
  const to = rmRules().configRepoint({
    config,
    configFolder,
    realDir,
    mainConfig: () => {
      try {
        return configIn(main);
      } catch (e) {
        if (!(e instanceof ConfigError)) throw e;
        said = e.message;
        return null;
      }
    },
  });
  if (!to) return [];
  return "set" in to ? [`config=${to.set}`] : [...(said ? [`config_said=${said}`] : []), "config_unset=1"];
}

/** What a landing of BRANCH left or still runs from DIR, or may start: refused, or its fact line. */
async function landingOfBranch(a: Asked, branch: string, gone: boolean): Promise<string[]> {
  const { main = "", dir = "", name = "", trunk = "" } = a;
  const { landingAhead, landingLive, treeOf } = await import("../landing/door.ts");
  const line = rmRules().landingRefusal({
    ...{ name, dir, branch, parent: trunk, gone, force: !!a.force, keep: !!a.keep, prdCmd: toolCmd.prd },
    live: landingLive(main, dir)?.pid ?? null,
    ahead: () => (branch ? landingAhead(main, branch, trunk) : ""),
  });
  if (line) refuse(line);
  const [prd = "", , , hotfix = ""] = (a.prefixes ?? "").split(" ");
  const lands = !gone && [prd, hotfix].some((p) => p && branch.startsWith(p));
  return lands || existsSync(treeOf(main, dir)) ? ["landing_tree=1"] : [];
}

/** Nothing is removed for a session's sake: no failure (build's RM_KEPT). */
class Kept extends Refused {}

/** What rm holds: the start of each of these sessions, let go by rm.sh, or here when the checks refuse. */
type Held = { names: string[]; judged: Map<string, Judged | null> | null };

/** --judged's sessions, each as its caller found it: null for one not live. */
export const judgedOf = (words: string): Map<string, Judged | null> =>
  new Map(
    words.split(" ").flatMap((word) => {
      const [name = "", process, pid] = word.split(":");
      return name ? [[name, process ? { process, pid: Number(pid) } : null] as const] : [];
    }),
  );

/**
 * Holds the start of each of NAMES for the rm that asked (sessions' holdStart), once each: the `end=` lines of those
 * judged idle that are still up. ENDSELF: the pid of the session that called rm from inside. One that can't be held keeps the worktree.
 */
async function holdSessions(a: Asked, held: Held, names: string[], endSelf = ""): Promise<string[]> {
  const pid = Number(a.hold);
  const left = names.filter((n) => n && !held.names.includes(n));
  if (!pid || !left.length) return [];
  const { holdStart } = await import("../sessions/door.ts");
  return left.flatMap((name) => {
    const judged = held.judged ? (held.judged.get(name) ?? null) : undefined;
    const from = Number(a["held-by"]) || undefined;
    const got = holdStart(a.sessions ?? "", name, pid, { from, judged, own: Number(endSelf) || undefined });
    if ("why" in got) throw new Kept(`rm: ${got.why}; nothing was removed`);
    held.names.push(name);
    return got.live && judged ? [`end=${name}:${judged.process}:${judged.pid}`] : [];
  });
}

/** A refusal before which what a cut-off removal left is released: rm.sh's to do, then to say. */
class Left extends Error {}

/** The backlog's config chosen for this process, as its own run takes it: its fact line, or the fault. */
function chooseConfig(main: string): { facts: string[]; fault: unknown } {
  try {
    const config = backlogConfig(process.env, main);
    if (!config) return { facts: [], fault: null };
    process.env.RISA_CONFIG = config;
    // Chosen, not found from the current folder: config.ts never trades it for another's.
    delete process.env.RISA_CONFIG_FOUND;
    return { facts: [`backlog_config=${config}`], fault: null };
  } catch (e) {
    return { facts: [], fault: e }; // told where the registry is read, as a registry it can't read
  }
}

/** Every check, in order; the facts' lines. Throws Refused, Left or Ended, what it held let go. HERE: the folder rm was called from. */
export async function runChecks(a: Asked, here: string): Promise<string[]> {
  const held: Held = { names: [], judged: a.judged === undefined ? null : judgedOf(a.judged) };
  try {
    return await allChecks(a, here, held);
  } catch (e) {
    if (held.names.length) {
      const { letGoStart } = await import("../sessions/door.ts");
      for (const name of held.names)
        letGoStart(a.sessions ?? "", name, Number(a.hold), Number(a["held-by"]) || undefined);
    }
    throw e;
  }
}

async function allChecks(a: Asked, here: string, held: Held): Promise<string[]> {
  const { main = "", dir = "", project = "", sessions = "" } = a;
  const [prd = "", slice = "", plan = "", hotfix = ""] = (a.prefixes ?? "").split(" ");
  const env = { ...process.env };
  const { facts, fault } = chooseConfig(main);
  process.chdir(main);
  const rules = rmRules();
  facts.push(...(await holdSessions(a, held, [...(held.judged?.keys() ?? [])])));
  const first = rules.rmFirst(
    firstFacts({
      asked: a,
      prefixes: { prd, slice, plan, hotfix },
      env,
      here,
      planStatus: planStatusOf(main, dir, fault),
    }),
  );
  if ("refuse" in first) throw first.left ? new Left(first.refuse) : new Refused(first.refuse);
  const { checks, branch, gone, record } = first;
  const sliceRecord = branch.startsWith(slice) ? recordOf(a.name ?? "") : "";
  facts.push(...(await holdSessions(a, held, [record, sliceRecord], first.endSelf)));
  facts.push(...(await landingOfBranch(a, branch, gone)));
  if (checks.says) console.log(checks.says);
  // What the checks below read of the worktree, as rm.sh handed it before.
  const b: Asked = { ...a, branch, topic: checks.topic, plan: checks.planAt, gone: gone ? "1" : undefined };
  if (first.endSelf) b["own-session"] = "1";
  const { topic } = checks;
  const text = topic ? await planOf(b, main, topic) : null;
  if (topic && text !== null) for (const s of await sidesOf(b, topic, text)) facts.push(`side=${s}`);
  let hub = env.RISA_RM_HUB ?? "";
  if (checks.cost) {
    hub = await costHub(project);
    facts.push(`cost=${hub}`);
    if (hub === "none") console.log("cost ledger: no hub configured, not recorded");
  }
  if (checks.registry && topic)
    for (const [k, v] of Object.entries(await registryStep(b, topic, text, fault))) facts.push(`${k}=${v}`);
  if (!gone) adminWritable(a);
  const state = !gone && record ? await recordState(sessions, record) : "none";
  const tail = facts.find((f) => f.startsWith("tail="))?.slice(5) ?? "";
  return [
    ...facts,
    ...(gone ? ["gone=1"] : []),
    `branch=${branch}`,
    `record=${record}`,
    `detached_plan=${first.detachedPlan}`,
    `slice_merged=${first.sliceMerged}`,
    `end_self=${first.endSelf}`,
    `real_dir=${first.realDir}`,
    `cost_topic=${hub === "none" ? "" : first.costTopic}`,
    `topic=${topic}`,
    `home_topic=${first.homeTopic}`,
    ...(sliceRecord ? [`slice_record=${sliceRecord}`] : []),
    ...held.names.map((n) => `held=${n}`),
    `tail_act=${rules.tailAct(tail)}`,
    ...(rules.marksRemoving({ gone, record, state: () => state }) ? ["mark=1"] : []),
    ...(await repointOf(env, main, first.realDir)),
    "checked=1",
  ];
}

/** A cross-repo side's slice folders to remove, one name a line (build's sideDirs), in the shell's order. */
async function sideDirsOf([project = "", homeTopic = "", sideTopic = "", sideMain = ""]: string[]) {
  const { sideNames } = await import("../landing/door.ts");
  const { loadConfig } = await import("../config/config.ts");
  const { configFor } = await import("../config/machine.ts");
  // The side's config from its main checkout, as `cross.ts names --main` read it.
  const config = loadConfig({ path: configFor({ top: sideMain, main: sideMain }) }).config;
  const names = sideNames(project, homeTopic, config);
  const folders = siblingsOf(join(sideMain, ".loops"), `${sideTopic}-`);
  return rmRules().sideDirs({ sideTopic, folders, sliceBranch: (n) => names.slice(n) });
}

if (isMain(import.meta.url)) {
  let here = "";
  try {
    here = process.cwd();
  } catch {
    // fallback: called from a folder that is gone, as the shell's `pwd -P` gave nothing
  }
  const [word, ...rest] = process.argv.slice(2);
  try {
    if (word === "side-dirs") for (const d of await sideDirsOf(rest)) console.log(d);
    else if (word === "landing-tree") {
      const [main = "", home = "", branch = "", rm = ""] = rest;
      const { holdTree } = await import("../landing/door.ts");
      await holdTree({ main, home, branch }, Number(rm), {
        env: process.env,
        say: (line: string) => console.error(`rm: ${line}`),
      });
    } else
      writeSync(3, (await runChecks(parseAsked([word ?? "", ...rest]), here)).map((l) => `${l}\n`).join(""));
  } catch (e) {
    if (e instanceof Left) writeSync(3, `left=${e.message}\n`);
    else if (word === "landing-tree")
      console.error(
        `rm: the landings' worktree couldn't be held, and what one left there removed: ${message(e)}`,
      );
    else if (word === "side-dirs" && !(e instanceof Ended))
      // Asked a side at its turn: an earlier side may be gone by now.
      console.error(
        `rm: a side's slice folders couldn't be read (${message(e)}); the sides not yet removed stay`,
      );
    else if (!(e instanceof Ended))
      console.error(
        e instanceof Refused
          ? e.message
          : `rm: the checks before the removal failed (${message(e)}); nothing was removed`,
      );
    process.exitCode = e instanceof Ended ? e.status : e instanceof Kept ? rmRules().RM_KEPT : 1;
  }
}
