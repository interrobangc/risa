// A declared service's runner: its launchd plist or systemd unit, written and
// (re)loaded through the host layer (host.ts serviceHost), so the host owns the
// process: it starts it at load (and at login when the service is `atLogin`) and
// again 10 s after it exits.
//
// The unit runs service-run.sh (serviceRunner) from this release with the directory it runs in
// (`svc.dir ?? svc.main`: the main checkout for a main service, the worktree for a
// copy), the name, each `needs` command and the command (see that script: the log, the
// needs at every start, the state file), in that directory, with PATH (the watchdog's:
// config/unit-path.ts jobPath over Node 24's folder, the risa command's folder and the
// tools' folders) and the service's env (service-config.ts serviceEnv: PORT,
// RISA_SERVICE and the expanded env lines; a copy's RISA_WORKTREE), taken from the
// whole record. A copy (`base` set; service-config.ts copyOf) is never `atLogin`.
//
// A service is the record the services module builds: { name, label, command,
// health, needs, port, serve, atLogin, env, main, dir, base? }.
//
//   unitFor(svc, { root, path })  the unit's text (plist or systemd unit).
//   unitDrift(svc, text, opts)    why a written unit no longer fits SVC (it runs in
//       another directory, its runner is gone, or, run from an installed release, it
//       runs another installed release's runner: RISA-3551), or null (RISA-2321).
//       opts: { root, env } (ROOT and process.env; env's HOME finds ~/.risa/releases).
//   servicePath(env)              the PATH the unit gets.
//   restart(svc, opts)            run each `needs` (10 s each; the first failure
//       throws, naming it, and writes nothing), write the unit (.tmp, then rename),
//       unload it if loaded, clear the start history (`starts`, `backoffUntil`) from
//       its state file, wait for its port to be free of what it left running (PORT_WAIT_MS), load it
//       (a failed load throws LoadError). Returns { file, held }: HELD, the port was still taken.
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
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { serviceHost } from "../config/host.ts";
import { TOOLS, jobPath, nodeBin, which } from "../config/unit-path.ts";
import { serviceEnv } from "./service-config.ts";
import { stateFile } from "./service-state.ts";

/** This release's root: the folder holding loops/. */
export const ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
/** Where a release keeps service-run.sh: here, or beside loops/'s other scripts (up to v0.34.x). */
const RUNNERS = [join("loops", "jobs", "service-run.sh"), join("loops", "service-run.sh")];

/** The service-run.sh of the release at ROOT, or null when it has none. */
export const serviceRunner = (root: string): string | null =>
  RUNNERS.map((r) => join(root, r)).find((p) => existsSync(p)) ?? null;

/** Seconds a `needs` command may take. */
export const NEED_SECS = 10;
/** Seconds the host waits before starting an exited service again. */
export const THROTTLE_SECS = 10;

export type Service = {
  name: string;
  label: string;
  command: string;
  health?: string | null;
  needs?: string[];
  port: number;
  serve?: string[];
  atLogin?: boolean;
  env?: Record<string, string>;
  main: string;
  dir?: string;
  base?: string;
};

const xml = (s: string) =>
  s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

/** A word systemd reads as one: quoted, \\ and " escaped, $ and % literal. Pure. */
const unitWord = (s: string) =>
  `"${s.replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("$", "$$$$").replaceAll("%", "%%")}"`;

/** An Environment= value systemd reads as one assignment: quoted, % literal. Pure. */
const unitEnv = (s: string) => `"${s.replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("%", "%%")}"`;

/** Where SVC runs and keeps its state: its `dir`, else its main checkout. */
const dirOf = (svc: Service) => svc.dir ?? svc.main;

/** Whether SVC loads at login: never a copy (`base` set). */
const atLoginOf = (svc: Service) => svc.atLogin === true && !svc.base;

/** The program's arguments: bash, the wrapper, the directory it runs in, the name, the needs, the command. */
export function argsOf(svc: Service, root: string = ROOT) {
  return [
    "/bin/bash",
    serviceRunner(root) ?? join(root, RUNNERS[0]),
    dirOf(svc),
    svc.name,
    ...(svc.needs ?? []).flatMap((n) => ["--need", n]),
    "--",
    svc.command,
  ];
}

