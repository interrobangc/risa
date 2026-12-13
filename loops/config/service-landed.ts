#!/usr/bin/env node
// The restart after a landing (the services-2 PRD, _The restart after a landing_): a
// landing asks, a detached waiter acts once the landings stop coming.
//
// - request({ main, sha, env, spawn, skip, notify }): this machine's services for MAIN
//   with `restartOnLand`, read from MAIN's config (a pinned RISA_CONFIG stands; a found
//   one, the worktree the landing ran in, doesn't: RISA-2019). One the services file
//   opts in that isn't among them (undeclared, a wrong entry, an unreadable config): a
//   notice naming why. None: nothing, not a word. With SKIP (the landing can't
//   restart them: the main checkout is off the trunk or lacks the commit): a notice,
//   "services not restarted after the landing: <skip>". Otherwise it writes
//   <main>/.loops/.services/landed.json ({ id, sha, at }, atomically), starts `wait`
//   detached with its output to landed.log there (RISA_SERVICE_LANDED_NO_SPAWN=1: no
//   spawn) and prints one line. A later request replaces the file: the latest wins.
// - wait({ main, id, env, sleep, notify, host, now }): sleeps the debounce
//   (RISA_SERVICE_DEBOUNCE_S, 60 by default), then exits quietly when landed.json's id
//   isn't its own. Per opted-in service: one up on the main checkout's HEAD is left
//   alone; else its needs, then its preflight (serviceEnv with preflight: no PORT,
//   RISA_PREFLIGHT=1; 300 s at most; logged to <name>.preflight.log). A failure posts
//   a notice naming the command and the log, and the old process keeps running. Just
//   before each restart it reads landed.json again and stops when a newer request
//   holds it, so two waiters never overlap. After the restart it polls health every
//   2 s for up to 30 s and posts "restarted <name> on <sha7>" or "<name> restarted on
//   <sha7> but isn't healthy". A restart that fails at the host's load (launchd's
//   bootstrap refused past its window, RISA-3299) is tried once more after the others,
//   after a fresh unload; only one that fails again posts "<name> not restarted on
//   <sha7>: <why>". One that fails before the load posts that at once, unloading nothing.
//   Each unit runs the main checkout's pinned release's runner when it is installed
//   (restartRoot, RISA-3551), else this release's.
//
// Notices go through asks/notice.ts (`notice --for 360`, no session) into
// RISA_NOTICES_DIR, which request hands the waiter (its own, else
// <main>/.loops/.notices). Nothing here ever fails a landing: request reports a
// problem and returns.
//
// CLI (landing/land.sh's; never through bin/risa):
//   node service-landed.ts request --main M --sha S [--skip WHY]
//   node service-landed.ts wait --main M --id I
import { spawn as spawnChild, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CONFIG_NAME, configIn, configPath, loadConfig } from "./config.mjs";
import { serviceHost } from "./host.mjs";
import { isMain } from "../shared/is-main.mjs";
import { loadServicesFile, serviceEnv, servicesFor } from "./service-config.ts";
import type { Service } from "./service-config.ts";
import { stateOf } from "./service-state.ts";
import { LoadError, NEED_SECS, ROOT, restart } from "./service.ts";
import { pinIn, pinnedConfig } from "../landing/pin.mjs";

const SELF = fileURLToPath(import.meta.url);
const NOTICE = fileURLToPath(new URL("../asks/notice.ts", import.meta.url));

/** Seconds the waiter waits for more landings. */
export const DEBOUNCE_S = 60;
/** Seconds a preflight may take. */
export const PREFLIGHT_S = 300;
/** Seconds after a restart the waiter polls health, and how often. */
export const HEALTH_WAIT_S = 30;
export const HEALTH_EVERY_S = 2;
/** Minutes a notice stays up. */
export const NOTICE_MINUTES = 360;

/** <main>/.loops/.services: the request, its log and the preflight logs. */
export const landedDir = (main: string) => join(main, ".loops", ".services");
const landedFile = (main: string) => join(landedDir(main), "landed.json");

/** The request in landed.json, or null. */
export function readLanded(main: string) {
  try {
    const v = JSON.parse(readFileSync(landedFile(main), "utf8"));
    return v && typeof v === "object" && typeof v.id === "string" ? v : null;
  } catch {
    return null;
  }
}

