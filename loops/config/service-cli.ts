// risa service: start, restart, stop and read this machine's services for the project
// (the services PRD, _The command_). It finds the main checkout of the folder it runs
// in, loads the project config (loadConfig) and the machine's services file
// (loadServicesFile: ~/.risa/services.json, or RISA_SERVICES_CONFIG), and joins them
// (servicesFor). Only a service both declared in the project config and opted into in
// the services file is known here.
//
// In the main checkout it acts on the services themselves:
//
//   risa service restart <name>          its needs, then its unit, (re)loaded on the
//                                        current code (config/service.ts restart)
//   risa service stop <name> --user      unloads it; only the user stops a service, so
//                                        under CLAUDECODE it refuses without --user
//   risa service status [<name>] [--json]
//                                        each file problem on its own line, then one
//                                        line per service (config/service-state.ts
//                                        serviceLine); --json: the stateOf records (the
//                                        problems go to stderr). Under each line, its
//                                        serve warnings (config/service-serve.ts), or once
//                                        `serve: unknown (...)`. Exit 1 when any listed
//                                        service is down, waiting or unhealthy; serve
//                                        warnings never fail it. Under a service whose
//                                        unit file no longer fits it (config/service.ts
//                                        unitDrift: a moved checkout, a removed
//                                        release), `unit stale: <reason>: risa service
//                                        restart <name>`, and exit 1 (--json: `drift`,
//                                        the reason or null; RISA-2321). Then each worktree
//                                        copy (config/service-ports.ts copies):
//                                        `<name>@<wt>  port <n>  <worktree path>` and
//                                        its state, or `worktree gone`, and under a live
//                                        one its serve warning (funnel to its port); a
//                                        copy never sets the exit code
//   risa service --help                  this usage
//
// In a worktree (its checkout root is not the main checkout) it acts on this
// worktree's copies (the services-3 PRD, _The command_), of a service with a
// `worktreePorts` range:
//
//   risa service restart <name>          the copy's port (config/service-ports.ts portFor,
//                                        reaping gone worktrees' copies through
//                                        config/service.ts remove), its record
//                                        (config/service-config.ts copyOf), its unit restarted;
//                                        with no range, the main checkout's service,
//                                        restarted as in the main checkout (a hotfix lands,
//                                        then restarts it on the landed code; RISA-3770),
//                                        unless it sets restartOnLand: then it refuses, as
//                                        the landing restarts it (RISA-2741)
//   risa service stop <name>             unloads the copy; no --user needed; with no range
//                                        it refuses (there is no copy), naming the main
//                                        checkout
//   risa service status [<name>] [--json]
//                                        this worktree's copies, each with its serve
//                                        warning (funnel to its port); exit 1 when one
//                                        is down, waiting or unhealthy
//
// --json records carry `worktree`: the copy's worktree path, or null for a main service,
// and a main service's `restartOnLand` (serve_stack names it; RISA-2741).
// Exit 2: a usage error, a config that doesn't load, an unknown name (the refusal lists
// the known ones), a stop refused under CLAUDECODE, a stop of a service with no range in
// a worktree (naming `risa service stop <name> --user` in the main checkout), or a
// restart of a restartOnLand service with no range in a worktree (the landing restarts
// it; RISA-2741). Exit 1: a failed restart (a need failed, the host refused, no free port)
// or a failing status.
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import {
  CONFIG_NAME,
  ConfigError,
  checkoutRoot,
  configIn,
  configPath,
  loadConfig,
  sharedNames,
} from "./config.mjs";
import { serviceHost } from "./host.mjs";
import { isMain } from "../shared/is-main.mjs";
import { mainOf } from "./machine.mjs";
import { copyOf, loadServicesFile, servicesFor } from "./service-config.ts";
import { copies, portFor } from "./service-ports.ts";
import { SERVE_UNKNOWN, serveCheck } from "./service-serve.ts";
import { isFailing, serviceLine, stateOf } from "./service-state.ts";
import { remove, restart, stop, unitDrift } from "./service.ts";

export const USAGE = `usage: risa service restart <name>
       risa service stop <name> --user
       risa service status [<name>] [--json]
       risa service --help
A service is one the project config declares (services.<name>) and this machine opts
into (~/.risa/services.json, or RISA_SERVICES_CONFIG). In a worktree each command acts
on this worktree's copy of the service, on its own port from the service's
worktreePorts range, and stop needs no --user; a service with no range has no copy:
restart restarts the main checkout's service (unless it sets restartOnLand: the landing
restarts it) and stop refuses. In the main checkout status also lists every worktree
copy.`;

