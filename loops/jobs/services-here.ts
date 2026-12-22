// A project's services on this machine, as others read them (door.ts): the ones the folder a command
// runs in has, which of them run, and the lines `risa status` prints of them. It has no top-level
// await, unlike service-cli.ts: the door is loaded with require().
import { realpathSync } from "node:fs";
import { join } from "node:path";
import {
  CONFIG_NAME,
  ConfigError,
  checkoutRoot,
  configIn,
  configPath,
  loadConfig,
  sharedNames,
} from "../config/config.ts";
import { serviceHost } from "../config/host.ts";
import { mainOf } from "../config/machine.ts";
import { loadServicesFile, servicesFor } from "./service-config.ts";
import { SERVE_UNKNOWN, serveCheck } from "./service-serve.ts";
import { serviceLine, stateOf } from "./service-state.ts";

/** A refusal or failure: its message and exit code. */
export class ServiceCliError extends Error {
  code: number;
  constructor(message: string, code = 2) {
    super(message);
    this.code = code;
  }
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

/** The services that run now of the project CWD is in, each with its pid; throws as servicesHere does. */
export function runningServices(where: {
  env: NodeJS.ProcessEnv;
  cwd: string;
}): { name: string; pid: number }[] {
  const { services } = servicesHere(where);
  if (!services.length) return [];
  const host = serviceHost(where.env);
  return services.flatMap(({ name, label }) => {
    const pid = host.pidOf(label);
    return pid ? [{ name, pid }] : [];
  });
}

/**
 * This machine's services for MAIN as status prints them: the problems with them, and a line per
 * service with its serve warnings under it. Their health checks share HEALTHMS.
 */
export function serviceLines({
  main,
  env,
  now,
  healthMs,
}: {
  main: string;
  env: NodeJS.ProcessEnv;
  now: number;
  healthMs: number;
}): { problems: string[]; lines: string[] } {
  const file = loadServicesFile({ env });
  const { services, problems } = servicesFor({ config: loadConfig({ env }).config, file, main });
  const all = [...file.problems, ...problems];
  if (!services.length) return { problems: all, lines: [] };
  const host = serviceHost(env);
  const boundMs = Math.floor(healthMs / services.length);
  const states = services.map((svc) => stateOf(svc, { host, env, boundMs }));
  const serve = serveCheck(services, { env });
  const lines = services.flatMap((svc, i) => [
    serviceLine(svc, states[i], now),
    ...(serve.warnings.get(svc.name) ?? []).map((w) => `  ${w}`),
  ]);
  return { problems: all, lines: serve.unknown ? [...lines, SERVE_UNKNOWN] : lines };
}
