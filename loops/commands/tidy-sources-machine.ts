// Tidy's facts about the machine: loose files in .loops/, the release folders and what uses them.
import { existsSync, lstatSync, readFileSync, readdirSync, readlinkSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { readRecords, recordLive, sessionsDirFor, sessionsDirOf } from "../sessions/door.ts";
import type { collectFacts } from "./inventory-facts.ts";
import {
  type TidyLoose,
  type TidyPictures,
  type TidySentFiles,
  type TidyPreviews,
  type TidyRelease,
  type TidyReleases,
  newestReleases,
  tidyLimits,
} from "../build/door.ts";
import { factList, runHook } from "../config/hooks.ts";
import { configIn } from "../config/config.ts";
import { autostartHost, serviceHost } from "../config/host.ts";
import { binLink, execWord, releasesDir, unitText, xml } from "../fleet/door.ts";
import { loadMachineConfig } from "../config/machine.ts";
import { pinIn } from "../config/project-pin.ts";
import { isTree } from "../landing/door.ts";
import { stalePictures, staleStaged } from "../messaging/door.ts";
import { stalePreviews } from "../preview/store.ts";
import { defaultHub, hubConfigured } from "../store/live-backend.ts";
import { git, lines, ageSecs, messageOf, lexists, mtimeOf, type Probe } from "./tidy-read.ts";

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

/** What a keep source is given: the reading's own facts, the release a path is in, and where a use is noted. */
type Uses = {
  main: string;
  env: Record<string, string | undefined>;
  now: number;
  cwds: { pid: number; cwd: string }[] | null;
  procs: Map<number, { ppid: number; args: string }> | null;
  probe?: Probe;
  /** the releases folder's paths: as named, and real */
  prefixes: string[];
  /** The release folder PATH is inside, by name, or null. */
  inDir: (path: string) => string | null;
  add: (name: string | null, why: string) => void;
};

/** Reads the releases a text names, each by a path under one of PREFIXES. */
function releaseNames(prefixes: string[]): (text: string) => string[] {
  const escaped = (d: string) => d.replace(/[.*+?^$|()[\]{}\\]/g, "\\$&");
  const res = [...new Set(prefixes)].map(
    (d) => new RegExp(`${escaped(d)}/(v\\d+\\.\\d+\\.\\d+)(?=[/\\s<"']|$)`, "g"),
  );
  return (text) => res.flatMap((re) => [...text.matchAll(re)].map((m) => m[1]!));
}

/** The risa link: a dangling one still names where it points. */
function linkUses({ env, inDir, add }: Uses): string | undefined {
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
        return `the risa link ${link} can't be read (${messageOf(e)})`;
      }
    }
    add(inDir(to), `the risa link ${link} runs it`);
  }
  return undefined;
}

/** The launchd plists and systemd services of DIR; none when it isn't there. */
function jobFiles(dir: string): string[] {
  try {
    return readdirSync(dir)
      .filter((f: string) => /\.(?:plist|service)$/.test(f))
      .map((f: string) => join(dir, f));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
}

/**
 * The host's jobs: every project's watchdog, dispatcher and services, by the releases their files
 * name (RISA-5316: only this project's watchdog was read, so another's lost its launcher). A host that
 * runs no jobs has none. A file that can't be read leaves the keep set unknown.
 */
function jobUses({ env, prefixes, add }: Uses): string | undefined {
  const dirs = (() => {
    try {
      const services = serviceHost(env as NodeJS.ProcessEnv);
      return [autostartHost(env as NodeJS.ProcessEnv).dir, dirname(services.fileOf("any"))];
    } catch {
      // fallback: a host that runs no jobs
      return [];
    }
  })();
  // A path as each kind of file writes it: plain, in a plist, in a unit's setting, in its command line.
  const written = [(p: string) => p, xml, unitText, (p: string) => execWord(p).slice(1, -1)];
  const named = releaseNames(prefixes.flatMap((p) => written.map((as) => as(p))));
  for (const dir of new Set(dirs)) {
    let files: string[];
    try {
      files = jobFiles(dir);
    } catch (e) {
      return `the jobs in ${dir} can't be read (${messageOf(e)})`;
    }
    for (const file of files) {
      try {
        for (const name of named(readFileSync(file, "utf8"))) add(name, `the job ${file} runs it`);
      } catch (e) {
        // Gone since the listing, or a link to nothing: no job. The ones after it are still read.
        if ((e as NodeJS.ErrnoException).code !== "ENOENT")
          return `the job ${file} can't be read (${messageOf(e)})`;
      }
    }
  }
  return undefined;
}

/**
 * Every worktree's pin of each configured project (a lane branched before a bump
 * keeps its older release); the releases' own worktrees skipped.
 */
function pinUses({ inDir, add }: Uses, repos: string[]): string | undefined {
  for (const repo of repos) {
    if (!existsSync(repo)) continue;
    const listed = git(repo, ["worktree", "list", "--porcelain"]);
    if (!listed.ok) return `${repo}'s worktrees can't be listed`;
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
        return `${wt}'s pin can't be read (${messageOf(e)})`;
      }
      if (pin) add(pin, `${wt} pins it`);
    }
  }
  return undefined;
}

