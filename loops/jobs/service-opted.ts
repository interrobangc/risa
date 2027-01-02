// The services of a main checkout that opt into the restart on landed code (`restartOnLand`), the last restart
// asked for (landed.json), and which of them run older code than the checkout has. Read by service-landed.ts, which
// restarts them, and by others through the door: it has no top-level await.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { loadConfig } from "../config/config.ts";
import { serviceHost } from "../config/host.ts";
import { landingConfig, loadServicesFile, servicesFor } from "./service-config.ts";
import type { Service } from "./service-config.ts";
import { codeOf } from "./service-state.ts";

/** How long git may take to say MAIN's HEAD, in ms. */
const GIT_LIMIT_MS = 5_000;

/** <main>/.loops/.services: the request, its log and the preflight logs. */
export const landedDir = (main: string) => join(main, ".loops", ".services");
export const landedFile = (main: string) => join(landedDir(main), "landed.json");

/** A landing's request: its commit, the commands it handed in: what prints the release to run from, and what posts a notice. */
export type Landed = { id: string; sha: string; at: number; rootFrom?: string; notify?: string };

/** The files whose failed read was said: once per process. */
const said = new Set<string>();

/** The request in landed.json, or null. */
export function readLanded(main: string): Landed | null {
  const file = landedFile(main);
  try {
    const v = JSON.parse(readFileSync(file, "utf8"));
    return v && typeof v === "object" && typeof v.id === "string" ? v : null;
  } catch (e) {
    const { code, message } = e as NodeJS.ErrnoException;
    if (code !== "ENOENT" && code !== "ENOTDIR" && !said.has(file)) {
      said.add(file);
      console.error(`service-opted: reading ${file} failed: ${message}`);
    }
    return null;
  }
}

/**
 * This machine's services for MAIN that opt into the restart after a landing, and
 * why any the services file opts in isn't among them (its config doesn't declare it
 * or can't be read, its entry is wrong), or null.
 */
export function optedIn(main: string, env: NodeJS.ProcessEnv): { services: Service[]; lost: string | null } {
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

/** Running services on older code than MAIN's HEAD, each with the commit it runs. */
export type Behind = { head: string; services: { name: string; sha: string }[] };

/**
 * MAIN's services that opt into the restart on landed code and run another commit than its HEAD; null: none does, or
 * a restart on HEAD was asked for already. Throws where git can't say HEAD. One that is down isn't among them: it may have been stopped on purpose.
 */
export function servicesBehind(
  main: string,
  env: NodeJS.ProcessEnv,
  host?: Pick<ReturnType<typeof serviceHost>, "pidOf">,
): Behind | null {
  const home = resolve(main);
  const { services } = optedIn(home, env);
  if (!services.length) return null;
  const r = spawnSync("git", ["-C", home, "rev-parse", "HEAD"], { encoding: "utf8", timeout: GIT_LIMIT_MS });
  const head = r.status === 0 ? r.stdout.trim() : "";
  if (!head)
    throw new Error(
      `git couldn't say ${home}'s HEAD (${r.error?.message ?? (r.stderr.trim() || "no reason given")})`,
    );
  if (readLanded(home)?.sha === head) return null;
  const old = services.flatMap((svc) => {
    const sha = codeOf(svc);
    return sha && sha !== head ? [{ name: svc.name, label: svc.label, sha }] : [];
  });
  if (!old.length) return null;
  const on = host ?? serviceHost(env);
  const running = old.filter(({ label }) => on.pidOf(label));
  return running.length ? { head, services: running.map(({ name, sha }) => ({ name, sha })) } : null;
}
