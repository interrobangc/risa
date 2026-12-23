// rm-checks.ts: what commands/rm.sh decides before it removes anything, in one Node (RISA-4577:
// a plain rm started one for each question, about a dozen, and more per side of a cross-repo
// topic). In order, each refusal ending it with nothing removed:
//
// 1. A cross-repo topic's sides (landing/cross.ts, RISA-820): each `Repo` of its plan, found on
//    this machine, with its marker; an unmerged one refuses without --force.
// 2. The cost hub (--cost: usage/ledger.ts checkHub), which takes the ledger before the worktree
//    goes: down or too old refuses. No hub configured: a line, and rm records nothing.
// 3. The registry step (--registry on a prd/ worktree): whether the topic is marked done, its
//    tail, the close-out sweep of its in-progress items, --replan's tail, a held topic's way out
//    and the refusals for work left. rm.sh's header says what each means.
//
// The lines for the user go to stdout and stderr as they come; the facts rm.sh goes on with are
// `key=value` lines on fd 3, written only when every check passed. Exit 1: refused (said on
// stderr), or anything that went wrong here: rm.sh removes nothing unless this exits 0.
//
// The facts: cost=ok|none (with --cost), side=<name>\t<main>\t<topic>\t<worktree>\t<config> (one
// a side), done=<topic>, flags=<its flags>, tail=<kind>, tail_n=<commits>, replan_tail=<kind>,
// parked=<topic>, held_free=<topic>, clear_hot=<topic>, backlog_config=<path> (the config the
// backlog's later writes take, so rm.sh need not look it up again).
//
// The backlog's modules run here on the config `risa backlog` takes (backlog-config.ts) from the
// main checkout, chosen before any of them loads.
//
// CLI (commands/rm.sh's; never through bin/risa):
//   node rm-checks.ts --main <main> --dir <worktree> --name <name> --project <name> --branch <b>
//     --trunk <trunk> --sessions <dir> [--topic <prd topic>] [--plan file|branch|home]
//     [--cost 1] [--registry 1] [--gone 1] [--force 1] [--replan 1] [--own-session 1]
import { execFileSync } from "node:child_process";
import { readFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import { isMain } from "../shared/is-main.mjs";
import { toolCmd } from "../config/config.ts";
import { backlogConfig } from "./backlog-config.ts";

type Landed = typeof import("../landing/landed.ts");
type Tail = ReturnType<Landed["tailOf"]>;
type Row = import("../landing/landed.ts").RegistryRow;
type CloseOut = ReturnType<typeof import("../../backlog/door.ts").closeOut>;

/** The flags as given: each `--key value`. */
export type Asked = Record<string, string | undefined>;

/** A refusal: its line, nothing removed. */
class Refused extends Error {}
const refuse = (line: string): never => {
  throw new Refused(line);
};

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** git's output in DIR, trimmed, or null when it fails (an unknown ref, "not an ancestor"). */
function git(dir: string, ...args: string[]): string | null {
  try {
    return execFileSync("git", ["-C", dir, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 64 * 1024 * 1024,
    }).trim();
  } catch {
    // fallback: every caller reads null as "can't say", which never lets a removal through
    return null;
  }
}
const merged = (repo: string, branch: string, into: string) =>
  git(repo, "merge-base", "--is-ancestor", branch, into) !== null;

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

/** The plan's path in the repo, as a message names it. */
async function planName(topic: string): Promise<string> {
  const { planFile } = await import("../planning/door.ts");
  const { loadConfig } = await import("../config/config.ts");
  try {
    return planFile(loadConfig().config, topic, "plan");
  } catch (e) {
    console.error(`rm: the config doesn't load, so ${topic}'s plan is named in plans/: ${message(e)}`);
    return planFile({}, topic, "plan");
  }
}

/** The topic's sides to remove with it, one fact line each (the header's 1). */
async function sidesOf(a: Asked, topic: string, plan: string): Promise<string[]> {
  const { projectNamed, readMarker, sideNames, sideRepos } = await import("../landing/cross.ts");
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
  // The held hub reads process.env alone: the machine config's hub.url comes by hubEnv (RISA-4662).
  const { hubEnv } = await import("../store/live-backend.ts");
  const held = (await import("../store/hub-worker.ts")).heldHub();
  try {
    const env = hubEnv();
    checkHub(project, { hub: (op, args) => held.call(op, args, { env }) });
    return "ok";
  } catch (e) {
    return refuse(
      hubFault(e)
        ? hubDownLine(e, "nothing was removed")
        : `cost: the hub check failed, and nothing was removed (${message(e)})`,
    );
  } finally {
    held.drop();
  }
}

/** Whether TOPIC, held in ROWS, has no commit, edit or live session of its own (RISA-2227). */
async function heldAlone(a: Asked, topic: string, rows: Row[] | null): Promise<boolean> {
  const { main = "", dir = "", branch = "", trunk = "", sessions = "" } = a;
  if (!rows?.find((r) => r.topic === topic)?.flags.includes("hold")) return false;
  if (git(main, "rev-list", "--count", `${trunk}..${branch}`) !== "0") return false;
  if (git(dir, "status", "--porcelain") !== "") return false;
  const { liveState, readRecord } = await import("../sessions/sessions.ts");
  return !["prd", "plan"].some((k) => liveState(readRecord(sessions, `${k}-${topic}`)).state === "live");
}

/** The registry step's facts for rm.sh (the header's 3). */
async function registryStep(
  a: Asked,
  topic: string,
  plan: string | null,
  configFault: unknown,
): Promise<Record<string, string>> {
  const { main = "", dir = "", name = "", branch = "", trunk = "" } = a;
  const { force, replan, gone } = a;
  const own = a["own-session"];
  const landed: Landed = await import("../landing/landed.ts");
  const facts: Record<string, string> = {};
  const undoneLine = (why: string) => console.log(`Not marking ${topic} done: ${why}`);
  const inTrunk = merged(main, branch, trunk);
  let read: Tail | null = null;
  const tailNow = (): Tail => (read ??= landed.tailOf(main, branch, trunk, topic));

  let done = "";
  let workLeft = "";
  let undone = "";
  let rows = null as Row[] | null;
  let rowsTried = false;
  let close = null as CloseOut | null;
  const readRows = async () => {
    rowsTried = true;
    if (configFault) throw configFault;
    const { storeTopics } = await import("../planning/door.ts");
    const { areasIn } = await import("../context-map.ts");
    const { loadConfig } = await import("../config/config.ts");
    const handed = { env: process.env, planned: storeTopics, areas: areasIn };
    close = (await import("../../backlog/door.ts")).closeOut(loadConfig(), process.cwd(), handed);
    return (rows = close.rows());
  };

  try {
    // A branch never landed says nothing: it is simply kept.
    const kind = inTrunk ? "merged" : tailNow().kind;
    if (kind === "code") {
      undone = `${branch} has ${tailNow().commits} commit(s) past its last landing in ${trunk} that aren't Markdown only`;
      undoneLine(undone);
    } else if (kind !== "unlanded") {
      const left = landed.planLeft(main, branch, trunk, plan ?? "");
      if (!left)
        undoneLine(
          `${await planName(topic)} has no _Status_ slice table to read, and no landing of ${branch} brought code`,
        );
      else {
        // The registry first, so a standing topic (or one done already) says so and is never refused.
        try {
          await readRows();
        } catch (e) {
          const why = message(e).trim().split("\n").at(-1) ?? "";
          undoneLine(why);
          workLeft = `the PRD registry couldn't be read (${why})`;
        }
        const flags = rows && landed.doneFlags(rows, topic);
        if (!flags) {
          // unread: said above
        } else if ("skip" in flags) undoneLine(flags.skip);
        else if (left.length) {
          undoneLine(`slices ${left.join(" ")} are still to run (${await planName(topic)})`);
          workLeft = `slices ${left.join(" ")} are still to run`;
        } else if (close) {
          // The close-out (RISA-1293): no slice left, so the topic's in-progress items land first;
          // inbox and triaged ones are still work left. A sweep that fails leaves them
          // in-progress, so left.
          const backlog = close;
          let sweptOk = false;
          try {
            const swept = backlog.sweep(topic);
            sweptOk = true;
            if (swept.length)
              console.log(
                `Close-out: no slice of ${topic} is left, so its in-progress items landed: ${swept.join(", ")}`,
              );
          } catch (e) {
            console.log(
              `The close-out sweep of ${topic} failed: ${message(e).trim().split("\n").at(-1) ?? ""}`,
            );
          }
          let items: import("../landing/landed.ts").Item[] | null = null;
          try {
            items = backlog.items(topic);
          } catch (e) {
            console.error(`rm: couldn't read ${topic}'s items: ${message(e)}`);
          }
          const open = items && landed.itemsLeft(items);
          if (!items || !open) {
            undoneLine("its items (unreadable) aren't landed yet");
            workLeft = "its items couldn't be read"; // RISA-1976: never closed unread
          } else if (!open.length) {
            done = topic;
            facts.flags = flags.flags.join(",");
          } else if (
            // Only blocked or triaged items left (RISA-1268, RISA-2504): the topic closes, its
            // worktree freed, but isn't marked done; triaged follow-ups keep their prd= for the
            // backlog session to rehome. A failed sweep's in-progress items are still work left.
            sweptOk &&
            !landed.workItemsLeft(
              open,
              landed.inProgressOf(items),
              [],
              landed.blockedOf(items),
              landed.triagedOf(items),
            ).length
          ) {
            undoneLine(landed.parkedPhrase(items) || `${open.join(", ")} blocked`); // RISA-3930
            facts.parked = topic;
          } else {
            workLeft = `${open.join(", ")} aren't landed yet`;
            undoneLine(workLeft);
          }
        }
      }
    }

    // --replan: a topic not marked done lands its Markdown tail all the same (plan-only too: the
    // _Status_ after the landing is what the replanner reads on the trunk). Decided before anything
    // is removed, so a refusal leaves the worktree as it was.
    if (replan && !done && !inTrunk && tailNow().kind !== "merged") {
      const { kind: raw, commits: n } = tailNow();
      if (raw === "code")
        refuse(
          `rm --replan: ${branch} has ${n} commit(s) past its last landing in ${trunk} that aren't Markdown only: land them first; nothing was removed`,
        );
      if (raw === "unlanded") refuse(`rm --replan: ${branch} hasn't landed in ${trunk}; nothing was removed`);
      if (git(main, "symbolic-ref", "--quiet", "--short", "HEAD") !== trunk)
        refuse(
          `rm --replan: the main checkout isn't on ${trunk} to land ${branch}'s ${n} commit(s) past its last landing; nothing was removed`,
        );
      if (git(main, "merge-tree", "--write-tree", trunk, branch) === null)
        refuse(
          `rm --replan: ${branch}'s ${n} commit(s) past its last landing don't merge cleanly into ${trunk}; nothing was removed`,
        );
      facts.replan_tail = raw;
      facts.tail_n = String(n);
    }
    // The tail is landed or dropped only for a topic it now marks done.
    if (done) {
      facts.done = done;
      if (!inTrunk && tailNow().kind !== "merged") {
        facts.tail = tailNow().kind;
        facts.tail_n = String(tailNow().commits);
      }
    }
    // With no worktree, marking done is all rm is for: short of it, nothing changes.
    if (gone && !done)
      refuse(
        `rm: ${name} has no worktree at ${dir} and isn't done (above), so nothing was changed: from the main checkout, run \`cd ${main} && ${toolCmd.prd} start ${name}\` to put it back, finish and land what's left there, then \`${toolCmd.prd} rm ${name}\``,
      );
    // A held topic with nothing of its own (RISA-2227): its worktree is all that makes it run,
    // so it goes without --force, its hold kept and nothing marked done.
    if (workLeft && !force && !replan && !gone && (await heldAlone(a, topic, rows))) {
      workLeft = "";
      facts.held_free = topic;
    }
    // Work left (RISA-1248): a merged topic isn't a finished one, so nothing goes without --force.
    // From inside its own session --force is refused too (below), so that refusal names no
    // --force (RISA-2655).
    if (workLeft && !force && !replan)
      refuse(
        own
          ? `rm: ${topic} isn't done (${workLeft}), and this is its own session inside ${name}, so nothing was removed: finish or move what is left (its follow-ups to another topic, or \`${toolCmd.backlog} move\`), then \`${toolCmd.prd} rm ${name}\``
          : `rm: ${topic} isn't done (${workLeft}), so nothing was removed: finish it, or remove it anyway with \`${toolCmd.prd} rm ${name} --force\``,
      );
    // From inside, its own session ends with the worktree, the lines rm prints unread; a topic left
    // undone (work left under --force, or a code tail) then reads planned to the dispatcher, which
    // starts it again on its kept branch (RISA-2505). So from inside, a topic rm won't mark done
    // refuses, --force too, removing nothing.
    undone = workLeft || undone;
    if (own && undone && !replan)
      refuse(
        `rm: ${topic} isn't done (${undone}), and this is its own session inside ${name}: removing it would end the session with ${topic}'s row not done, for the dispatcher to start again; nothing was removed: finish or move what is left, then \`${toolCmd.prd} rm ${name}\``,
      );
    // A standing topic's wave set its row's hot files; with its worktree gone they go too. The
    // registry is read here only when the step above didn't get to it.
    if (!rowsTried)
      try {
        await readRows();
      } catch (e) {
        console.error(`rm: couldn't read the PRD registry for ${topic}'s hot files: ${message(e)}`);
      }
    const { clearsHot } = await import("../sessions/rotate.ts");
    if (rows && clearsHot(rows, topic)) facts.clear_hot = topic;
    return facts;
  } finally {
    const notices = close?.notices() ?? [];
    if (notices.length) (await import("../asks/backlog-notices.ts")).sendNotices(notices);
    close?.drop();
  }
}

/** Every check ASKED names, in order; the facts' lines. Throws Refused. */
export async function runChecks(a: Asked): Promise<string[]> {
  const { main = "", project = "", topic } = a;
  const facts: string[] = [];
  let configFault: unknown = null;
  try {
    const config = backlogConfig(process.env, main);
    if (config) {
      process.env.RISA_CONFIG = config;
      // Chosen, not found from the current folder: config.ts never trades it for another's.
      delete process.env.RISA_CONFIG_FOUND;
      facts.push(`backlog_config=${config}`);
    }
  } catch (e) {
    configFault = e; // told where the registry is read, as a registry it can't read
  }
  process.chdir(main);
  const plan = topic ? await planOf(a, main, topic) : null;
  if (topic && plan !== null) for (const s of await sidesOf(a, topic, plan)) facts.push(`side=${s}`);
  if (a.cost) {
    const hub = await costHub(project);
    facts.push(`cost=${hub}`);
    if (hub === "none") console.log("cost ledger: no hub configured, not recorded");
  }
  if (a.registry && topic)
    for (const [k, v] of Object.entries(await registryStep(a, topic, plan, configFault)))
      facts.push(`${k}=${v}`);
  return facts;
}

if (isMain(import.meta.url)) {
  try {
    const facts = await runChecks(parseAsked(process.argv.slice(2)));
    writeSync(3, facts.map((l) => `${l}\n`).join(""));
  } catch (e) {
    console.error(
      e instanceof Refused
        ? e.message
        : `rm: the checks before the removal failed (${message(e)}); nothing was removed`,
    );
    process.exitCode = 1;
  }
}
