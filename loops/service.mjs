// A declared service's runner: its launchd plist or systemd unit, written and
// (re)loaded through the host layer (host.mjs serviceHost), so the host owns the
// process: it starts it at load (and at login when the service is `atLogin`) and
// again 10 s after it exits.
//
// The unit runs loops/service-run.sh from this release with the directory it runs in
// (`svc.dir ?? svc.main`: the main checkout for a main service, the worktree for a
// copy), the name, each `needs` command and the command (see that script: the log, the
// needs at every start, the state file), in that directory, with PATH (the watchdog's:
// dispatch/autostart.ts jobPath over Node 24's folder, the risa command's folder and the
// tools' folders) and the service's env (config/service-config.ts serviceEnv: PORT,
// RISA_SERVICE and the expanded env lines; a copy's RISA_WORKTREE), taken from the
// whole record. A copy (`base` set; config/service-config.ts copyOf) is never `atLogin`.
//
// A service is the record the services module builds: { name, label, command,
// health, needs, port, serve, atLogin, env, main, dir, base? }.
//
//   unitFor(svc, { root, path })  the unit's text (plist or systemd unit). Pure.
//   unitDrift(svc, text)          why a written unit no longer fits SVC (it runs in
//       another directory, or its runner is gone), or null (RISA-2321).
//   servicePath(env)              the PATH the unit gets.
//   restart(svc, opts)            run each `needs` (10 s each; the first failure
//       throws, naming it, and writes nothing), write the unit (.tmp, then rename),
//       unload it if loaded, clear the start history (`starts`, `backoffUntil`) from
//       its state file, load it. Returns { file }.
//   stop(svc, opts)               unload it.
//   remove(svc, opts)             unload it, delete its unit file (the login plist
//       and the services folder's, or the systemd unit; a missing one is fine), then
//       have the host forget it (systemd's daemon-reload). Returns { forgot: { ok, out } }:
//       a failed forget is reported, not thrown.
// opts: { env, platform, root, host } (host: serviceHost(env, platform) unless given).
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { TOOLS, jobPath, nodeBin, which } from "./dispatch/autostart.ts";
import { serviceHost } from "./host.mjs";
import { serviceEnv } from "./config/service-config.ts";
import { stateFile } from "./config/service-state.ts";

/** This release's root: the folder holding loops/service-run.sh. */
export const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
/** Seconds a `needs` command may take. */
export const NEED_SECS = 10;
/** Seconds the host waits before starting an exited service again. */
export const THROTTLE_SECS = 10;

/**
 * @typedef {{ name: string, label: string, command: string, health?: string | null,
 *   needs?: string[], port: number, serve?: string[], atLogin?: boolean,
 *   env?: Record<string, string>, main: string, dir?: string, base?: string }} Service
 */

const xml = (/** @type {string} */ s) =>
  s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

/** A word systemd reads as one: quoted, \\ and " escaped, $ and % literal. Pure. */
const unitWord = (/** @type {string} */ s) =>
  `"${s.replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("$", "$$$$").replaceAll("%", "%%")}"`;

/** An Environment= value systemd reads as one assignment: quoted, % literal. Pure. */
const unitEnv = (/** @type {string} */ s) =>
  `"${s.replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("%", "%%")}"`;

/** Where SVC runs and keeps its state: its `dir`, else its main checkout. */
const dirOf = (/** @type {Service} */ svc) => svc.dir ?? svc.main;

/** Whether SVC loads at login: never a copy (`base` set). */
const atLoginOf = (/** @type {Service} */ svc) => svc.atLogin === true && !svc.base;

/** The program's arguments: bash, the wrapper, the directory it runs in, the name, the needs, the command. Pure. */
export function argsOf(/** @type {Service} */ svc, /** @type {string} */ root = ROOT) {
  return [
    "/bin/bash",
    join(root, "loops", "service-run.sh"),
    dirOf(svc),
    svc.name,
    ...(svc.needs ?? []).flatMap((n) => ["--need", n]),
    "--",
    svc.command,
  ];
}

