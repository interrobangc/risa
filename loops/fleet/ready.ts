// A project's readiness on this machine (fleet-placement, RISA-1194): whether the
// project whose main checkout is MAIN can run a start here and, when not, every reason
// in words. The checkout is there and is a git repo; its project config loads; its
// work switch is on; the release it pins (`risaVersion`) is installed; its trunk is
// clean (tracked files: untracked ones block no fast-forward), checked out, and neither
// ahead of nor behind origin's after a fetch (`fetch: false` reads the last fetched
// copy; a failed fetch reads it too). The first three stop the reading: past them
// nothing else can be read. The probes (git, the disk) are injected; the defaults are
// real. The project is named as the fleet names it (config.ts storeNameOf), else the
// checkout's folder.
//
// Not `landing/ready.sh`, the ready-to-land report for a PRD branch (`risa ready <topic>`):
// this one is `risa fleet ready` (fleet-front.ts's `ready` verb, through readyCli).
//
//   risa fleet ready [<project>] [--json] [--no-fetch]   each repo the machine config
//       lists (or the one named): `✓ <project>  <main>`, or `✗ …` and a `- <why>` line
//       per reason; --json one object per repo per line; exit 1 when any is unready,
//       2 on a usage error, an unknown project or no machine config. `node ready.ts …`
//       runs the same.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join } from "node:path";
import { CONFIG_NAME, ConfigError, configIn, loadConfig, storeNameOf } from "../config/config.ts";
import { shWord } from "../config/host.ts";
import { isMain } from "../shared/is-main.mjs";
import { MachineConfigError, loadMachineConfig, machineConfigPath, workSwitch } from "../config/machine.ts";
import type { Machine } from "../config/machine.ts";

export type Readiness = { project: string; main: string; ready: boolean; why: string[] };
export type Probes = {
  exists: (path: string) => boolean;
  isRepo: (main: string) => boolean;
  /** Whether it has an origin to follow. */
  follows: (main: string) => boolean;
  /** Fetches TRUNK; git's last line when that failed. */
  fetch: (main: string, trunk: string) => string | null | void;
  dirty: (main: string) => number;
  branch: (main: string) => string | null;
  counts: (main: string, trunk: string) => { ahead: number; behind: number } | null;
};

/** git in DIR, its trimmed output; throws on a failure. ENV: what it gets beside this process's. */
const git = (dir: string, args: string[], timeout = 15000, env: Record<string, string> = {}) =>
  execFileSync("git", ["-C", dir, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout,
    env: { ...process.env, ...env },
  }).trim();

/** What a failed child said last, else its error. */
const lastSaid = (e: unknown): string => {
  const said = String((e as { stderr?: unknown }).stderr ?? "").trim() || (e as Error).message;
  return said.split("\n").at(-1) ?? "";
};

export const realProbes: Probes = {
  exists: (path) => existsSync(path),
  isRepo: (main) => {
    try {
      return git(main, ["rev-parse", "--is-inside-work-tree"]) === "true";
    } catch {
      // fallback: not a repo, the answer asked for
      return false;
    }
  },
  follows: (main) => gitSaid(main, ["remote", "get-url", "origin"]).ok,
  fetch: (main, trunk) => {
    try {
      // No login is asked for on the terminal: a dispatcher, which has none, would get the same answer.
      git(main, ["fetch", "--quiet", "origin", trunk], 60000, { GIT_TERMINAL_PROMPT: "0" });
      return null;
    } catch (e) {
      // The caller says it, or counts it: the last fetched copy can still be read.
      return lastSaid(e);
    }
  },
  dirty: (main) => {
    const out = git(main, ["status", "--porcelain", "--untracked-files=no"]);
    return out ? out.split("\n").length : 0;
  },
  branch: (main) => {
    try {
      return git(main, ["symbolic-ref", "--quiet", "--short", "HEAD"]) || null;
    } catch {
      // fallback: a detached HEAD has no branch
      return null;
    }
  },
  counts: (main, trunk) => {
    try {
      const [ahead, behind] = git(main, [
        "rev-list",
        "--left-right",
        "--count",
        `refs/heads/${trunk}...refs/remotes/origin/${trunk}`,
      ])
        .split(/\s+/)
        .map(Number);
      return { ahead, behind };
    } catch {
      // fallback: no local or fetched trunk to count: null says so
      return null;
    }
  },
};