/** A refusal or failure: its message and exit code. */
export class ServiceCliError extends Error {
  code: number;
  constructor(message: string, code = 2) {
    super(message);
    this.code = code;
  }
}

/**
 * The arguments: the verb, the name, and the flags.
 */
export function parseArgs(argv: string[]) {
  const words: string[] = [];
  let json = false;
  let user = false;
  let help = false;
  for (const a of argv) {
    if (a === "--json") json = true;
    else if (a === "--user") user = true;
    else if (a === "--help" || a === "-h") help = true;
    else if (a.startsWith("-")) throw new ServiceCliError(`risa service: unknown option ${a}\n${USAGE}`);
    else words.push(a);
  }
  const [verb, name, ...rest] = words;
  if (help) return { verb: "help", name: undefined, json, user };
  if (!verb || !["restart", "stop", "status"].includes(verb))
    throw new ServiceCliError(verb ? `risa service: unknown command ${verb}\n${USAGE}` : USAGE);
  if (rest.length) throw new ServiceCliError(`risa service: too many arguments\n${USAGE}`);
  if (verb !== "status" && !name) throw new ServiceCliError(`risa service ${verb}: name a service\n${USAGE}`);
  if (json && verb !== "status") throw new ServiceCliError(`risa service: --json is for status\n${USAGE}`);
  if (user && verb !== "stop") throw new ServiceCliError(`risa service: --user is for stop\n${USAGE}`);
  return { verb, name, json, user };
}

const real = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
};

/**
 * This machine's services for the project CWD is in, and the problems with them;
 * worktree: the checkout root when it is not the main checkout, else null; labelOf: a
 * declared name's unit label.
 */
export function servicesHere({ env, cwd }: { env: NodeJS.ProcessEnv; cwd: string }) {
  const top = checkoutRoot(cwd);
  if (!top) throw new ServiceCliError("risa service: not in a project's checkout: run it from one");
  const main = real(mainOf(top) ?? top);
  const here = real(top);
  const worktree = here === main ? null : here;
  // A found RISA_CONFIG naming another or a removed checkout gives way to CWD's
  // checkout's (configPath); a pin stays (RISA-1917).
  const path = env.RISA_CONFIG ? configPath(env, cwd) : configIn(main) || join(main, CONFIG_NAME);
  let config;
  try {
    ({ config } = loadConfig({ path, env }));
  } catch (e) {
    if (e instanceof ConfigError) throw new ServiceCliError(`risa service: ${e.problems.join("; ")}`);
    throw e;
  }
  const file = loadServicesFile({ env });
  const { services, problems } = servicesFor({ config, file, main });
  const { serviceLabel } = sharedNames(config);
  return { main, worktree, services, labelOf: serviceLabel, problems: [...file.problems, ...problems] };
}

/**
 * The service named NAME, or a refusal listing the known names.
 */
function pick(services: ReturnType<typeof servicesHere>["services"], name: string) {
  const svc = services.find((s) => s.name === name);
  if (svc) return svc;
  const known = services.map((s) => s.name);
  throw new ServiceCliError(
    `risa service: no service ${name} on this machine (declared in ${CONFIG_NAME} and opted into in its services file); known: ${known.length ? known.join(", ") : "none"}`,
  );
}

/**
 * Why SVC's written unit file (its own place first, then the other) no longer fits it,
 * or null: none written, or it fits.
 */
function driftOf(svc: any, host: ReturnType<typeof serviceHost>) {
  const atLogin = svc.atLogin === true;
  const file = [host.fileOf(svc.label, atLogin), host.fileOf(svc.label, !atLogin)].find((f) => existsSync(f));
  return file ? unitDrift(svc, readFileSync(file, "utf8")) : null;
}

/** The state part of a status line: serviceLine without its name and port. */
const stateText = (svc: any, state: any, now: number) =>
  serviceLine(svc, state, now)
    .split("  ")
    .slice(svc.port ? 2 : 1)
    .join("  ");

/**
 * Restart the main checkout's service SVC on its current code; PROBLEMS go to err.
 */
function restartMain(
  svc: ReturnType<typeof servicesHere>["services"][number],
  problems: string[],
  env: NodeJS.ProcessEnv,
) {
  try {
    const { file } = restart(svc, { env });
    return { out: [`restarted ${svc.name} (${file})`], err: problems, code: 0 };
  } catch (e) {
    throw new ServiceCliError(`risa service: ${e instanceof Error ? e.message : e}`, 1);
  }
}

