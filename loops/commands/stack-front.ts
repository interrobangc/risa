// stack-front.ts: what commands/stack.sh, gc.sh and reclaim.sh ask, a word a call. The rules are build's
// (build/stack-rules.ts); stack-read.ts and stack-worktrees.ts read their facts; the scripts sequence, and run
// the hooks that change anything.
//
// The lines for the user go to stdout and stderr as they come; what the script goes on with are `key=value`
// lines on fd 3, `checked=1` last: it does nothing on an answer without it. Exit 1: refused (said on
// stderr), or anything that went wrong here, said with this file's name; a read that ended the script under
// `set -e` ends this with the command's own words and exit. A no is never an exit: it is an answer.
//
// CLI (the three scripts'; never through bin/risa):
//   node stack-front.ts first --loops <.loops> --here <the worktree run in, or ""> --hooks "<the stack hooks
//       the config sets>" [--if-up 1] -- <the command> <the words after it, --if-up left out>
//       the worktree a stack word means and what the word does (build's stackName, stackAsk). fd 3: name=,
//       dir=, branch=, and do=up (the script checks the disk, then asks `up`), do=down (it runs the stackDown
//       hook, then asks `downed`), do=reset with proj=, do=hook with hook=<the one to run>, do=usage, or
//       do=done: nothing is left to do (a lease given back with no stackDown hook, a quiet --if-up).
//   node stack-front.ts up --loops <.loops> --name <name> --dir <dir> --prd-cmd <cmd> --hooks "<…>"
//       a stack that is there said so, else a free slot leased (build's upChoice, freeSlot). fd 3: proj= or slot=.
//   node stack-front.ts downed --loops <.loops> --name <name> --prd-cmd <cmd> --proj <the hook's project, or ""> [--if-up 1]
//       after the stackDown hook: the lease given back, then what is said (build's downSaid).
//   node stack-front.ts gc --loops <.loops> --trunk <trunk> --limit <seconds> -- <each folder in .loops>
//       what gc does with each worktree, its line printed as it comes (build's gcCandidate). fd 3: remove=<name>
//       and down=<name> lines, in order.
//   node stack-front.ts reclaim --main <main> --loops <.loops> --trunk <trunk> --prd-cmd <cmd> --check-build
//       <the config's stack.checkBuild, or ""> -- <each folder in .loops>
//       what reclaim can free and what it keeps (build's reclaimClass, leftoverItems). fd 3, in order: a thing to
//       free as four lines, kind=, target=, kb= and why=; a thing kept as kept=<line>.
import { writeSync } from "node:fs";
import { basename } from "node:path";
import { releaseSlot, slotOf, stackRules } from "../build/door.ts";
import { fact } from "../config/hooks.ts";
import { isMain } from "../shared/is-main.mjs";
import { parseAsked } from "./new-front.ts";
import { type Asked, Ended, Refused, captured, message } from "./rm-read.ts";
import { isDir, leaseFree, loudHook, quietHook, slotOwner } from "./stack-read.ts";

type Env = NodeJS.ProcessEnv;

const say = (line: string) => writeSync(1, `${line}\n`);
const hooksOf = (a: Asked) => (a.hooks ?? "").split(" ").filter(Boolean);

/** The worktree's branch, as `git -C DIR branch --show-current`: git failing ends the word with git's words and exit. */
async function branchOf(dir: string, env: Env): Promise<string> {
  const { spawnSync } = await import("node:child_process");
  const r = spawnSync("git", ["-C", dir, "branch", "--show-current"], {
    encoding: "utf8",
    env,
    stdio: ["ignore", "pipe", "inherit"],
  });
  if (r.status !== 0) throw new Ended(r.status ?? 1);
  return captured(r.stdout ?? "");
}

/** `first`: the answer's lines. */
async function first(a: Asked, [cmd = "", ...args]: string[], env: Env): Promise<string[]> {
  const rules = stackRules();
  const loops = a.loops ?? "";
  const named = rules.stackName({ cmd, args, here: a.here ?? "", loops, isDir });
  if ("refuse" in named) throw new Refused(named.refuse);
  const { name, dir } = named;
  const branch = await branchOf(dir, env);
  let status: string | undefined;
  const found = rules.stackAsk({
    cmd,
    name,
    ifUp: a["if-up"] === "1",
    hook: (hook) => hooksOf(a).includes(hook),
    status: (key) => fact(key, (status ??= quietHook("stackStatus", [dir], env).out)),
    leased: () => slotOf(loops, name) !== null,
    owner: (slot) => slotOwner(loops, slot),
  });
  if ("refuse" in found) throw new Refused(found.refuse);
  const told = [`name=${name}`, `dir=${dir}`, `branch=${branch}`];
  if (found.does === "release") {
    releaseSlot(loops, name);
    if (found.said) say(found.said);
  }
  if (found.does === "none") writeSync(2, `${found.said}\n`);
  if (found.does === "release" || found.does === "none" || found.does === "nothing")
    return [...told, "do=done", "checked=1"];
  if (found.does === "reset") return [...told, "do=reset", `proj=${found.proj}`, "checked=1"];
  if (found.does === "hook") return [...told, "do=hook", `hook=${found.hook}`, "checked=1"];
  return [...told, `do=${found.does}`, "checked=1"];
}

/** `up`: the answer's lines. */
function up(a: Asked, env: Env): string[] {
  const [loops, name] = [a.loops ?? "", a.name ?? ""];
  const proj = fact("project", quietHook("stackStatus", [a.dir ?? ""], env).out);
  const choice = stackRules().upChoice({ name, proj });
  if (choice.said) say(choice.said);
  if (!choice.lease) return [`proj=${proj}`, "checked=1"];
  const hooked = hooksOf(a).includes("stackStatus");
  const free = leaseFree({ loops, name, want: "", prdCmd: a["prd-cmd"] ?? "", hooked }, env);
  if ("refuse" in free) throw new Refused(free.refuse);
  return [`slot=${free.slot}`, "checked=1"];
}