/**
 * The config a landing's restart reads: a pinned RISA_CONFIG (not its found mark,
 * RISA_CONFIG_FOUND), else MAIN's own. A found one is the checkout the landing ran
 * in, a hotfix or PRD worktree whose config may predate a service the trunk declares
 * (RISA-2019), so it gives way to MAIN's (configPath with MAIN as the directory).
 */
function landingConfig(main: string, env: NodeJS.ProcessEnv) {
  if (env.RISA_CONFIG) return configPath(env, main);
  return configIn(main) || join(main, CONFIG_NAME);
}

/**
 * This machine's services for MAIN that opt into the restart after a landing, and
 * why any the services file opts in isn't among them (its config doesn't declare it
 * or can't be read, its entry is wrong), or null.
 */
function optedIn(main: string, env: NodeJS.ProcessEnv): { services: Service[]; lost: string | null } {
  const file = loadServicesFile({ env });
  const wanted = file.repos
    .filter((r) => resolve(r.path) === main)
    .flatMap((r) => Object.entries(r.services))
    .filter(([, e]) => e && typeof e === "object" && e.restartOnLand === true)
    .map(([name]) => name);
  let found;
  try {
    found = servicesFor({ config: loadConfig({ path: landingConfig(main, env), env }).config, file, main });
  } catch (e) {
    if (!wanted.length) throw e;
    return { services: [], lost: `${wanted.join(", ")}: ${e instanceof Error ? e.message : e}` };
  }
  const services = found.services.filter((s) => s.restartOnLand);
  const missing = wanted.filter((n) => !services.some((s) => s.name === n));
  const lost = missing.map((n) => {
    const why = found.problems.filter((p) => p.includes(`services.${n}`));
    return `${n}: ${(why.length ? why : found.problems).join("; ") || "not a service here"}`;
  });
  return { services, lost: lost.length ? lost.join("; ") : null };
}

/** The notice board for MAIN: RISA_NOTICES_DIR, else <main>/.loops/.notices. */
const noticesDir = (main: string, env: NodeJS.ProcessEnv) =>
  env.RISA_NOTICES_DIR || join(main, ".loops", ".notices");

/**
 * The default notify: one notice through asks/notice.ts, with no session.
 */
const noticeTo = (main: string, env: NodeJS.ProcessEnv) => (text: string) => {
  const { RISA_SESSION: _, ...rest } = env;
  const r = spawnSync(process.execPath, [NOTICE, "notice", text, "--for", String(NOTICE_MINUTES)], {
    env: { ...rest, RISA_NOTICES_DIR: noticesDir(main, env) },
    encoding: "utf8",
    timeout: 10_000,
  });
  if (r.status !== 0) console.error(`service-landed: no notice posted (${(r.stderr || "").trim()}): ${text}`);
};

/**
 * The default spawn: `wait` detached, its output appended to landed.log.
 */
function spawnWaiter(args: string[], { env, log }: { env: NodeJS.ProcessEnv; log: string }) {
  const fd = openSync(log, "a");
  try {
    spawnChild(process.execPath, [SELF, ...args], { detached: true, stdio: ["ignore", fd, fd], env }).unref();
  } finally {
    closeSync(fd);
  }
}

/**
 * A landing's request for a restart.
 * Returns the request, or null when none was made.
 */
export function request({
  main,
  sha,
  env = process.env,
  spawn = spawnWaiter,
  skip,
  notify,
  now = Date.now(),
  log = console.log,
}: {
  main: string;
  sha: string;
  env?: NodeJS.ProcessEnv;
  spawn?: typeof spawnWaiter;
  skip?: string | null;
  notify?: (text: string) => void;
  now?: number;
  log?: (line: string) => void;
}): { id: string; names: string[] } | null {
  const home = resolve(main);
  const { services, lost } = optedIn(home, env);
  const post = notify ?? noticeTo(home, env);
  if (lost) {
    post(`services not restarted after the landing: ${lost}`);
    log(`service-landed: not restarted: ${lost}`);
  }
  if (!services.length) return null;
  const names = services.map((s) => s.name);
  if (skip) {
    post(`services not restarted after the landing: ${skip}`);
    log(`service-landed: ${names.join(", ")} not restarted: ${skip}`);
    return null;
  }
  const id = randomUUID();
  const dir = landedDir(home);
  mkdirSync(dir, { recursive: true });
  const file = landedFile(home);
  writeFileSync(`${file}.tmp`, `${JSON.stringify({ id, sha, at: now })}\n`);
  renameSync(`${file}.tmp`, file);
  if (env.RISA_SERVICE_LANDED_NO_SPAWN !== "1")
    spawn(["wait", "--main", home, "--id", id], {
      env: { ...env, RISA_NOTICES_DIR: noticesDir(home, env) },
      log: join(dir, "landed.log"),
    });
  const secs = debounceS(env);
  log(
    `service-landed: restarting ${names.join(", ")} on ${sha.slice(0, 7)} in ${secs} s unless another landing follows`,
  );
  return { id, names };
}