/**
 * Run `risa service` with ARGV. Resolves { out, err, code }; rejects with a
 * ServiceCliError on a refusal. LISTENING is the free-port probe portFor uses.
 */
export async function runService(
  argv: string[],
  {
    env = process.env,
    cwd = process.cwd(),
    now = Date.now(),
    listening,
  }: {
    env?: NodeJS.ProcessEnv;
    cwd?: string;
    now?: number;
    listening?: (port: number) => boolean | Promise<boolean>;
  } = {},
) {
  const args = parseArgs(argv);
  if (args.verb === "help") return { out: [USAGE], err: [], code: 0 };
  const here = servicesHere({ env, cwd });
  if (here.worktree) return inWorktree(args, here, { env, now, listening });
  const { main, services, problems } = here;
  if (args.verb === "stop" && env.CLAUDECODE && !args.user)
    throw new ServiceCliError(
      `risa service: only the user stops a service: run \`! risa service stop ${args.name} --user\``,
    );
  if (args.verb === "restart") return restartMain(pick(services, args.name as string), problems, env);
  if (args.verb === "stop") {
    const svc = pick(services, args.name as string);
    stop(svc, { env });
    return { out: [`stopped ${svc.name}`], err: problems, code: 0 };
  }
  const listed = args.name ? [pick(services, args.name)] : services;
  const recorded = copies(main).filter((c) => !args.name || c.service === args.name);
  const host = listed.length || recorded.length ? serviceHost(env) : null;
  const states = listed.map((svc) => ({
    svc,
    state: stateOf(svc, { host: host as any, env }),
    drift: driftOf(svc, host as any),
  }));
  // A copy's record and state; one whose worktree is gone has no state.
  const copyStates = recorded.map((c) => {
    const svc = copyOf(baseOf(here, c.service), { worktree: c.worktree, port: c.port });
    return { c, svc, state: c.gone ? null : stateOf(svc, { host: host as any, env }) };
  });
  // Only the main services set the exit code: never a copy, never a serve warning.
  const code = states.some(({ state, drift }) => isFailing(state) || drift) ? 1 : 0;
  // Tailscale is read for the listed services and every live copy: a copy has no serve
  // lines, so it warns only of funnel to its own port.
  const serve = serveCheck([...listed, ...copyStates.filter(({ c }) => !c.gone).map(({ svc }) => svc)], {
    env,
  });
  const serveOf = (name: string) => (serve.unknown ? null : (serve.warnings.get(name) ?? []));
  if (args.json) {
    const records = [
      ...states.map(({ svc, state, drift }) => ({
        name: svc.name,
        port: svc.port,
        worktree: null,
        restartOnLand: svc.restartOnLand,
        ...state,
        serve: serveOf(svc.name),
        drift,
      })),
      ...copyStates.map(({ c, svc, state }) => ({
        name: svc.name,
        port: c.port,
        worktree: c.worktree,
        gone: c.gone,
        ...(state ?? {}),
        serve: c.gone ? [] : serveOf(svc.name),
      })),
    ];
    return { out: [JSON.stringify(records, null, 2)], err: problems, code };
  }
  const lines = [...problems];
  for (const { svc, state, drift } of states) {
    lines.push(serviceLine(svc, state, now));
    if (drift) lines.push(`  unit stale: ${drift}: risa service restart ${svc.name}`);
    for (const w of serve.warnings.get(svc.name) ?? []) lines.push(`  ${w}`);
  }
  if (!listed.length) lines.push("no services on this machine for this project");
  for (const { c, svc, state } of copyStates) {
    lines.push(
      `${svc.name}  port ${c.port}  ${c.worktree}  ${state ? stateText(svc, state, now) : "worktree gone"}`,
    );
    for (const w of serve.warnings.get(svc.name) ?? []) lines.push(`  ${w}`);
  }
  if (serve.unknown) lines.push(SERVE_UNKNOWN);
  return { out: lines, err: [], code };
}

/**
 * The main record of service NAME, for building its copy: the opted-in one, else (a
 * copy recorded for a service no longer opted into) a bare record with its label.
 */
function baseOf({ services, labelOf, main }: ReturnType<typeof servicesHere>, name: string) {
  return (
    services.find((s) => s.name === name) ??
    ({
      name,
      label: labelOf(name),
      command: "",
      port: 0,
      env: {},
      envLines: [],
      main,
      dir: main,
    } as any)
  );
}

