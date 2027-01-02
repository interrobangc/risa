// What `tidy --yes` does about each safe finding, through whoever owns it.
import { spawnSync } from "node:child_process";
import { existsSync, renameSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { dropRecordIf, liveState, readRecord, sessionsDirFor, writeRecord } from "../sessions/door.ts";
import type { SessionRecord } from "../sessions/door.ts";
import { type Finding, tidyLimits } from "../build/door.ts";
import { runHook } from "../config/hooks.ts";
import { dropStale } from "../queueing/door.ts";
import { dropStalePictures, dropStaleStaged } from "../messaging/door.ts";
import { dropStalePreviews } from "../preview/store.ts";
import { defaultHub } from "../store/live-backend.ts";
import { clearSentAsks } from "../attention/asks-import.ts";
import { TS_HOOK_ARGS } from "../shared/ts-hook-args.ts";
import { git, lexists, mtimeOf } from "./tidy-read.ts";
import { newestMtime, sessionNameHeld } from "./tidy-sources-work.ts";

const { LOOSE_FILE_DAYS, SESSION_TMP_SECS } = tidyLimits();

const HERE = dirname(fileURLToPath(import.meta.url));

/**
 * Removes the release folder F.path: a worktree (F.owner its clone) with `git worktree
 * remove --force` then `git worktree prune`, both in the owning clone; a clone's folder
 * deleted. "removed", "gone" (already gone, or gone after a failed removal: another
 * tidy raced it), or "failed". GIT runs git in a folder (injectable for tests).
 */
export function removeRelease(
  f: { path?: string; owner?: string },
  {
    git: gitIn = (cwd: string, args: string[]) =>
      spawnSync("git", ["-C", cwd, ...args], { stdio: ["ignore", "inherit", "inherit"] }).status === 0,
  } = {},
) {
  const path = f.path ?? "";
  const there = () => lexists(path);
  if (!path) return "failed";
  if (!there()) {
    if (f.owner && existsSync(f.owner)) gitIn(f.owner, ["worktree", "prune"]);
    return "gone";
  }
  let ok = false;
  if (f.owner) {
    ok = gitIn(f.owner, ["worktree", "remove", "--force", path]);
    if (existsSync(f.owner)) gitIn(f.owner, ["worktree", "prune"]);
  } else
    try {
      rmSync(path, { recursive: true, force: true });
      ok = true;
    } catch (e) {
      console.error(String(e));
    }
  if (ok && !there()) return "removed";
  return there() ? "failed" : "gone";
}

/**
 * Removes the machine-wide lease at PATH (<root>/<kind>/<N>) through queueing's dropStale, which
 * reads its holder again, so a lease taken again since tidy's snapshot stays. "removed" when it's
 * gone, "kept" when it's still there (its holder runs, a live taker that joined it has it now, or
 * another is taking it over), "failed" when it couldn't be.
 */
export function removeLease(path: string) {
  try {
    return dropStale(path) === "removed" ? "removed" : "kept";
  } catch (e) {
    console.error(`tidy: letting go of the lease ${path} failed: ${(e as Error).message}`);
    return "failed";
  }
}

/**
 * Deletes the local branch NAME in the main checkout with `git branch -d`:
 * "removed", "gone" when it was already deleted (another tidy raced it), or
 * "refused" when -d kept it (not merged where git looks), stderr with why.
 */
export function deleteBranch(main: string, name: string) {
  const exists = () => git(main, ["rev-parse", "--verify", "--quiet", `refs/heads/${name}`]).ok;
  if (!exists()) return { result: "gone", err: "" };
  const r = spawnSync("git", ["-C", main, "branch", "-d", name], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (r.status === 0) return { result: "removed", err: "" };
  return exists() ? { result: "refused", err: (r.stderr ?? "").trim() } : { result: "gone", err: "" };
}

/** What an act is given: the main checkout, its label, how it says it went, and where a refused branch is asked about. */
type Acting = {
  main: string;
  env: Record<string, string | undefined>;
  ask: Finding[];
  label: string;
  /** Runs FN and says so: DONE, or a failure, which is counted. */
  step: (label: string, fn: () => boolean, done?: string) => void;
  /** Counts N failures already said. */
  failed: (n: number) => void;
  /** ARGS in the main checkout, their output this one's; whether they passed. */
  sh: (args: string[]) => boolean;
};

const hook = (name: string, args: string[]) => {
  const r = runHook(name, args);
  if (r.out) console.log(r.out);
  if (r.err) console.error(r.err);
  return r.ok;
};

const removePath = (f: Finding, { label, step }: Acting) =>
  step(label, () => {
    rmSync(f.path ?? f.target, { recursive: true, force: true });
    return true;
  });

/** One act does for every finding of these: the others are then already gone. */
const ONCE = [
  "remote",
  "quarantine",
  "picture",
  "picture-strays",
  "sent-file",
  "sent-file-copies",
  "preview",
];

/** What each kind of finding goes by. */
const ACTS: Record<string, (f: Finding, on: Acting) => void> = {
  worktree(f, { label, step, sh }) {
    step(label, () => sh(["bash", join(HERE, "rm.sh"), f.target]));
  },
  "test-db"(f, { label, step }) {
    step(label, () => hook("testDb", ["drop-db", f.target]));
  },
  remote(_f, { main, step, sh }) {
    step("stale remote-tracking refs (git fetch --prune)", () =>
      sh(["git", "-C", main, "fetch", "--prune", "--quiet", "origin"]),
    );
  },
  "ci-ref"(f, { main, label, step, sh }) {
    // Only while it's still at the commit we saw: a newer request's push stays.
    step(label, () =>
      sh([
        "git",
        "-C",
        main,
        "push",
        `--force-with-lease=refs/heads/${f.target}:${f.sha ?? ""}`,
        "origin",
        `:refs/heads/${f.target}`,
      ]),
    );
  },
  quarantine(_f, { main, step }) {
    // One write removes every finished entry; the others are then already gone.
    step(
      "quarantine entries whose item is done",
      () =>
        spawnSync(process.execPath, [...TS_HOOK_ARGS, join(HERE, "backlog-front.ts"), "ci-file"], {
          cwd: main,
          input: '{"findings":[]}',
          stdio: ["pipe", "ignore", "inherit"],
        }).status === 0,
    );
  },
  archive(f, { main, step }) {
    // One backlog commit, and only the ids sorted as safe.
    step(
      f.target,
      () =>
        // No ids would mean "everything finished", which isn't what was sorted.
        !!f.ids?.length &&
        spawnSync(process.execPath, [...TS_HOOK_ARGS, join(HERE, "backlog-front.ts"), "archive", ...f.ids], {
          cwd: main,
          stdio: ["ignore", "inherit", "inherit"],
        }).status === 0,
      "archived",
    );
  },
  "registry-archive"(f, { main, step }) {
    // One backlog commit; prd archive itself keeps a row whose prd/ worktree is back.
    step(
      f.target,
      () =>
        spawnSync(process.execPath, [...TS_HOOK_ARGS, join(HERE, "backlog-front.ts"), "prd", "archive"], {
          cwd: main,
          stdio: ["ignore", "inherit", "inherit"],
        }).status === 0,
      "archived",
    );
  },
  volume(f, { label, step }) {
    step(label, () => hook("stackLeftovers", ["remove", "volume", f.target]));
  },
  lease(f, { label, step }) {
    // Through queueing's dropStale, never from the snapshot: a lease retaken
    // since it was read is live again and stays (B-442).
    const r = removeLease(f.target);
    if (r === "kept")
      console.log(`kept ${label}: its holder is running again, or another taker is taking it over`);
    else step(label, () => r === "removed");
  },
  job(f, { label, step }) {
    // The log and result first: a failure leaves the record, its handle.
    step(label, () => {
      for (const p of f.paths ?? []) rmSync(p, { recursive: true, force: true });
      return true;
    });
  },
  asks(f, { label, failed }) {
    // A running move or a hub that can't be read: the next run; neither fails.
    let r: ReturnType<typeof clearSentAsks>;
    try {
      r = clearSentAsks(f.target);
    } catch (e) {
      console.error(String(e));
      console.error(`couldn't remove ${label} (see above)`);
      failed(1);
      return;
    }
    if (r.moving) console.log(`${label}: a move is running: left for the next run`);
    else if (r.hub) console.log(`${label}: the hub can't be read: left for the next run`);
    else {
      console.log(`removed ${label} (${r.deleted} sent ask file${r.deleted === 1 ? "" : "s"})`);
      const before = new Set(f.kept ?? []);
      for (const id of r.kept)
        if (!before.has(id)) console.log(`kept ${join(f.target, `${id}.json`)}: the hub doesn't hold it`);
    }
  },
  release(f, { label, step }) {
    // Gone already, or by a racing removal (another project's tidy): done.
    const r = removeRelease(f);
    if (r === "gone") console.log(`removed ${label} (already gone)`);
    else step(label, () => r === "removed");
  },
  branch(f, { main, label, ask }) {
    const r = deleteBranch(main, f.target);
    if (r.result === "removed") console.log(`removed ${label}`);
    else if (r.result === "gone") console.log(`removed ${label} (already gone)`);
    else {
      console.log(`kept ${label}: git branch -d refused it, so it is asked about`);
      ask.push({
        kind: "branch",
        target: f.target,
        why: `no worktree, its tip is in the trunk, but git branch -d refused it${r.err ? ` (${r.err.split("\n")[0]})` : ""}`,
      });
    }
  },
  "session-tmp"(f, { main, env, label, step }) {
    // Written to since it was read: a session took the name again; it stays.
    if (
      (newestMtime(f.path ?? "", { after: Date.now() - SESSION_TMP_SECS * 1000 }) ?? 0) >
      Date.now() - SESSION_TMP_SECS * 1000
    )
      console.log(`kept ${label}: written to since it was read`);
    // Asked again: a reopen's claim or record doesn't change the folder's mtime.
    else if (sessionNameHeld(f.target, { main, env }) !== false)
      console.log(`kept ${label}: a session holds the name again`);
    else
      step(label, () => {
        if (!f.path) return false;
        // Out of the way first: a session that takes the name meanwhile makes a folder this doesn't delete.
        const aside = join(dirname(f.path), `.tidy-${process.pid}-${f.target}`);
        renameSync(f.path, aside);
        rmSync(aside, { recursive: true, force: true });
        return true;
      });
  },
  loose(f, { label, step }) {
    // Written to since it was read: in use again, it stays; gone already is done.
    const mtime = mtimeOf(f.path ?? f.target);
    if (mtime === null) console.log(`removed ${label} (already gone)`);
    else if (mtime > Date.now() - LOOSE_FILE_DAYS * 86400_000)
      console.log(`kept ${label}: written to since it was read`);
    else
      step(label, () => {
        rmSync(f.path ?? f.target, { force: true });
        return true;
      });
  },
  ended(f, { main, env, label, step }) {
    markEnded(sessionsDirFor(main, env), f, label, step);
  },
  record(f, { main, env, label, step }) {
    // Opened since it was listed, it stays: a run the dispatcher noted (`lastUp`) dates the session's next outage.
    const idle = (r: SessionRecord) => !r.lastUp && liveState(r).state === "dead";
    let gone: boolean;
    try {
      gone = dropRecordIf(sessionsDirFor(main, env), f.target, idle);
    } catch (e) {
      return step(label, () => {
        throw e;
      });
    }
    if (!gone) return console.log(`kept ${label}: opened since it was read`);
    step(label, () => true);
  },
  picture(_f, { env, step }) {
    // Judged again now, by the rule they were listed by.
    step("the old and half-written pictures of messages", () => {
      dropStalePictures(env as NodeJS.ProcessEnv);
      return true;
    });
  },
  preview(_f, { env, step }) {
    // Judged again now, by the rule they were listed by.
    step("the previews past their days", () => {
      dropStalePreviews(env as NodeJS.ProcessEnv);
      return true;
    });
  },
  "picture-strays"(f, { env, label, step }) {
    step(label, () => {
      defaultHub(env as NodeJS.ProcessEnv)("console.sweep");
      return true;
    });
  },
  "sent-file"(_f, { env, step }) {
    // Judged again now, by the rule they were listed by.
    step("the old and half-written copies of sent files", () => {
      dropStaleStaged(env as NodeJS.ProcessEnv);
      return true;
    });
  },
  "sent-file-copies"(f, { env, label, step }) {
    step(label, () => {
      defaultHub(env as NodeJS.ProcessEnv)("files.expire");
      return true;
    });
  },
  "hang-log": removePath,
  slot: removePath,
};

/**
 * Removes the safe findings; returns how many failed. A branch `git branch -d`
 * refuses is kept and added to ASK, without failing.
 */
export function act(
  safe: Finding[],
  main: string,
  ask: Finding[] = [],
  env: Record<string, string | undefined> = process.env,
) {
  let count = 0;
  const failed = (n: number) => void (count += n);
  const step: Acting["step"] = (label, fn, done = "removed") => {
    let ok = false;
    try {
      ok = fn();
    } catch (e) {
      console.error(String(e));
    }
    if (ok) return console.log(`${done} ${label}`);
    console.error(`couldn't remove ${label} (see above)`);
    failed(1);
  };
  const sh = (args: string[]) =>
    spawnSync(args[0], args.slice(1), { cwd: main, stdio: ["ignore", "inherit", "inherit"] }).status === 0;
  // The sessions' temp folders last: reading and deleting a big one takes long, and all else was judged by the
  // list just made (RISA-4746).
  const isTmp = (f: Finding) => f.kind === "session-tmp";
  const did = new Set<string>();
  for (const f of [...safe.filter((f) => !isTmp(f)), ...safe.filter(isTmp)]) {
    const label = `${f.kind} ${f.target}`;
    if (!Object.hasOwn(ACTS, f.kind)) {
      console.error(`tidy: no way to remove ${label}`);
      failed(1);
    } else if (!ONCE.includes(f.kind) || !did.has(f.kind)) {
      did.add(f.kind);
      ACTS[f.kind](f, { main, env, ask, label, step, failed, sh });
    }
  }
  return count;
}

/**
 * Sets `ended` on a dead headless record's file (record.ts writeRecord), only while its pid is
 * the finding's and a second liveState, made now, still finds it dead: a session the daemon
 * resumed since the read stays open, and one that took the name again keeps its record.
 */
function markEnded(
  dir: string,
  f: Finding,
  label: string,
  step: (label: string, fn: () => boolean, done?: string) => void,
) {
  const name = f.target;
  const record = readRecord(dir, name);
  if (!record || record.ended) return console.log(`marked ${label} (already ended)`);
  if (record.pid !== f.pid)
    return console.log(`kept ${label}: its record names another pid since it was read`);
  const state = liveState(record).state;
  if (state !== "dead")
    return console.log(
      `kept ${label}: ${state === "live" ? "it runs again" : "its state can't be read now"}`,
    );
  step(
    label,
    () => !!writeRecord(dir, name, { ended: new Date().toISOString() }, { ifPid: f.pid }),
    "marked ended",
  );
}