/** The releases folder: RISA_RELEASES_DIR, else HOME's .risa/releases. */
const releasesDir = (env: Record<string, string | undefined>) =>
  env.RISA_RELEASES_DIR ?? join(env.HOME || homedir(), ".risa", "releases");

/** A version without its `v` prefix. */
const bare = (v: unknown) => String(v).trim().replace(/^v/, "");

/** What a reason is about, for a caller that must not read its words. */
export type ReasonId =
  | "checkout"
  | "repo"
  | "config"
  | "switch"
  | "release"
  | "fetch"
  | "dirty"
  | "branch"
  | "origin"
  | "ahead"
  | "behind"
  | "unread";
/**
 * One reason a project isn't ready, in words, and what mends it. SOFT: it keeps no machine from being fit for the
 * project: its work switch, which is the user's to turn on, or a trunk only behind origin's, which a dispatcher
 * brings up to date by itself.
 */
export type Reason = { id: ReasonId; why: string; soft: boolean; fix: string };
/** A project's reasons, none when it is ready. */
export type Reasons = { project: string; main: string; reasons: Reason[] };

type ReadOpts = {
  main: string;
  env?: Record<string, string | undefined>;
  probes?: Partial<Probes>;
  machine?: Machine | null;
};

/** What keeps TRUNK, checked out in MAIN, from being origin's as it is, by probes P. */
function trunkReasons(main: string, trunk: string, p: Probes): Reason[] {
  const reasons: Reason[] = [];
  const no = (id: ReasonId, why: string, fix: string, soft = false) =>
    void reasons.push({ id, why, soft, fix });
  const at = `git -C ${shWord(main)}`;
  const dirty = p.dirty(main);
  if (dirty)
    no(
      "dirty",
      `its checkout has uncommitted changes (${dirty} file(s))`,
      `${at} status: commit or undo them`,
    );
  const on = p.branch(main);
  if (on !== trunk)
    no(
      "branch",
      `it isn't on ${trunk} (${on ? `on ${on}` : "no branch checked out"})`,
      `${at} switch ${trunk}`,
    );
  const c = p.counts(main, trunk);
  if (!c) no("origin", `no origin/${trunk} to compare ${trunk} with`, `${at} fetch origin ${trunk}`);
  else {
    if (c.ahead)
      no(
        "ahead",
        `${trunk} is ${c.ahead} commit(s) ahead of origin/${trunk}`,
        `${at} log origin/${trunk}..${trunk}: push or drop them`,
      );
    if (c.behind)
      no(
        "behind",
        `${trunk} is ${c.behind} commit(s) behind origin/${trunk}`,
        `${at} pull --ff-only`,
        !c.ahead,
      );
  }
  return reasons;
}

/** What keeps MAIN's project from a start here; FETCH brings origin's trunk first, and answers its reason when it couldn't. */
function read(
  { main, env = process.env, probes = {}, machine }: ReadOpts,
  fetch: (p: Probes, trunk: string) => Reason | null,
): Reasons {
  const p = { ...realProbes, ...probes };
  const folder = basename(main);
  const only = (id: ReasonId, why: string, fix: string): Reasons => ({
    project: folder,
    main,
    reasons: [{ id, why, soft: false, fix }],
  });
  if (!p.exists(main))
    return only("checkout", `no checkout at ${main}`, `git clone <its URL> ${shWord(main)}`);
  if (!p.isRepo(main))
    return only(
      "repo",
      `${main} isn't a git repo`,
      `name its main checkout in the machine config, or clone it there`,
    );
  let config;
  try {
    config = loadConfig({ path: configIn(main) ?? join(main, CONFIG_NAME), env }).config;
  } catch (e) {
    if (!(e instanceof ConfigError)) throw e;
    const why = `its project config doesn't load (${e.problems.join("; ")})`;
    return only("config", why, `mend it, then run in ${main}: risa config check`);
  }
  const reasons: Reason[] = [];
  const sw = workSwitch({ main, config, machine, env });
  if (!sw.on)
    reasons.push({
      id: "switch",
      why: `its work switch is off (${sw.why})`,
      soft: true,
      fix: `set "work": true for it in the machine config`,
    });
  if (config.risaVersion) {
    const dir = join(releasesDir(env), `v${bare(config.risaVersion)}`);
    const install = `risa install ${bare(config.risaVersion)}`;
    if (!p.exists(dir))
      reasons.push({
        id: "release",
        why: `the release it pins isn't installed (${dir}): \`${install}\``,
        soft: false,
        fix: install,
      });
  }
  const trunk = config.branches.trunk;
  const unfetched = fetch(p, trunk);
  if (unfetched) reasons.push(unfetched);
  return { project: storeNameOf(config), main, reasons: [...reasons, ...trunkReasons(main, trunk, p)] };
}

