// What a service is doing now, read without the runner (the services PRD, _Service
// state_): its pid from the host, its state file from the wrapper, its code against the
// HEAD of the checkout it runs in, and its health command.
//
// Every path, working directory and HEAD is taken from `svc.dir ?? svc.main`: the main
// checkout for a main service, the worktree for a copy (the services-3 PRD).
//
// - stateOf(svc, { host, env, boundMs, now }): { up, pid, startedAt, sha, current,
//   healthy, waitingOn, backoffUntil }. Synchronous, every child bounded, since the
//   status parts are.
// - serviceLine(svc, state, now): the one status line `risa service status` and
//   `risa status` print.
// - isFailing(state): down, waiting, backing off or unhealthy (`risa service status`
//   exits 1).
//
// The host is anything with pidOf(label) (a number, or null when not running). The
// state file is <dir>/.loops/.services/<name>.json: { startedAt, sha } once the wrapper
// has started the command, or { waitingOn, at } while a `needs` command fails, each with
// `starts`; and `backoffUntil` (epoch ms) while the wrapper sleeps out a crash loop.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { serviceEnv } from "./service-config.ts";

type StateService = {
  name: string;
  label: string;
  main: string;
  dir?: string;
  port: number;
  health?: string | null;
  env: Record<string, string>;
};

/** The default bound on a health command, in ms. */
export const HEALTH_BOUND_MS = 5000;
const GIT_BOUND_MS = 5000;

/** Where SVC runs and keeps its state: its `dir`, else its main checkout. */
const dirOf = (svc: { dir?: string; main: string }) => svc.dir ?? svc.main;

/** The state file of SVC: <dir>/.loops/.services/<name>.json. */
export const stateFile = (svc: { dir?: string; main: string; name: string }) =>
  join(dirOf(svc), ".loops", ".services", `${svc.name}.json`);

/** The files whose failed read was said: once per process. */
const said = new Set<string>();

/** The state file's object, or {} when it is missing or unreadable. */
function readState(svc: { dir?: string; main: string; name: string }): Record<string, any> {
  const file = stateFile(svc);
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch (e) {
    const { code, message } = e as NodeJS.ErrnoException;
    if (code !== "ENOENT" && code !== "ENOTDIR" && !said.has(file)) {
      said.add(file);
      console.error(`service-state: reading ${file} failed: ${message}`);
    }
    return {};
  }
}

/** The commit SVC last started its command on, whether or not it runs now, or null. */
export function codeOf(svc: { dir?: string; main: string; name: string }): string | null {
  const { sha } = readState(svc);
  return typeof sha === "string" && sha ? sha : null;
}

/** The HEAD of the checkout at DIR, or null. */
function headOf(dir: string) {
  const r = spawnSync("git", ["-C", dir, "rev-parse", "HEAD"], {
    encoding: "utf8",
    timeout: GIT_BOUND_MS,
  });
  return r.status === 0 ? r.stdout.trim() || null : null;
}

/** Whether SVC's health command exits 0 within BOUNDMS, with serviceEnv's env. */
function runHealth(svc: StateService, env: NodeJS.ProcessEnv, boundMs: number) {
  const r = spawnSync("/bin/sh", ["-c", svc.health as string], {
    cwd: dirOf(svc),
    env: { ...env, ...serviceEnv(svc) },
    stdio: "ignore",
    timeout: boundMs,
    killSignal: "SIGKILL",
  });
  return r.status === 0 && !r.error && !r.signal;
}

/**
 * What SVC is doing now.
 * @param svc
 * @param opts
 */
export function stateOf(
  svc: StateService,
  {
    host,
    env = process.env,
    boundMs = HEALTH_BOUND_MS,
    now = Date.now(),
  }: {
    host: { pidOf: (label: string) => number | null | undefined };
    env?: NodeJS.ProcessEnv;
    boundMs?: number;
    now?: number;
  },
) {
  const pid = host.pidOf(svc.label) || null;
  const file = readState(svc);
  const backoffUntil =
    typeof file.backoffUntil === "number" && file.backoffUntil > now ? file.backoffUntil : null;
  const waitingOn = backoffUntil === null && typeof file.waitingOn === "string" ? file.waitingOn : null;
  // The wrapper's pid lives on while it sleeps out a backoff: that is not up.
  const up = pid !== null && waitingOn === null && backoffUntil === null;
  const startedAt = up && file.startedAt != null ? file.startedAt : null;
  const sha = up && typeof file.sha === "string" && file.sha ? file.sha : null;
  let current: boolean | null = null;
  if (sha) {
    const head = headOf(dirOf(svc));
    current = head === null ? null : head === sha;
  }
  const healthy = up && svc.health ? runHealth(svc, env, boundMs) : null;
  return { up, pid, startedAt, sha, current, healthy, waitingOn, backoffUntil };
}

/** MS as a short uptime: 45s, 12m, 3h12m, 2d5h. */
export function uptime(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h${m % 60}m`;
  return `${Math.floor(h / 24)}d${h % 24}h`;
}

/** STARTEDAT (an ISO string or epoch ms) as epoch ms, or null. */
function startMs(startedAt: unknown) {
  if (typeof startedAt === "number") return startedAt;
  if (typeof startedAt !== "string") return null;
  const ms = Date.parse(startedAt);
  return Number.isNaN(ms) ? null : ms;
}

/** MS as local HH:MM. */
const clock = (ms: number) => {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

/**
 * The status line of SVC in STATE: `<name>  :<port>  up 3h12m  healthy  current`, or
 * `down`, `backing off until HH:MM`, `waiting on <cmd>`, `unhealthy`, `behind <short
 * sha>` in their places, then the first of the machine's origins when there is one. A
 * portless service (port 0) has no `:<port>`.
 * @param svc
 * @param state
 * @param now epoch ms
 */
export function serviceLine(
  svc: { name: string; port: number; origins?: string[] },
  state: ReturnType<typeof stateOf>,
  now = Date.now(),
) {
  const parts = svc.port ? [svc.name, `:${svc.port}`] : [svc.name];
  if (state.backoffUntil) parts.push(`backing off until ${clock(state.backoffUntil)}`);
  else if (state.waitingOn) parts.push(`waiting on ${state.waitingOn}`);
  else if (!state.up) parts.push("down");
  else {
    const start = startMs(state.startedAt);
    parts.push(start === null ? "up" : `up ${uptime(now - start)}`);
    if (state.healthy === true) parts.push("healthy");
    else if (state.healthy === false) parts.push("unhealthy");
    if (state.current === true) parts.push("current");
    else if (state.current === false && state.sha) parts.push(`behind ${state.sha.slice(0, 7)}`);
  }
  if (svc.origins?.length) parts.push(svc.origins[0]);
  return parts.join("  ");
}

/** Whether STATE is down, waiting, backing off or unhealthy. */
export const isFailing = (state: ReturnType<typeof stateOf>) =>
  !state.up || Boolean(state.waitingOn) || Boolean(state.backoffUntil) || state.healthy === false;