/** Each live session's release, from its record. */
function sessionUses({ main, env, now, probe, add }: Uses, repos: string[]): string | undefined {
  const recordDirs = new Set([sessionsDirFor(main, env), ...repos.map(sessionsDirOf)]);
  for (const d of recordDirs) {
    let records;
    try {
      records = readRecords(d);
    } catch (e) {
      return `the session records in ${d} can't be read (${messageOf(e)})`;
    }
    for (const { name, record } of records) {
      if (!recordLive(record, { now, ...(probe ? { probe } : {}) })) continue;
      if (!record.release) return `the live session ${name} records no release`;
      add(String(record.release), `the live session ${name} started from it`);
    }
  }
  return undefined;
}

/** The processes: each one's working folder, and the folders its command line names. */
function processUses({ cwds, procs, prefixes, inDir, add }: Uses): string | undefined {
  if (!cwds) return "the processes' working folders can't be read (lsof failed or left a claude out)";
  for (const c of cwds) add(inDir(c.cwd), `pid ${c.pid} works in it`);
  if (!procs) return "the process list can't be read (ps failed)";
  const named = releaseNames(prefixes);
  for (const [pid, p] of procs) for (const name of named(p.args)) add(name, `pid ${pid} runs it`);
  return undefined;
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
  let real = dir;
  try {
    real = realpathSync(dir);
  } catch {
    // fallback: the folder was read just before; its own path still matches.
  }
  const prefixes = [...new Set([dir, real])];
  const inDir = (path: string) => {
    for (const d of prefixes)
      if (path.startsWith(`${d}/`)) {
        const name = path.slice(d.length + 1).split("/")[0];
        return RELEASE_NAME.test(name) ? name : null;
      }
    return null;
  };
  const add = (name: string | null, why: string) => {
    if (name) keep.push({ name: `v${name.replace(/^v/, "")}`, why });
  };
  const uses: Uses = { main, env, now, cwds, procs, probe, prefixes, inDir, add };
  const withRepos = () => {
    let machine;
    try {
      machine = loadMachineConfig({ env });
    } catch (e) {
      return `the machine config can't be read (${messageOf(e)})`;
    }
    const repos = [...new Set([main, ...(machine?.repos ?? []).map((r) => r.path)].filter(Boolean))];
    return pinUses(uses, repos) ?? sessionUses(uses, repos);
  };
  // In this order: what is said is the first reading that failed.
  const unknown = linkUses(uses) ?? jobUses(uses) ?? withRepos() ?? processUses(uses);
  return unknown === undefined ? { keep } : { keep, unknown };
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
  // The keep set first: a folder that stays whatever its state isn't read (build/tidy-machine.ts releases).
  const kept = releaseKeep({ main, env, now, dir, cwds, procs, probe });
  const newest = newestReleases(found);
  const inUse = new Set(kept.keep.map((k) => k.name));
  const folders = found.map((name) =>
    releaseFolder(name, join(dir, name), !!kept.unknown || newest.has(name) || inUse.has(name)),
  );
  return { dir, folders, ...kept };
}

/** How long the hub has to say how many pictures are strays, or copies of sent files past their days. */
const STRAYS_MS = 10_000;

/** The messages' pictures that may go, here and on the hub ENV names, where it names one. */
export function collectPictures({
  env = process.env,
  now = Date.now(),
}: {
  env?: NodeJS.ProcessEnv;
  now?: number;
}): TidyPictures {
  const found: TidyPictures = { files: [], strays: 0, unread: [] };
  try {
    found.files = stalePictures(env, now).map(({ path, kind, ageMs }) => ({
      path,
      kind,
      ageSecs: Math.round(ageMs / 1000),
    }));
  } catch (e) {
    found.unread.push({ what: "the messages' pictures on this machine", why: messageOf(e) });
  }
  if (!hubConfigured(env)) return found;
  try {
    found.strays = defaultHub(env, { timeoutMs: STRAYS_MS })("console.strays");
  } catch (e) {
    found.unread.push({ what: "the messages' pictures on the hub", why: messageOf(e) });
  }
  return found;
}