/** The debounce in seconds: RISA_SERVICE_DEBOUNCE_S, else 60. */
function debounceS(env: NodeJS.ProcessEnv) {
  const v = Number(env.RISA_SERVICE_DEBOUNCE_S);
  return env.RISA_SERVICE_DEBOUNCE_S !== undefined && env.RISA_SERVICE_DEBOUNCE_S !== "" && v >= 0
    ? v
    : DEBOUNCE_S;
}

/**
 * CMD under bash in DIR, at most SECS, its output appended to the log fd: whether it exited 0.
 */
function runLogged(cmd: string, dir: string, env: NodeJS.ProcessEnv, secs: number, fd: number) {
  writeFileSync(fd, `$ ${cmd}\n`);
  const r = spawnSync("bash", ["-c", cmd], {
    cwd: dir,
    env,
    stdio: ["ignore", fd, fd],
    timeout: secs * 1000,
    killSignal: "SIGKILL",
  });
  const ok = r.status === 0 && !r.error && !r.signal;
  if (!ok) writeFileSync(fd, `(${r.signal ? `killed after ${secs} s` : `exit ${r.status}`})\n`);
  return ok;
}

/**
 * SVC's needs, then its preflight, in the main checkout, logged to <name>.preflight.log.
 */
function preflight(
  svc: Service,
  env: NodeJS.ProcessEnv,
): { ok: true; cmd?: undefined; log?: undefined } | { ok: false; cmd: string; log: string } {
  const log = join(landedDir(svc.main), `${svc.name}.preflight.log`);
  const { PORT: _, ...base } = env;
  const fd = openSync(log, "w");
  try {
    for (const need of svc.needs)
      if (!runLogged(need, svc.main, { ...base, ...serviceEnv(svc) }, NEED_SECS, fd))
        return { ok: false, cmd: need, log };
    if (
      svc.preflight &&
      !runLogged(
        svc.preflight,
        svc.main,
        { ...base, ...serviceEnv(svc, { preflight: true }) },
        PREFLIGHT_S,
        fd,
      )
    )
      return { ok: false, cmd: svc.preflight, log };
  } finally {
    closeSync(fd);
  }
  return { ok: true };
}

/**
 * The release whose runner a landing's restart writes (RISA-3551): MAIN's pinned
 * release, ~/.risa/releases/v<pin> (pinnedConfig, pinIn), when its
 * loops/service-run.sh exists, else ROOT. A landing that moved the pin ran from the old
 * one, so ROOT alone would write the old release's runner.
 */
export function restartRoot(main: string, env: NodeJS.ProcessEnv = process.env): string {
  let pin: string | null = null;
  try {
    const file = pinnedConfig(env, main);
    pin = file ? pinIn(file) : null;
  } catch {
    // fallback: no pin readable (no config, one that doesn't parse): this release's runner
  }
  if (!pin) return ROOT;
  const folder = join(env.HOME || homedir(), ".risa", "releases", `v${pin.replace(/^v/, "")}`);
  return existsSync(join(folder, "loops", "service-run.sh")) ? folder : ROOT;
}

const whyOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * The detached waiter: after the debounce, restart the opted-in services on the new code.
 */