/**
 * The readiness of the project whose main checkout is MAIN. MACHINE: the machine config for the
 * work switch (default: loadMachineConfig's).
 */
export function readinessOf({ fetch = true, ...opts }: ReadOpts & { fetch?: boolean }): Readiness {
  const { project, main, reasons } = read(opts, (p, trunk) => {
    const failed = fetch ? p.fetch(opts.main, trunk) : null;
    // Best effort: the last fetched copy is read.
    if (failed)
      console.error(`ready: fetching ${trunk} in ${opts.main} failed, its last copy is read: ${failed}`);
    return null;
  });
  return { project, main, ready: reasons.length === 0, why: reasons.map((r) => r.why) };
}

/**
 * The reasons of each repo MACHINE lists, in its order, for a check of the machine: origin is always fetched, and a
 * fetch that fails is a reason of its own, as a checkout it fails in takes no work (checkoutFit); one with no origin has
 * nothing to follow, and is fit as it stands there too. A project whose reading throws says so as `unread`.
 */
export function reasonsAll({
  env = process.env,
  probes,
  machine,
}: Omit<ReadOpts, "main" | "machine"> & { machine: Machine }): Reasons[] {
  return machine.repos.map(({ path: main }) => {
    try {
      let follows = true;
      const all = read({ main, env, probes, machine }, (p, trunk) => {
        follows = p.follows(main);
        const failed = follows && p.fetch(main, trunk);
        return failed
          ? {
              id: "fetch",
              why: `origin's ${trunk} couldn't be fetched (${failed})`,
              soft: false,
              fix: "sign git in: gh auth setup-git (an https origin), or add this machine's SSH key to GitHub",
            }
          : null;
      });
      return follows ? all : { ...all, reasons: all.reasons.filter((r) => r.id !== "origin") };
    } catch (e) {
      const why = `it couldn't be read (${lastSaid(e)})`;
      const fix = `see what git says: git -C ${shWord(main)} status`;
      return { project: basename(main), main, reasons: [{ id: "unread", why, soft: false, fix }] };
    }
  });
}

/** Whether a checkout may take new work: fit (FORWARDED: its trunk was fast-forwarded just now), or why not. */
export type Fit = { fit: true; forwarded: boolean } | { fit: false; why: string };

/** git in DIR for checkoutFit: its trimmed output, or the last line git said on a failure. */
function gitSaid(
  dir: string,
  args: string[],
  timeout = 15000,
): { ok: true; out: string } | { ok: false; err: string } {
  try {
    const out = execFileSync("git", ["-C", dir, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout,
    });
    return { ok: true, out: out.trim() };
  } catch (e) {
    return { ok: false, err: lastSaid(e) };
  }
}

/**
 * The checkout gate (fleet-reconciler, RISA-1333), asked before a machine claims: MAIN's TRUNK is brought up
 * to origin's, or the checkout takes no new work. Origin's trunk is fetched; a checkout that is behind is
 * fast-forwarded and is fit. One that is off the trunk, mid-merge or mid-rebase, dirty in tracked files, ahead
 * of origin or diverged from it, or whose fetch failed, is not fit, with its reason: nothing is repaired, and
 * its files and refs are left as they were. A repository with no `origin` is fit as it stands (one machine,
 * nothing to follow); untracked files block nothing.
 */
