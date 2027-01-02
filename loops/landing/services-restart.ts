// The restart of this machine's services on landed code, asked of jobs (service-landed.ts): after a landing here
// (land-after-acts.ts), and for what the main checkout took from origin, a landing of another machine's, which no step
// of a landing here follows (RISA-6403; the dispatcher's step-services.ts).
import { spawnSync } from "node:child_process";
import { statSync } from "node:fs";
import { join } from "node:path";
import { noticesDirOf } from "../attention/door.ts";
import { isDocsFile } from "../package-diff.ts";
import { servicesBehind } from "../jobs/door.ts";
import { processLive } from "../shared/live.ts";
import { JournalDown, journalOf, landingPids } from "./journal-store.ts";
import { needsInstall } from "./land-after.ts";

const LOOPS = join(import.meta.dirname, "..");
/** How long one git read may take. */
const GIT_LIMIT_MS = 10_000;

const quoted = (s: string) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replaceAll("'", `'\\''`)}'`);

/** Asks for the restart of MAIN's services on SHA, or, with SKIP, has a notice say why there is none; what was said. */
export function requestRestart(at: { main: string; sha: string; skip?: string; env: NodeJS.ProcessEnv }): {
  ok: boolean;
  out: string;
} {
  const { main, sha, skip, env } = at;
  // Commands for the waiter, which runs them long after this: one prints the release to restart from, one posts
  // the notice piped to it.
  const rootFrom = `node ${quoted(join(LOOPS, "fleet/service-root.ts"))} ${quoted(main)}`;
  const notify = `env -u RISA_SESSION node ${quoted(join(LOOPS, "attention/notice.ts"))} notice "$(cat)" --for 360`;
  const words = ["--main", main, "--sha", sha, "--root-from", rootFrom, "--notify", notify];
  const r = spawnSync(
    "node",
    [join(LOOPS, "jobs/service-landed.ts"), "request", ...words, ...(skip ? ["--skip", skip] : [])],
    {
      env: { ...env, RISA_NOTICES_DIR: noticesDirOf(main, env) },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  return { ok: r.status === 0, out: `${r.stdout ?? ""}${r.stderr ?? ""}`.trim() };
}

const LOCKFILE = "pnpm-lock.yaml";
const mtimeOf = (file: string) => statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0;

/**
 * Whether CHANGED leaves MAIN with an install to run. With a lockfile (LOCKED: git has one) that alone says: a
 * package.json changed beside an unchanged one installs nothing new, and an install since it changed has done it.
 */
function installOwed(main: string, changed: string[], locked: boolean): boolean {
  if (!needsInstall(changed)) return false;
  if (!locked) return true;
  return (
    changed.includes(LOCKFILE) &&
    mtimeOf(join(main, "node_modules", ".modules.yaml")) < mtimeOf(join(main, LOCKFILE))
  );
}

/** Whether a landing of MAIN's may be under way here: it asks for the restart itself, past its install. */
function landingHere(main: string, env: NodeJS.ProcessEnv): boolean {
  try {
    const records = journalOf({ env, root: join(main, ".loops") }).list();
    return [...landingPids(records)].some((pid) => processLive(pid));
  } catch (e) {
    if (!(e instanceof JournalDown)) throw e;
    // fallback: a journal that can't be read may hold one; asked again next time
    return true;
  }
}

/**
 * Asks for the restart of MAIN's services that run older code than its HEAD, where HEAD is TRUNK's and origin has it:
 * never for a commit of the user's own. ASKED: the HEAD this was last settled for. Returns the HEAD settled now, with
 * what to say of it, or null: nothing to do, or not yet. A change of ordinary docs restarts nothing, as at a landing;
 * nothing installs here, so one that needs the install is told and left to a person.
 */
export function restartPulled(at: {
  main: string;
  trunk: string;
  asked: string | undefined;
  env: NodeJS.ProcessEnv;
  behind?: typeof servicesBehind;
  ask?: typeof requestRestart;
  landing?: typeof landingHere;
}): { head: string; said: string } | null {
  const {
    main,
    trunk,
    asked,
    env,
    behind = servicesBehind,
    ask = requestRestart,
    landing = landingHere,
  } = at;
  const found = behind(main, env);
  if (!found || found.head === asked) return null;
  const { head, services } = found;
  const git = (...args: string[]) => {
    const r = spawnSync("git", ["-C", main, ...args], { encoding: "utf8", timeout: GIT_LIMIT_MS });
    return r.status === 0 ? r.stdout.trim() : null;
  };
  if (git("symbolic-ref", "-q", "HEAD") !== `refs/heads/${trunk}`) return null;
  if (git("merge-base", "--is-ancestor", head, `refs/remotes/origin/${trunk}`) === null) return null;
  if (landing(main, env)) return null;
  // A commit git no longer knows leaves it unsaid what changed: that is code.
  const lists = services.map(({ sha }) => git("diff", "--name-only", "--no-renames", sha, head));
  const changed = lists.flatMap((l) => l?.split("\n").filter(Boolean) ?? []);
  if (!lists.includes(null) && changed.every(isDocsFile)) return { head, said: "" };
  const names = services.map((s) => s.name).join(", ");
  const locked = git("ls-files", "--error-unmatch", LOCKFILE) !== null;
  const skip = installOwed(main, changed, locked)
    ? `${names}: ${trunk} came from origin with changed dependencies; install them in ${main}, then \`risa service restart <name>\` for each`
    : "";
  const r = ask({ main, sha: head, skip, env });
  if (!r.ok) throw new Error(`the restart of ${names} couldn't be asked for (${r.out || "no reason given"})`);
  return { head, said: r.out };
}
