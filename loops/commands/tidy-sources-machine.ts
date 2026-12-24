// Tidy's facts about the machine: loose files in .loops/, the release folders and what uses them.
import { existsSync, lstatSync, readFileSync, readdirSync, readlinkSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { readRecords, recordLive, sessionsDirFor, sessionsDirOf } from "../sessions/door.ts";
import {
  type TidyLoose,
  type TidyRelease,
  type TidyReleases,
  newestReleases,
  tidyLimits,
} from "../build/door.ts";
import { configIn } from "../config/config.ts";
import { binLink, jobLabel, jobToolOf, releasesDir, where } from "../fleet/door.ts";
import { loadMachineConfig } from "../config/machine.ts";
import { pinIn } from "../config/project-pin.ts";
import { git, lines, messageOf, lexists, mtimeOf, type Probe } from "./tidy-read.ts";

const { RELEASE_NAME } = tidyLimits();

/**
 * One release folder's facts: worktree or clone, its owning clone, whether it is clean.
 * STAYS: it stays whatever its state (the newest, in use, or the keep set unknown), so no
 * git reads it (RISA-4038: a status a release, ~30 on a machine).
 */
function releaseFolder(name: string, path: string, stays = false) {
  const f: TidyRelease = { name, path, worktree: false, clean: false };
  try {
    f.worktree = !lstatSync(join(path, ".git")).isDirectory();
  } catch {
    // fallback: a removal stopped part-way can leave the folder without its .git.
    return { ...f, unclean: "it has no .git, so its state can't be read" };
  }
  if (stays) return { ...f, unclean: "not read: it stays" };
  if (f.worktree) {
    const common = git(path, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
    if (!common.ok || !common.out) return { ...f, unclean: "its owning clone can't be read" };
    f.owner = basename(common.out) === ".git" ? dirname(common.out) : common.out;
  }
  const status = git(path, ["status", "--porcelain"]);
  if (!status.ok) return { ...f, unclean: "its git status can't be read" };
  if (status.out) return { ...f, unclean: "it has uncommitted changes" };
  return { ...f, clean: true };
}

/**
 * The keep set: the release folders (by name) something on the machine uses, each
 * with why; `unknown` when any reading failed, so none is removed. DIR: the releases
 * folder; MAIN: this project's main checkout; CWDS: processCwds' reading (null: failed);
 * PROCS: processTable's (null: failed).
 */
function releaseKeep({
  main,
  env,
  now,
  dir,
  cwds,
  procs,
  probe,
}: {
  main: string;
  env: Record<string, string | undefined>;
  now: number;
  dir: string;
  cwds: { pid: number; cwd: string }[] | null;
  procs: Map<number, { ppid: number; args: string }> | null;
  probe?: Probe;
}): { keep: { name: string; why: string }[]; unknown?: string } {
  const keep: { name: string; why: string }[] = [];
  const fail = (unknown: string) => ({ keep, unknown });
  const add = (name: string | null, why: string) => {
    if (name) keep.push({ name: `v${name.replace(/^v/, "")}`, why });
  };
  let real = dir;
  try {
    real = realpathSync(dir);
  } catch {
    // fallback: the folder was read just before; its own path still matches.
  }
  const prefixes = [...new Set([dir, real])];
  /** The release folder PATH is inside, by name, or null. */
  const inDir = (path: string) => {
    for (const d of prefixes)
      if (path.startsWith(`${d}/`)) {
        const name = path.slice(d.length + 1).split("/")[0];
        return RELEASE_NAME.test(name) ? name : null;
      }
    return null;
  };

  // The risa link: a dangling one still names where it points.
  const link = binLink(env as NodeJS.ProcessEnv);
  if (link && lexists(link)) {
    let to;
    try {
      to = realpathSync(link);
    } catch {
      // fallback: a dangling link is read for where it points, next
      try {
        to = resolve(dirname(link), readlinkSync(link));
      } catch (e) {
        return fail(`the risa link ${link} can't be read (${messageOf(e)})`);
      }
    }
    add(inDir(to), `the risa link ${link} runs it`);
  }

  // The installed watchdog job: no host or no job file is no job. A config that doesn't load is neither:
  // read as no job, the release it runs would go.
  try {
    jobLabel();
  } catch (e) {
    return fail(`the watchdog job's name can't be read (${messageOf(e)})`);
  }
  const job = (() => {
    try {
      return where(env as NodeJS.ProcessEnv);
    } catch {
      // fallback: a host that runs no watchdog has no job
      return null;
    }
  })();
  if (job) {
    let text = null;
    try {
      text = readFileSync(job.file, "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT")
        return fail(`the watchdog job ${job.file} can't be read (${messageOf(e)})`);
    }
    const tool = text ? jobToolOf(job.kind, text) : null;
    if (tool) add(inDir(tool), `the watchdog job runs it`);
  }

  // Every worktree's pin of each configured project (a lane branched before a bump
  // keeps its older release); the releases' own worktrees skipped.
  let machine;
  try {
    machine = loadMachineConfig({ env });
  } catch (e) {
    return fail(`the machine config can't be read (${messageOf(e)})`);
  }
  const repos = [...new Set([main, ...(machine?.repos ?? []).map((r) => r.path)].filter(Boolean))];
  for (const repo of repos) {
    if (!existsSync(repo)) continue;
    const listed = git(repo, ["worktree", "list", "--porcelain"]);
    if (!listed.ok) return fail(`${repo}'s worktrees can't be listed`);
    for (const l of lines(listed.out)) {
      if (!l.startsWith("worktree ")) continue;
      const wt = l.slice("worktree ".length);
      if (inDir(wt) || !existsSync(wt)) continue;
      let pin;
      try {
        if (inDir(realpathSync(wt))) continue;
        const file = configIn(wt);
        pin = file ? pinIn(file) : null;
      } catch (e) {
        return fail(`${wt}'s pin can't be read (${messageOf(e)})`);
      }
      if (pin) add(pin, `${wt} pins it`);
    }
  }

  // Each live session's release, from its record.
  const recordDirs = new Set([sessionsDirFor(main, env), ...repos.map(sessionsDirOf)]);
  for (const d of recordDirs) {
    let records;
    try {
      records = readRecords(d);
    } catch (e) {
      return fail(`the session records in ${d} can't be read (${messageOf(e)})`);
    }
    for (const { name, record } of records) {
      if (!recordLive(record, { now, ...(probe ? { probe } : {}) })) continue;
      if (!record.release) return fail(`the live session ${name} records no release`);
      add(String(record.release), `the live session ${name} started from it`);
    }
  }

  // The processes: each one's working folder, and the folders its command line names.
  if (!cwds) return fail("the processes' working folders can't be read (lsof failed or left a claude out)");
  for (const c of cwds) add(inDir(c.cwd), `pid ${c.pid} works in it`);
  if (!procs) return fail("the process list can't be read (ps failed)");
  const escaped = (d: string) => d.replace(/[.*+?^$|()[\]{}\\]/g, "\\$&");
  const named = prefixes.map((d) => new RegExp(`${escaped(d)}/(v\\d+\\.\\d+\\.\\d+)(?=/|\\s|$)`, "g"));
  for (const [pid, p] of procs)
    for (const re of named) for (const m of p.args.matchAll(re)) add(m[1], `pid ${pid} runs it`);
  return { keep };
}

/**
 * The release folders (v<major>.<minor>.<patch> in releasesDir; other names skipped)
 * with their facts, and the keep set (releaseKeep). Undefined when there's no releases
 * folder, and under Vitest without RISA_RELEASES_DIR: a test never reads the machine's.
 */
export function collectReleases({
  main,
  env = process.env,
  now = Date.now(),
  cwds,
  procs,
  probe = undefined,
}: {
  main: string;
  env?: Record<string, string | undefined>;
  now?: number;
  cwds: { pid: number; cwd: string }[] | null;
  procs: Map<number, { ppid: number; args: string }> | null;
  probe?: Probe;
}): TidyReleases | undefined {
  if (env.VITEST && !env.RISA_RELEASES_DIR) return undefined;
  const dir = releasesDir(env);
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    // fallback: no releases folder
    return undefined;
  }
  const found = names.sort().filter((name) => {
    try {
      return RELEASE_NAME.test(name) && lstatSync(join(dir, name)).isDirectory();
    } catch {
      // fallback: a folder gone since the listing is no release
      return false;
    }
  });
  if (!found.length) return { dir, folders: [], keep: [] };
  // The keep set first: a folder that stays whatever its state isn't read (tidy.ts releaseFindings).
  const kept = releaseKeep({ main, env, now, dir, cwds, procs, probe });
  const newest = newestReleases(found);
  const inUse = new Set(kept.keep.map((k) => k.name));
  const folders = found.map((name) =>
    releaseFolder(name, join(dir, name), !!kept.unknown || newest.has(name) || inUse.has(name)),
  );
  return { dir, folders, ...kept };
}

/** A directory entry as `readdirSync` gives it `withFileTypes`. */
type Entry = { name: string; isDirectory(): boolean; isFile(): boolean; isSymbolicLink(): boolean };

/**
 * The top level of LOOPS (the main checkout's .loops/), dot-named entries left
 * out: each file (a symlink counts as one) with its age, each folder with whether
 * `git worktree list --porcelain` (LISTED, git()'s result) registers it; a failed
 * listing makes it null (unknown, so kept). Sockets and the like are left out.
 */
export function collectLooseFiles(
  loops: string,
  listed: { ok: boolean; out: string },
  now: number,
): TidyLoose[] {
  const entries = (() => {
    try {
      return readdirSync(loops, { withFileTypes: true });
    } catch {
      // fallback: an unreadable .loops/ lists nothing
      return [];
    }
  })();
  const real = (p: string) => {
    try {
      return realpathSync(p);
    } catch {
      // fallback: a folder gone since is known by its own path
      return p;
    }
  };
  const registered = listed.ok
    ? new Set(
        lines(listed.out)
          .filter((l) => l.startsWith("worktree "))
          .map((l) => real(l.slice("worktree ".length))),
      )
    : null;
  return entries.flatMap((e: Entry) => {
    if (e.name.startsWith(".")) return [];
    const path = join(loops, e.name);
    if (e.isDirectory())
      return [{ name: e.name, path, dir: true, worktree: registered && registered.has(real(path)) }];
    if (!e.isFile() && !e.isSymbolicLink()) return [];
    const mtime = mtimeOf(path);
    return [
      {
        name: e.name,
        path,
        dir: false,
        ageSecs: mtime === null ? null : Math.max(0, Math.round((now - mtime) / 1000)),
      },
    ];
  });
}