export function checkoutFit(main: string, trunk: string): Fit {
  const no = (why: string): Fit => ({ fit: false, why });
  if (!gitSaid(main, ["remote", "get-url", "origin"]).ok) return { fit: true, forwarded: false };
  const head = gitSaid(main, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  const on = "out" in head ? head.out : "";
  if (on !== trunk)
    return no(`the main checkout isn't on ${trunk} (${on ? `on ${on}` : "no branch checked out"})`);
  for (const [mark, what] of [
    ["MERGE_HEAD", "a merge"],
    ["rebase-merge", "a rebase"],
    ["rebase-apply", "a rebase"],
  ]) {
    const at = gitSaid(main, ["rev-parse", "--git-path", mark]);
    if ("out" in at && existsSync(isAbsolute(at.out) ? at.out : join(main, at.out)))
      return no(`the main checkout is in the middle of ${what}`);
  }
  const dirty = gitSaid(main, ["status", "--porcelain", "--untracked-files=no"]);
  if ("err" in dirty) return no(`git status failed (${dirty.err})`);
  if (dirty.out)
    return no(`the main checkout has uncommitted changes (${dirty.out.split("\n").length} file(s))`);
  const fetched = gitSaid(main, ["fetch", "--quiet", "origin", trunk], 60000);
  if ("err" in fetched) return no(`origin's ${trunk} couldn't be fetched (${fetched.err})`);
  const counts = gitSaid(main, [
    "rev-list",
    "--left-right",
    "--count",
    `refs/heads/${trunk}...refs/remotes/origin/${trunk}`,
  ]);
  if ("err" in counts) return no(`no origin/${trunk} to compare ${trunk} with`);
  const [ahead, behind] = counts.out.split(/\s+/).map(Number);
  if (ahead && behind)
    return no(`${trunk} has diverged from origin/${trunk} (${ahead} commit(s) here, ${behind} there)`);
  if (ahead) return no(`${trunk} is ${ahead} commit(s) ahead of origin/${trunk}`);
  if (!behind) return { fit: true, forwarded: false };
  const ff = gitSaid(main, ["merge", "--ff-only", "--quiet", `origin/${trunk}`], 60000);
  return "err" in ff ? no(`${trunk} couldn't be fast-forwarded (${ff.err})`) : { fit: true, forwarded: true };
}

/**
 * The readiness of each repo the machine config lists, in its order; none without one.
 * Throws the machine config's MachineConfigError.
 */
export function readyAll({
  env = process.env,
  probes,
  fetch = true,
  machine,
}: {
  env?: Record<string, string | undefined>;
  probes?: Partial<Probes>;
  fetch?: boolean;
  machine?: Machine | null;
} = {}): Readiness[] {
  const m = machine === undefined ? loadMachineConfig({ env }) : machine;
  if (!m) return [];
  return m.repos.map((r) => readinessOf({ main: r.path, env, probes, fetch, machine: m }));
}

/** A readiness in lines: the mark, the project and checkout, then each reason. */
export const readinessLines = (r: Readiness) => [
  `${r.ready ? "✓" : "✗"} ${r.project}  ${r.main}`,
  ...r.why.map((w) => `  - ${w}`),
];

/**
 * The CLI: its output lines and exit code.
 */
export function readyCli(
  args: string[],
  { env = process.env, probes }: { env?: Record<string, string | undefined>; probes?: Partial<Probes> } = {},
): { out: string[]; err: string[]; code: number } {
  const usage = "usage: risa fleet ready [<project>] [--json] [--no-fetch]";
  const json = args.includes("--json");
  const fetch = !args.includes("--no-fetch");
  const rest = args.filter((a) => a !== "--json" && a !== "--no-fetch");
  if (rest.length > 1 || rest.some((a) => a.startsWith("-"))) return { out: [], err: [usage], code: 2 };
  let machine;
  try {
    machine = loadMachineConfig({ env });
  } catch (e) {
    if (!(e instanceof MachineConfigError)) throw e;
    return { out: [], err: [`ready: the machine config doesn't load (${e.problems.join("; ")})`], code: 2 };
  }
  if (!machine)
    return {
      out: [],
      err: [
        `ready: no machine config (${machineConfigPath(env) ?? "RISA_MACHINE_CONFIG is empty"}), so no repos`,
      ],
      code: 2,
    };
  let all = readyAll({ env, probes, fetch, machine });
  const [name] = rest;
  if (name) {
    all = all.filter((r) => r.project === name || basename(r.main) === name);
    if (!all.length)
      return {
        out: [],
        err: [`ready: no project ${name} in ${machine.path}`],
        code: 2,
      };
  }
  const out = json ? all.map((r) => JSON.stringify(r)) : all.flatMap(readinessLines);
  return { out, err: [], code: all.every((r) => r.ready) ? 0 : 1 };
}

if (isMain(import.meta.url)) {
  const { out, err, code } = readyCli(process.argv.slice(2));
  for (const line of out) console.log(line);
  for (const line of err) console.error(line);
  process.exit(code);
}