/**
 * The unit's text: a launchd plist, or a systemd service. Pure.
 * @param {Service} svc
 * @param {{ root?: string, path: string, kind?: "launchd" | "systemd" }} o
 */
export function unitFor(svc, { root = ROOT, path, kind = "launchd" }) {
  const args = argsOf(svc, root);
  const vars = { PATH: path, ...serviceEnv({ ...svc, env: svc.env ?? {} }) };
  if (kind === "systemd")
    return `[Unit]
Description=${svc.label.replaceAll("%", "%%")}: the ${svc.name.replaceAll("%", "%%")} service
StartLimitIntervalSec=0

[Service]
Type=simple
WorkingDirectory=${dirOf(svc).replaceAll("%", "%%")}
${Object.entries(vars)
  .map(([k, v]) => `Environment=${unitEnv(`${k}=${v}`)}`)
  .join("\n")}
ExecStart=${args.map(unitWord).join(" ")}
Restart=always
RestartSec=${THROTTLE_SECS}

[Install]
WantedBy=default.target
`;
  const s = (/** @type {string} */ v) => `<string>${xml(v)}</string>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  ${s(svc.label)}
  <key>ProgramArguments</key>
  <array>
${args.map((a) => `    ${s(a)}`).join("\n")}
  </array>
  <key>WorkingDirectory</key>
  ${s(dirOf(svc))}
  <key>EnvironmentVariables</key>
  <dict>
${Object.entries(vars)
  .map(([k, v]) => `    <key>${k}</key>\n    ${s(v)}`)
  .join("\n")}
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>${THROTTLE_SECS}</integer>
</dict>
</plist>
`;
}

/** The arguments of a unit's text: a plist's ProgramArguments, or systemd's ExecStart words. Pure. */
function argsIn(/** @type {string} */ text) {
  const array = /<key>ProgramArguments<\/key>\s*<array>([^]*?)<\/array>/.exec(text);
  if (array)
    return [...array[1].matchAll(/<string>([^<]*)<\/string>/g)].map((m) =>
      m[1].replaceAll("&quot;", '"').replaceAll("&gt;", ">").replaceAll("&lt;", "<").replaceAll("&amp;", "&"),
    );
  const exec = /^ExecStart=(.*)$/m.exec(text);
  if (!exec) return [];
  return [...exec[1].matchAll(/"((?:[^"\\]|\\.)*)"|(\S+)/g)].map((m) =>
    m[1] === undefined
      ? m[2].replaceAll("$$", "$").replaceAll("%%", "%")
      : m[1].replace(/\\(.)/g, "$1").replaceAll("$$", "$").replaceAll("%%", "%"),
  );
}

/** P's real path, or its resolved path when it no longer exists. */
const realDir = (/** @type {string} */ p) => {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
};

/**
 * Why TEXT, SVC's written unit, no longer fits it: the directory after its
 * service-run.sh is not where SVC runs (a moved checkout), or that runner is gone (a
 * removed release); else null. A unit another release wrote whose runner still exists
 * fits. Both directories compare by their real paths (a symlink to the checkout fits),
 * a missing one by its resolved path (RISA-2386).
 * @param {Service} svc @param {string} text
 * @returns {string | null}
 */
export function unitDrift(svc, text) {
  const args = argsIn(text);
  const at = args.findIndex((a) => a.endsWith("/service-run.sh"));
  if (at < 0) return "it names no service-run.sh";
  const runner = args[at];
  const dir = args[at + 1];
  if (dir === undefined || realDir(dir) !== realDir(dirOf(svc)))
    return `it runs in ${dir ?? "no directory"}, not ${dirOf(svc)}`;
  if (!existsSync(runner)) return `its runner ${runner} is gone`;
  return null;
}

/**
 * The unit's PATH: the watchdog's (Node 24's folder, the tools' folders, the system's),
 * with the risa command's folder ahead of the tools' so a service can run `risa`: the
 * folder of the `risa` link on the writer's PATH (it follows `risa install`), else this
 * release's bin/. Node's folder stays first, so no other `node` shadows Node 24.
 */