/** `downed`: the lease given back, then the line. */
function downed(a: Asked) {
  const name = a.name ?? "";
  releaseSlot(a.loops ?? "", name);
  const said = stackRules().downSaid({
    name,
    proj: a.proj ?? "",
    ifUp: a["if-up"] === "1",
    prdCmd: a["prd-cmd"] ?? "",
  });
  if (said) say(said);
}

/** The folders the script's glob of .loops gave, as it read them: each a folder, no slash at its end. */
const folders = (dirs: string[]) => dirs.map((d) => d.replace(/\/$/, "")).filter(isDir);

/** `gc`: each worktree's line as it comes, and the answer's lines. */
async function gc(a: Asked, dirs: string[], env: Env): Promise<string[]> {
  const { heldOf, worktreeOf } = await import("./stack-worktrees.ts");
  const limit = Number(a.limit);
  if (!a.limit || !Number.isFinite(limit)) throw new Error(`usage: --limit ${a.limit}`);
  const told: string[] = [];
  for (const dir of folders(dirs)) {
    const name = basename(dir);
    const wt = worktreeOf(dir, env);
    const worktree = {
      name,
      ...wt,
      held: () => heldOf(dir, wt.topic, a.trunk ?? "", env),
      ready() {
        const r = quietHook("stackReady", [dir], env);
        const of = (key: string) => fact(key, r.out);
        return {
          status: r.status,
          ready: of("ready"),
          project: of("project"),
          stoppedSecs: of("stopped_secs"),
        };
      },
    };
    const found = stackRules().gcCandidate(worktree, limit);
    if (found.line) say(found.line);
    if (found.does === "remove" || found.does === "down") told.push(`${found.does}=${name}`);
  }
  return [...told, "checked=1"];
}

/** `reclaim`: the answer's lines; nothing is said here but a refusal. */
async function reclaim(a: Asked, dirs: string[], env: Env): Promise<string[]> {
  const { dirtyOf, duKb, heldOf, listens, trackedIn, vitesOf, worktreeOf } =
    await import("./stack-worktrees.ts");
  const [prdCmd, checkBuild] = [a["prd-cmd"] ?? "", a["check-build"] ?? ""];
  const told: string[] = [];
  const used: string[] = [];
  for (const dir of folders(dirs)) {
    if (dir === a.main) continue;
    const name = basename(dir);
    // A failed status hook would leave a project out of the ones in use, and its data looking unused.
    const status = loudHook("stackStatus", [dir], env);
    if (status.status !== 0)
      throw new Refused(
        `reclaim: the stack status hook failed for ${name}, so its volumes can't be told from unused ones; nothing changed`,
      );
    const proj = fact("project", status.out);
    if (proj) used.push(proj);
    const wt = worktreeOf(dir, env);
    const found = stackRules().reclaimClass(
      {
        name,
        dir,
        ...wt,
        dirty: dirtyOf(dir, env),
        held: () => heldOf(dir, wt.topic, a.trunk ?? "", env),
        serving() {
          const port = fact("web_port", quietHook("stackStatus", [dir], env).out);
          return port !== "" && listens(port, env);
        },
        checkBuild,
        isDir,
        tracked: () => trackedIn(dir, checkBuild, env),
        vites: () => vitesOf(dir),
      },
      prdCmd,
    );
    for (const f of found.free)
      told.push(
        `kind=${f.kind}`,
        `target=${f.target}`,
        `kb=${duKb(f.kind === "worktree" ? dir : f.target, env)}`,
        `why=${f.why}`,
      );
    told.push(...found.kept.map((line) => `kept=${line}`));
  }
  const left = loudHook("stackLeftovers", ["--all", ...used], env);
  if (left.status !== 0)
    throw new Refused(
      "reclaim: the stack leftovers hook failed, so what's unused can't be told; nothing changed",
    );
  const items = stackRules().leftoverItems(left.out);
  for (const f of items.free) told.push(`kind=${f.kind}`, `target=${f.target}`, `kb=${f.kb}`, `why=${f.why}`);
  return [...told, ...items.kept.map((line) => `kept=${line}`), "checked=1"];
}

if (isMain(import.meta.url)) {
  const [word = "", ...args] = process.argv.slice(2);
  const answer = (lines: string[]) => writeSync(3, lines.map((l) => `${l}\n`).join(""));
  try {
    const { asked, rest } = parseAsked(args);
    if (word === "first") answer(await first(asked, rest, process.env));
    else if (word === "up") {
      const lines = up(asked, process.env);
      // A lease nobody was told of goes back: the script that asked never learns it has one.
      try {
        answer(lines);
      } catch (e) {
        if (lines.some((l) => l.startsWith("slot="))) releaseSlot(asked.loops ?? "", asked.name ?? "");
        throw e;
      }
    } else if (word === "downed") downed(asked);
    else if (word === "gc") answer(await gc(asked, rest, process.env));
    else if (word === "reclaim") answer(await reclaim(asked, rest, process.env));
    else throw new Error(`usage: unknown word ${word}`);
  } catch (e) {
    if (e instanceof Refused) writeSync(2, `${e.message}\n`);
    else if (!(e instanceof Ended))
      writeSync(2, `stack: stack-front.ts ${word} failed (${message(e)}); nothing was done\n`);
    process.exitCode = e instanceof Ended ? e.status : 1;
  }
}
