// risa service: start, restart, stop and read this machine's services for the project
// (the services PRD, _The command_). It finds the main checkout of the folder it runs
// in, loads the project config (loadConfig) and the machine's services file
// (loadServicesFile: ~/.risa/services.json, or RISA_SERVICES_CONFIG), and joins them
// (servicesFor). Only a service both declared in the project config and opted into in
// the services file is known here.
//
//   risa service restart <name>          its needs, then its unit, (re)loaded on the
//                                        current code (service.mjs restart)
//   risa service stop <name> --user      unloads it; only the user stops a service, so
//                                        under CLAUDECODE it refuses without --user
//   risa service status [<name>] [--json]
//                                        each file problem on its own line, then one
//                                        line per service (service-state.mjs
//                                        serviceLine); --json: the stateOf records (the
//                                        problems go to stderr). Under each line, its
//                                        serve warnings (service-serve.mjs), or once
//                                        `serve: unknown (...)`. Exit 1 when any listed
//                                        service is down, waiting or unhealthy; serve
//                                        warnings never fail it
//   risa service --help                  this usage
//
// Exit 2: a usage error, a config that doesn't load, an unknown name (the refusal lists
// the known ones), or a stop refused under CLAUDECODE. Exit 1: a failed restart (a need
// failed, the host refused) or a failing status.
import { realpathSync } from "node:fs";
import { join } from "node:path";
import { CONFIG_NAME, ConfigError, checkoutRoot, configIn, loadConfig } from "./config.mjs";
import { serviceHost } from "./host.mjs";
import { isMain } from "./is-main.mjs";
import { mainOf } from "./machine.mjs";
import { loadServicesFile, servicesFor } from "./service-config.mjs";
import { SERVE_UNKNOWN, serveCheck } from "./service-serve.mjs";
import { isFailing, serviceLine, stateOf } from "./service-state.mjs";
import { restart, stop } from "./service.mjs";

export const USAGE = `usage: risa service restart <name>
       risa service stop <name> --user
       risa service status [<name>] [--json]
       risa service --help
A service is one the project config declares (services.<name>) and this machine opts
into (~/.risa/services.json, or RISA_SERVICES_CONFIG).`;

/** A refusal or failure: its message and exit code. */
export class ServiceCliError extends Error {
  /** @param {string} message @param {number} [code] */
  constructor(message, code = 2) {
    super(message);
    this.code = code;
  }
}

/**
 * The arguments: the verb, the name, and the flags.
 * @param {string[]} argv
 */
export function parseArgs(argv) {
  const words = [];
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

const real = (/** @type {string} */ p) => {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
};

/**
 * This machine's services for the project CWD is in, and the problems with them.
 * @param {{ env: NodeJS.ProcessEnv, cwd: string }} ctx
 */
export function servicesHere({ env, cwd }) {
  const top = checkoutRoot(cwd);
  if (!top) throw new ServiceCliError("risa service: not in a project's checkout: run it from one");
  const main = real(mainOf(top) ?? top);
  const path = env.RISA_CONFIG || configIn(main) || join(main, CONFIG_NAME);
  let config;
  try {
    ({ config } = loadConfig({ path, env }));
  } catch (e) {
    if (e instanceof ConfigError) throw new ServiceCliError(`risa service: ${e.problems.join("; ")}`);
    throw e;
  }
  const file = loadServicesFile({ env });
  const { services, problems } = servicesFor({ config, file, main });
  return { main, services, problems: [...file.problems, ...problems] };
}

/**
 * The service named NAME, or a refusal listing the known names.
 * @param {ReturnType<typeof servicesHere>["services"]} services @param {string} name
 */
function pick(services, name) {
  const svc = services.find((s) => s.name === name);
  if (svc) return svc;
  const known = services.map((s) => s.name);
  throw new ServiceCliError(
    `risa service: no service ${name} on this machine (declared in ${CONFIG_NAME} and opted into in its services file); known: ${known.length ? known.join(", ") : "none"}`,
  );
}

/**
 * Run `risa service` with ARGV. Returns { out, err, code }; throws a ServiceCliError on a refusal.
 * @param {string[]} argv
 * @param {{ env?: NodeJS.ProcessEnv, cwd?: string, now?: number }} [ctx]
 */
export function runService(argv, { env = process.env, cwd = process.cwd(), now = Date.now() } = {}) {
  const args = parseArgs(argv);
  if (args.verb === "help") return { out: [USAGE], err: [], code: 0 };
  if (args.verb === "stop" && env.CLAUDECODE && !args.user)
    throw new ServiceCliError(
      `risa service: only the user stops a service: run \`! risa service stop ${args.name} --user\``,
    );
  const { services, problems } = servicesHere({ env, cwd });
  if (args.verb === "restart") {
    const svc = pick(services, /** @type {string} */ (args.name));
    try {
      const { file } = restart(svc, { env });
      return { out: [`restarted ${svc.name} (${file})`], err: problems, code: 0 };
    } catch (e) {
      throw new ServiceCliError(`risa service: ${e instanceof Error ? e.message : e}`, 1);
    }
  }
  if (args.verb === "stop") {
    const svc = pick(services, /** @type {string} */ (args.name));
    stop(svc, { env });
    return { out: [`stopped ${svc.name}`], err: problems, code: 0 };
  }
  const listed = args.name ? [pick(services, args.name)] : services;
  const host = listed.length ? serviceHost(env) : null;
  const states = listed.map((svc) => ({
    svc,
    state: stateOf(svc, { host: /** @type {any} */ (host), env }),
  }));
  // Serve warnings never change the exit code: only the services' own state does.
  const code = states.some(({ state }) => isFailing(state)) ? 1 : 0;
  const serve = serveCheck(listed, { env });
  if (args.json) {
    const records = states.map(({ svc, state }) => ({
      name: svc.name,
      port: svc.port,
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
  if (!listed.length) lines.push("no services on this machine for this project");
  return { out: lines, err: [], code };
}

if (isMain(import.meta.url)) {
  try {
    const { out, err, code } = runService(process.argv.slice(2));
    for (const line of err) process.stderr.write(`${line}\n`);
    for (const line of out) process.stdout.write(`${line}\n`);
    process.exitCode = code;
  } catch (e) {
    if (!(e instanceof ServiceCliError)) throw e;
    process.stderr.write(`${e.message}\n`);
    process.exitCode = e.code;
  }
}