/**
 * `risa service` in a worktree: ARGS act on this worktree's copies.
 */
async function inWorktree(
  args: ReturnType<typeof parseArgs>,
  here: ReturnType<typeof servicesHere>,
  {
    env,
    now,
    listening,
  }: { env: NodeJS.ProcessEnv; now: number; listening?: (port: number) => boolean | Promise<boolean> },
) {
  const { main, services, problems } = here;
  const worktree = here.worktree as string;
  const ranged = (name: string) => {
    const svc = pick(services, name);
    // A service the landing restarts (restartOnLand, service-landed.ts) needs no hand
    // restart: the refusal says so, so an orchestrator lands and waits (RISA-2741).
    // A stop of one it doesn't names the main checkout: there is no copy to stop.
    if (!svc.worktreePorts)
      throw new ServiceCliError(
        `risa service: ${name} has no worktreePorts range on this machine (~/.risa/services.json, or RISA_SERVICES_CONFIG), so it has no copy in a worktree` +
          (svc.restartOnLand
            ? `; it sets restartOnLand, so a landing restarts it itself: land, then wait for the notice "restarted ${name} on <sha7>" (nothing to restart by hand)`
            : `; the user stops the main checkout's service with \`risa service stop ${name} --user\` in ${main}`),
      );
    return svc;
  };
  const mine = copies(main).filter((c) => c.worktree === worktree);
  if (args.verb === "restart") {
    // No range and no restartOnLand: no copy, and no landing restarts it, so restart the
    // main checkout's service, which runs the landed code (a hotfix's step; RISA-3770).
    const plain = pick(services, args.name as string);
    if (!plain.worktreePorts && !plain.restartOnLand) return restartMain(plain, problems, env);
    const svc = ranged(args.name as string);
    try {
      const port = await portFor(main, svc, worktree, {
        ...(listening ? { listening } : {}),
        stop: (service, tree) => {
          const at = copies(main).find((c) => c.service === service && c.worktree === tree);
          remove(copyOf(baseOf(here, service), { worktree: tree, port: at?.port ?? 0 }), { env });
        },
      });
      const copy = copyOf(svc, { worktree, port });
      const { file } = restart(copy, { env });
      return { out: [`restarted ${copy.name} on port ${port} (${file})`], err: problems, code: 0 };
    } catch (e) {
      throw new ServiceCliError(`risa service: ${e instanceof Error ? e.message : e}`, 1);
    }
  }
  if (args.verb === "stop") {
    const svc = ranged(args.name as string);
    const at = mine.find((c) => c.service === svc.name);
    const copy = copyOf(svc, { worktree, port: at?.port ?? svc.port });
    stop(copy, { env });
    return { out: [`stopped ${copy.name}`], err: problems, code: 0 };
  }
  if (args.name) pick(services, args.name);
  const listed = mine
    .filter((c) => !args.name || c.service === args.name)
    .map((c) => copyOf(baseOf(here, c.service), { worktree, port: c.port }));
  const host = listed.length ? serviceHost(env) : null;
  const states = listed.map((svc) => ({
    svc,
    state: stateOf(svc, { host: host as any, env }),
  }));
  const code = states.some(({ state }) => isFailing(state)) ? 1 : 0;
  const serve = serveCheck(listed, { env });
  if (args.json) {
    const records = states.map(({ svc, state }) => ({
      name: svc.name,
      port: svc.port,
      worktree,
      ...state,
      serve: serve.unknown ? null : (serve.warnings.get(svc.name) ?? []),
    }));
    return { out: [JSON.stringify(records, null, 2)], err: problems, code };
  }
  const lines = [...problems];
  for (const { svc, state } of states) {
    lines.push(serviceLine(svc, state, now));
    for (const w of serve.warnings.get(svc.name) ?? []) lines.push(`  ${w}`);
  }
  if (serve.unknown) lines.push(SERVE_UNKNOWN);
  if (!listed.length) lines.push("no service copies in this worktree");
  return { out: lines, err: [], code };
}

if (isMain(import.meta.url)) {
  try {
    const { out, err, code } = await runService(process.argv.slice(2));
    for (const line of err) process.stderr.write(`${line}\n`);
    for (const line of out) process.stdout.write(`${line}\n`);
    process.exitCode = code;
  } catch (e) {
    if (!(e instanceof ServiceCliError)) throw e;
    process.stderr.write(`${e.message}\n`);
    process.exitCode = e.code;
  }
}