/** The copies of files agents sent the user that may go, here and on the hub ENV names, where it names one. */
export function collectSentFiles({
  env = process.env,
  now = Date.now(),
}: {
  env?: NodeJS.ProcessEnv;
  now?: number;
}): TidySentFiles {
  const found: TidySentFiles = { files: [], copies: 0, unread: [] };
  try {
    found.files = staleStaged(env, now).map(({ path, kind, ageMs }) => ({
      path,
      kind,
      ageSecs: Math.round(ageMs / 1000),
    }));
  } catch (e) {
    found.unread.push({ what: "the sent files on this machine", why: messageOf(e) });
  }
  if (!hubConfigured(env)) return found;
  try {
    found.copies = defaultHub(env, { timeoutMs: STRAYS_MS })("files.stale");
  } catch (e) {
    found.unread.push({ what: "the sent files on the hub", why: messageOf(e) });
  }
  return found;
}

/** The previews on this machine that may go. */
export function collectPreviews({
  env = process.env,
  now = Date.now(),
}: {
  env?: NodeJS.ProcessEnv;
  now?: number;
}): TidyPreviews {
  try {
    const stale = stalePreviews(env, now);
    return {
      stale: stale.map(({ path, kind, ageMs }) => ({ path, kind, ageSecs: Math.round(ageMs / 1000) })),
    };
  } catch (e) {
    return { stale: [], unread: messageOf(e) };
  }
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

/** The slot and lease tickets, each with its age. */
export function ticketFacts(base: ReturnType<typeof collectFacts>, now: number) {
  return (base.locks ?? [])
    .filter((l) => ["slot", "lease"].includes(l.kind))
    .map((l) => ({
      kind: l.kind,
      path: l.path,
      alive: l.alive,
      holder: l.holder,
      pid: l.pid ?? null,
      ageSecs: ageSecs(l.path, now),
    }));
}

/**
 * What the hooks say is left over: test databases no worktree owns (by name alone, B-440), and the stack's data
 * no worktree's stack uses, or why that wasn't read.
 */
export function leftovers(
  worktrees: { name: string; stack?: string | null }[],
  base: ReturnType<typeof collectFacts>,
  loops: string,
  env: NodeJS.ProcessEnv,
) {
  // A landing's own worktree is no topic's, but a check may have a database there now.
  const names = [
    ...worktrees.map((w) => w.name),
    ...(existsSync(loops) ? readdirSync(loops).filter(isTree) : []),
  ];
  const testDbOrphans = factList("orphan", runHook("testDb", ["orphans", ...names], { env }).out);
  // Only when every stack is known: a failed stackReady could drop a stack in
  // use from the projects, and a failed listing may be partial.
  const projects = worktrees.flatMap((w) => (w.stack ? [w.stack] : []));
  const unknownStacks = base.worktrees.filter((w) => w.stackFailed).map((w) => w.name);
  const left = unknownStacks.length ? null : runHook("stackLeftovers", projects, { env });
  const volumesSkipped = unknownStacks.length
    ? `the stackReady hook failed for ${unknownStacks.join(", ")}, so which stacks are in use is unknown`
    : left && !left.ok && left.status !== 127
      ? `the stackLeftovers hook failed${left.err ? ` (${left.err.split("\n")[0]})` : ""}`
      : undefined;
  const volumes = (left?.ok ? factList("volume", left.out) : []).map((l) => {
    const [name, , ...why] = l.split(" ");
    return { name, why: why.join(" ") };
  });
  return { testDbOrphans, volumes, volumesSkipped };
}

/** The browser checks' hang logs, each with its age. */
export function hangLogFacts(loops: string, now: number) {
  const hangs = join(loops, ".browser-hangs");
  return existsSync(hangs)
    ? readdirSync(hangs)
        .filter((f: string) => f.endsWith(".log"))
        .map((f: string) => ({ path: join(hangs, f), ageSecs: ageSecs(join(hangs, f), now) ?? 0 }))
    : [];
}