/** The unit's text: a launchd plist, or a systemd service. */
export function unitFor(
  svc: Service,
  { root = ROOT, path, kind = "launchd" }: { root?: string; path: string; kind?: "launchd" | "systemd" },
) {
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
  const s = (v: string) => `<string>${xml(v)}</string>`;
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
function argsIn(text: string) {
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
const realDir = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
};

/**
 * Why TEXT, SVC's written unit, no longer fits it: the directory after its
 * service-run.sh is not where SVC runs (a moved checkout), that runner is gone (a
 * removed release), or, ROOT being an installed release (~/.risa/releases/v<y>), the
 * runner is another installed release's (RISA-3551: a landing's restart run from the
 * old pin); else null. Run from a checkout, a unit another release wrote whose runner
 * still exists fits. Both directories compare by their real paths (a symlink to the
 * checkout fits), a missing one by its resolved path (RISA-2386).
 */
export function unitDrift(
  svc: Service,
  text: string,
  { root = ROOT, env = process.env }: { root?: string; env?: NodeJS.ProcessEnv } = {},
): string | null {
  const args = argsIn(text);
  const at = args.findIndex((a) => a.endsWith("/service-run.sh"));
  if (at < 0) return "it names no service-run.sh";
  const runner = args[at];
  const dir = args[at + 1];
  if (dir === undefined || realDir(dir) !== realDir(dirOf(svc)))
    return `it runs in ${dir ?? "no directory"}, not ${dirOf(svc)}`;
  if (!existsSync(runner)) return `its runner ${runner} is gone`;
  const releases = realDir(join(env.HOME || homedir(), ".risa", "releases"));
  const own = realDir(root);
  const folder = RUNNERS.find((r) => runner.endsWith(`/${r}`));
  const runs = realDir(folder ? runner.slice(0, -folder.length - 1) : dirname(runner));
  if (dirname(own) === releases && dirname(runs) === releases && runs !== own)
    return `it runs ${basename(runs)}'s runner, not ${basename(own)}'s`;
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

 */
export function clearStarts(svc: Service) {
  const file = stateFile(svc);
  let state: Record<string, unknown>;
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
const passes = (cmd: string, dir: string, env: NodeJS.ProcessEnv) =>
  spawnSync("bash", ["-c", cmd], {
    cwd: dir,
    env,
    stdio: "ignore",
    timeout: NEED_SECS * 1000,
    killSignal: "SIGKILL",
  }).status === 0;

/** How long a restart waits for the stopped service's port (RISA_SERVICE_PORT_WAIT_MS). */
const PORT_WAIT_MS = 10_000;

/** A Node program: ends 0 once nothing takes a connect to port ARGV1, on either loopback, 1 after ARGV2 ms. */
const PORT_WATCH = `
const { connect } = require("node:net");
const [port, ms] = process.argv.slice(1).map(Number);
const end = Date.now() + ms;
const taken = (host) => new Promise((done) => {
  const s = connect({ host, port });
  const say = (yes) => { s.destroy(); done(yes); };
  s.setTimeout(500, () => say(false));
  s.once("connect", () => say(true));
  s.once("error", () => say(false));
});
(async () => {
  for (;;) {
    const [four, six] = await Promise.all([taken("127.0.0.1"), taken("::1")]);
    if (!four && !six) process.exit(0);
    if (Date.now() >= end) process.exit(1);
    await new Promise((r) => setTimeout(r, 200));
  }
})();`;

/**
 * Whether PORT is still taken after the wait: a unit's end isn't its children's, and what the old one left
 * would keep the new one off the port and answer its health check (RISA-4671). A watch that couldn't run
 * holds nothing up: said, and read as free.
 */
function portHeld(port: number, env: NodeJS.ProcessEnv): boolean {
  const asked = Number(env.RISA_SERVICE_PORT_WAIT_MS);
  const ms = env.RISA_SERVICE_PORT_WAIT_MS && asked >= 0 ? asked : PORT_WAIT_MS;
  const r = spawnSync(process.execPath, ["-e", PORT_WATCH, String(port), String(ms)], {
    stdio: ["ignore", "ignore", "pipe"],
    encoding: "utf8",
    timeout: ms + 5_000,
  });
  if (r.status === 0 || r.status === 1) return r.status === 1;
  console.error(
    `service: port ${port} couldn't be watched: ${r.error?.message ?? (r.stderr.trim() || "no exit")}`,
  );
  return false;
}

/** What a restart says of SVC's port when it was HELD, or null. */
export const heldLine = (svc: Pick<Service, "name" | "port">, held: boolean): string | null =>
  held
    ? `${svc.name}: port ${svc.port} was still taken after its stop, so the new start may fail until it is free, and what holds it may answer the health check`
    : null;

type Opts = {
  env?: NodeJS.ProcessEnv;
  platform?: typeof process.platform;
  root?: string;
  host?: ReturnType<typeof serviceHost>;
  /** Its unit was unloaded just before, by the caller. */
  unloaded?: boolean;
};

/** A restart that reached the host's load and failed there: the old unit is already unloaded. */
export class LoadError extends Error {}

/**
 * Start SVC on the current code, or restart it: its needs first, then its unit.
 * A failed load throws LoadError; any earlier failure (a need, the unit's write)
 * throws a plain Error and leaves the running unit alone.
 */
export function restart(
  svc: Service,
  { env = process.env, platform = process.platform, root = ROOT, host, unloaded = false }: Opts = {},
): { file: string; held: boolean } {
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
  const stopped = h.loaded(svc.label);
  if (stopped) h.unload(svc.label);
  clearStarts(svc);
  const other = h.fileOf(svc.label, !atLogin);
  if (other !== file) rmSync(other, { force: true });
  const held = (stopped || unloaded) && portHeld(svc.port, env);
  const r = h.load(svc.label, atLogin);
  if (!r.ok) throw new LoadError(`service ${svc.name}: ${r.out}`);
  return { file, held };
}

/**
 * Stop SVC: unload its unit (its file stays; an `atLogin` service starts again at login).
 */
export function stop(svc: Service, { env = process.env, platform = process.platform, host }: Opts = {}) {
  (host ?? serviceHost(env, platform)).unload(svc.label);
}

/**
 * Remove SVC's unit: unload it, then delete its file in both places (the login plist
 * and the services folder's on launchd; the one unit file on systemd), then have the
 * host forget it (a daemon-reload on systemd, so no stale unit stays loaded; nothing
 * on launchd; RISA-1468). A missing file or an unloaded unit is fine, so a second
 * remove does nothing more. A failed forget is not fatal: it comes back in `forgot`.
 */
export function remove(
  svc: Service,
  { env = process.env, platform = process.platform, host }: Opts = {},
): { forgot: { ok: boolean; out: string } } {
  const h = host ?? serviceHost(env, platform);
  stop(svc, { host: h });
  for (const file of new Set([h.fileOf(svc.label, true), h.fileOf(svc.label, false)])) {
    rmSync(file, { force: true });
    rmSync(`${file}.tmp`, { force: true });
  }
  return { forgot: h.forget(svc.label) };
}