export async function wait({
  main,
  id,
  env = process.env,
  sleep = realSleep,
  notify,
  host,
  now = Date.now,
  log = console.log,
}: {
  main: string;
  id: string;
  env?: NodeJS.ProcessEnv;
  sleep?: (ms: number) => Promise<void> | void;
  notify?: (text: string) => void;
  host?: any;
  now?: () => number;
  log?: (line: string) => void;
}): Promise<{ restarted: string[]; stopped: boolean }> {
  const home = resolve(main);
  const say = (line: string) => log(`${new Date(now()).toISOString()} ${line}`);
  const post = notify ?? noticeTo(home, env);
  const mine = () => readLanded(home)?.id === id;
  const restarted: string[] = [];
  await sleep(debounceS(env) * 1000);
  if (!mine()) {
    say(`${id}: a newer landing follows; it restarts`);
    return { restarted, stopped: true };
  }
  const sha7 = String(readLanded(home)?.sha ?? "").slice(0, 7);
  const { services } = optedIn(home, env);
  const h = host ?? (services.length ? serviceHost(env) : null);
  const failed: Service[] = [];
  const root = services.length ? restartRoot(home, env) : ROOT;
  /** A restarted SVC: its health polled, then its notice. */
  const started = async (svc: Service) => {
    restarted.push(svc.name);
    let healthy = !svc.health;
    for (let i = 0; !healthy && i < HEALTH_WAIT_S / HEALTH_EVERY_S; i++) {
      await sleep(HEALTH_EVERY_S * 1000);
      healthy = stateOf(svc, { host: h, env }).healthy === true;
    }
    const text = healthy
      ? `restarted ${svc.name} on ${sha7}`
      : `${svc.name} restarted on ${sha7} but isn't healthy`;
    say(text);
    post(text);
  };
  for (const svc of services) {
    const before = stateOf(svc, { host: h, env });
    if (before.up && before.current === true) {
      say(`${svc.name}: up on HEAD; left alone`);
      continue;
    }
    const pre = preflight(svc, env);
    if (!pre.ok) {
      say(`${svc.name}: ${pre.cmd} failed; not restarted (${pre.log})`);
      post(
        `${svc.name} not restarted on ${sha7}: \`${pre.cmd}\` failed (log: ${pre.log}); the old process keeps running`,
      );
      continue;
    }
    if (!mine()) {
      say(`${id}: a newer landing came during the preflight; it restarts`);
      return { restarted, stopped: true };
    }
    try {
      restart(svc, { env, host: h, root });
    } catch (e) {
      const why = whyOf(e);
      if (e instanceof LoadError) {
        say(`${svc.name}: restart failed: ${why}; tried again after the others`);
        failed.push(svc);
      } else {
        say(`${svc.name}: restart failed: ${why}`);
        post(`${svc.name} not restarted on ${sha7}: ${why}`);
      }
      continue;
    }
    await started(svc);
  }
  // RISA-3299: a restart the host refused at its load (launchd's bootstrap error 5
  // past its window; the old unit is already unloaded) gets one more try once the
  // others are done, after a fresh unload; only one still down then is posted. A
  // failure before the load (a need, the unit's write) was posted above, and its
  // old process keeps running.
  for (const svc of failed) {
    if (!mine()) {
      say(`${id}: a newer landing came before ${svc.name}'s second try; it restarts`);
      return { restarted, stopped: true };
    }
    h.unload(svc.label);
    try {
      restart(svc, { env, host: h, root });
    } catch (e) {
      const why = whyOf(e);
      say(`${svc.name}: restart failed again: ${why}`);
      post(`${svc.name} not restarted on ${sha7}: ${why}`);
      continue;
    }
    await started(svc);
  }
  return { restarted, stopped: false };
}

/** --name value pairs from ARGV. */
function flags(argv: string[], names: string[]) {
  const out: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const name = argv[i].startsWith("--") ? argv[i].slice(2) : null;
    if (!name || !names.includes(name) || argv[i + 1] === undefined)
      throw new Error(`unexpected ${argv[i]} (${names.map((n) => `--${n}`).join(", ")})`);
    out[name] = argv[++i];
  }
  return out;
}

if (isMain(import.meta.url)) {
  const [cmd, ...argv] = process.argv.slice(2);
  try {
    if (cmd === "request") {
      const o = flags(argv, ["main", "sha", "skip"]);
      if (!o.main || !o.sha) throw new Error("request needs --main and --sha");
      request({ main: o.main, sha: o.sha, skip: o.skip });
    } else if (cmd === "wait") {
      const o = flags(argv, ["main", "id"]);
      if (!o.main || !o.id) throw new Error("wait needs --main and --id");
      await wait({ main: o.main, id: o.id });
    } else throw new Error(`unknown command ${cmd ?? ""} (request, wait)`);
  } catch (e) {
    // Never a landing's failure: say what went wrong and exit 0.
    console.error(`service-landed: ${e instanceof Error ? e.message : e}`);
  }
}