export function servicePath(env = process.env) {
  const node = nodeBin(env);
  if (!node) throw new Error("service: no Node 24 found (nvm install 24, or RISA_NODE_BIN)");
  const risa = which("risa", env.PATH ?? "");
  const dirs = TOOLS(env).map((t) => {
    const p = which(t, env.PATH ?? "");
    return p ? dirname(p) : null;
  });
  return jobPath(dirname(node), [risa ? dirname(risa) : join(ROOT, "bin"), ...dirs]);
}

/**
 * Drop the start history (`starts`, `backoffUntil`) from SVC's state file, keeping its
 * other fields: an explicit restart is a fresh try. A missing or unreadable file is left alone.
 * @param {Service} svc
 */
export function clearStarts(svc) {
  const file = stateFile(svc);
  /** @type {Record<string, unknown>} */ let state;
  try {
    state = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return;
  }
  if (!state || typeof state !== "object" || Array.isArray(state)) return;
  if (!("starts" in state) && !("backoffUntil" in state)) return;
  delete state.starts;
  delete state.backoffUntil;
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(state)}\n`);
  renameSync(tmp, file);
}

/** CMD under bash in DIR, killed after NEED_SECS: whether it exited 0. */
const passes = (/** @type {string} */ cmd, /** @type {string} */ dir, /** @type {NodeJS.ProcessEnv} */ env) =>
  spawnSync("bash", ["-c", cmd], {
    cwd: dir,
    env,
    stdio: "ignore",
    timeout: NEED_SECS * 1000,
    killSignal: "SIGKILL",
  }).status === 0;

/**
 * @typedef {{ env?: NodeJS.ProcessEnv, platform?: NodeJS.Platform, root?: string,
 *   host?: ReturnType<typeof serviceHost> }} Opts
 */

/**
 * Start SVC on the current code, or restart it: its needs first, then its unit.
 * @param {Service} svc
 * @param {Opts} [opts]
 * @returns {{ file: string }}
 */
export function restart(svc, { env = process.env, platform = process.platform, root = ROOT, host } = {}) {
  for (const need of svc.needs ?? [])
    if (!passes(need, dirOf(svc), env))
      throw new Error(`service ${svc.name}: its need failed: ${need} (nothing restarted)`);
  const h = host ?? serviceHost(env, platform);
  const atLogin = atLoginOf(svc);
  const file = h.fileOf(svc.label, atLogin);
  const text = unitFor(svc, { root, path: servicePath(env), kind: h.kind });
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(`${file}.tmp`, text);
  renameSync(`${file}.tmp`, file);
  if (h.loaded(svc.label)) h.unload(svc.label);
  clearStarts(svc);
  const other = h.fileOf(svc.label, !atLogin);
  if (other !== file) rmSync(other, { force: true });
  const r = h.load(svc.label, atLogin);
  if (!r.ok) throw new Error(`service ${svc.name}: ${r.out}`);
  return { file };
}

/**
 * Stop SVC: unload its unit (its file stays; an `atLogin` service starts again at login).
 * @param {Service} svc
 * @param {Opts} [opts]
 */
export function stop(svc, { env = process.env, platform = process.platform, host } = {}) {
  (host ?? serviceHost(env, platform)).unload(svc.label);
}

/**
 * Remove SVC's unit: unload it, then delete its file in both places (the login plist
 * and the services folder's on launchd; the one unit file on systemd), then have the
 * host forget it (a daemon-reload on systemd, so no stale unit stays loaded; nothing
 * on launchd; RISA-1468). A missing file or an unloaded unit is fine, so a second
 * remove does nothing more. A failed forget is not fatal: it comes back in `forgot`.
 * @param {Service} svc
 * @param {Opts} [opts]
 * @returns {{ forgot: { ok: boolean, out: string } }}
 */
export function remove(svc, { env = process.env, platform = process.platform, host } = {}) {
  const h = host ?? serviceHost(env, platform);
  stop(svc, { host: h });
  for (const file of new Set([h.fileOf(svc.label, true), h.fileOf(svc.label, false)])) {
    rmSync(file, { force: true });
    rmSync(`${file}.tmp`, { force: true });
  }
  return { forgot: h.forget(svc.label) };
}
