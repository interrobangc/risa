// The service record: the project's declared services (risa.json `services.*`) and
// the machine's opt-ins (~/.risa/services.json, never machine.json), made into one
// record per service this machine runs for a main checkout.
//
// - servicesPath(env): RISA_SERVICES_CONFIG (set empty: none), else ~/.risa/services.json.
// - loadServicesFile({ path, env }): { repos, problems }, never a throw on content. A
//   missing file is no services; unreadable JSON or a wrong shape is a problem.
// - servicesFor({ config, file, main }): { services, problems }. Each record holds
//   name, label, command, health (or null), needs, preflight (or null), port, serve,
//   atLogin, origins, restartOnLand, env and main, sorted by name. An entry with a
//   problem is skipped and the rest load. The file's own problems stay in
//   file.problems: a caller prints both.
// - serviceEnv(svc, { preflight }): the env a service, its health check and its
//   preflight run with. Pure; the one place that env is built.
//
// `env` comes from risa.json's `services.<name>.env`, `NAME=template` lines read with
// {port}, {origin} (the first of the machine's origins), {main} and {name}. Values come
// only from config, never from .env or secrets. A bad line drops its service.
//
// The machine file's shape:
//   { "repos": [ { "path": "<main checkout>", "services": { "<name>":
//       { "port": 5175, "serve": ["https:443 -> http://127.0.0.1:5175"], "atLogin": false,
//         "origins": ["https://web.example.test"], "restartOnLand": false } } } ] }
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { CONFIG_NAME, sharedNames } from "./config.mjs";

export const SERVICES_DIR = ".risa";
export const SERVICES_NAME = "services.json";

/** The keys a machine's service entry may hold. */
const ENTRY_KEYS = ["port", "serve", "atLogin", "origins", "restartOnLand"];

/** Env names Risa sets itself, which a service's env lines may not. */
const RESERVED_ENV = ["PATH", "PORT", "RISA_SERVICE", "RISA_PREFLIGHT"];

/** The placeholders an env line's template may read. */
const PLACEHOLDERS = ["port", "origin", "main", "name"];

/** @param {unknown} v */
const isObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);

/** @param {unknown} v */
const oneLine = (v) => typeof v === "string" && /^\S(.*\S)?$/.test(v) && !/[\n\r\t]/.test(v);

/** @param {unknown} v an http:// or https:// URL on one line */
const isOrigin = (v) => {
  if (!oneLine(v) || !/^https?:\/\//.test(/** @type {string} */ (v))) return false;
  try {
    return ["http:", "https:"].includes(new URL(/** @type {string} */ (v)).protocol);
  } catch {
    return false;
  }
};

/**
 * Where the machine's services file is, or null when RISA_SERVICES_CONFIG is set empty.
 * @param {Record<string, string | undefined>} [env]
 */
export function servicesPath(env = process.env) {
  if (env.RISA_SERVICES_CONFIG !== undefined)
    return env.RISA_SERVICES_CONFIG ? resolve(env.RISA_SERVICES_CONFIG) : null;
  return join(env.HOME || homedir(), SERVICES_DIR, SERVICES_NAME);
}

/**
 * @typedef {{ path: string, services: Record<string, Record<string, unknown>> }} ServicesRepo
 * @typedef {{ repos: ServicesRepo[], problems: string[] }} ServicesFile
 * @typedef {{ name: string, label: string, command: string, health: string | null,
 *   needs: string[], preflight: string | null, port: number, serve: string[], atLogin: boolean,
 *   origins: string[], restartOnLand: boolean, env: Record<string, string>, main: string }} Service
 */

/**
 * The machine's services file: its repos, and a line per problem. A repo of the wrong
 * shape is skipped; a missing file (or none named) is no repos and no problems.
 * @param {{ path?: string | null, env?: Record<string, string | undefined> }} [opts]
 * @returns {ServicesFile}
 */
export function loadServicesFile({ path, env = process.env } = {}) {
  const file = path === undefined ? servicesPath(env) : path;
  if (!file) return { repos: [], problems: [] };
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code === "ENOENT") return { repos: [], problems: [] };
    return { repos: [], problems: [`${file}: can't read it (${message(e)})`] };
  }
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    return { repos: [], problems: [`${file}: not JSON (${message(e)})`] };
  }
  if (!isObject(raw)) return { repos: [], problems: [`${file}: the file must hold one JSON object`] };
  /** @type {string[]} */
  const problems = [];
  for (const key of Object.keys(raw)) if (key !== "repos") problems.push(`${file}: ${key}: unknown key`);
  if (raw.repos === undefined) return { repos: [], problems };
  if (!Array.isArray(raw.repos))
    return { repos: [], problems: [...problems, `${file}: repos: must be a list`] };
  /** @type {ServicesRepo[]} */
  const repos = [];
  raw.repos.forEach((repo, i) => {
    const at = `${file}: repos.${i}`;
    if (!isObject(repo)) return problems.push(`${at}: must be an object`);
    const unknown = Object.keys(repo).filter((k) => k !== "path" && k !== "services");
    if (unknown.length) return problems.push(...unknown.map((k) => `${at}.${k}: unknown key`));
    if (typeof repo.path !== "string" || repo.path === "")
      return problems.push(`${at}.path: must be the main checkout's path`);
    const services = repo.services ?? {};
    if (!isObject(services)) return problems.push(`${at}.services: must be an object of services`);
    repos.push({ path: repo.path, services: /** @type {ServicesRepo["services"]} */ (services) });
  });
  return { repos, problems };
}

/**
 * The problems with one machine entry, each naming its field.
 * @param {unknown} entry @param {string} at the entry's field (services.web)
 */
function entryProblems(entry, at) {
  if (!isObject(entry)) return [`${at}: must be an object`];
  const e = /** @type {Record<string, unknown>} */ (entry);
  const unknown = Object.keys(e).filter((k) => !ENTRY_KEYS.includes(k));
  if (unknown.length) return unknown.map((k) => `${at}.${k}: unknown key`);
  /** @type {string[]} */
  const problems = [];
  if (e.port === undefined) problems.push(`${at}.port: missing`);
  else if (!Number.isInteger(e.port) || Number(e.port) < 1024 || Number(e.port) > 65535)
    problems.push(`${at}.port: must be a whole number from 1024 to 65535`);
  if (e.atLogin !== undefined && typeof e.atLogin !== "boolean")
    problems.push(`${at}.atLogin: must be true or false`);
  if (e.serve !== undefined && !(Array.isArray(e.serve) && e.serve.every(oneLine)))
    problems.push(`${at}.serve: must be a list of one-line strings`);
  if (e.origins !== undefined && !(Array.isArray(e.origins) && e.origins.every(isOrigin)))
    problems.push(`${at}.origins: must be a list of http:// or https:// URLs`);
  if (e.restartOnLand !== undefined && typeof e.restartOnLand !== "boolean")
    problems.push(`${at}.restartOnLand: must be true or false`);
  return problems;
}

/**
 * A service's env lines expanded, or the problems with them, each naming the service
 * and the line.
 * @param {unknown} lines risa.json's services.<name>.env
 * @param {{ name: string, port: number, origins: string[], main: string }} svc
 * @returns {{ env: Record<string, string>, problems: string[] }}
 */
function expandEnv(lines, { name, port, origins, main }) {
  /** @type {Record<string, string>} */
  const env = {};
  /** @type {string[]} */
  const problems = [];
  /** @type {Record<string, string | undefined>} */
  const values = { port: String(port), origin: origins[0], main, name };
  for (const line of /** @type {string[]} */ (lines ?? [])) {
    const at = `${CONFIG_NAME}: services.${name}.env: ${line}`;
    const eq = line.indexOf("=");
    const key = eq < 0 ? line : line.slice(0, eq);
    if (eq < 0 || !/^[A-Z_][A-Z0-9_]*$/.test(key)) {
      problems.push(`${at}: must be NAME=value, the name in A-Z, 0-9 and _`);
      continue;
    }
    if (RESERVED_ENV.includes(key)) {
      problems.push(`${at}: ${key} is set by Risa`);
      continue;
    }
    /** @type {string[]} */
    const bad = [];
    const value = line.slice(eq + 1).replace(/\{([A-Za-z_]\w*)\}/g, (whole, p) => {
      if (!PLACEHOLDERS.includes(p))
        bad.push(`{${p}} is not a placeholder (${PLACEHOLDERS.map((x) => `{${x}}`).join(", ")})`);
      else if (values[p] === undefined) bad.push(`{${p}} needs origins in this machine's entry`);
      return values[p] ?? whole;
    });
    if (bad.length) {
      problems.push(`${at}: ${[...new Set(bad)].join("; ")}`);
      continue;
    }
    env[key] = value;
  }
  return { env, problems };
}

/**
 * The env a service, its health check and its preflight run with: PORT (not for a
 * preflight, which must never bind the live port), RISA_SERVICE, RISA_PREFLIGHT=1 for
 * a preflight, then the service's expanded env lines. Pure.
 * @param {Pick<Service, "name" | "port" | "env">} svc
 * @param {{ preflight?: boolean }} [opts]
 * @returns {Record<string, string>}
 */
export function serviceEnv(svc, { preflight = false } = {}) {
  return {
    ...(preflight ? {} : { PORT: String(svc.port) }),
    RISA_SERVICE: svc.name,
    ...(preflight ? { RISA_PREFLIGHT: "1" } : {}),
    ...svc.env,
  };
}

/**
 * This machine's services for one main checkout, sorted by name: the project's
 * declarations joined with the machine's opt-ins. Entries with a problem are skipped.
 * @param {{ config: Record<string, any>, file: ServicesFile, main: string }} opts
 * @returns {{ services: Service[], problems: string[] }}
 */
export function servicesFor({ config, file, main }) {
  const home = resolve(main);
  const declared = /** @type {Record<string, Record<string, any>>} */ (config.services ?? {});
  const { serviceLabel } = sharedNames(config);
  /** @type {string[]} */
  const problems = [];
  const repos = file.repos.filter((r) => resolve(r.path) === home);
  if (!repos.length) return { services: [], problems };
  /** @type {Service[]} */
  const wanted = [];
  for (const repo of repos)
    for (const [name, entry] of Object.entries(repo.services)) {
      const at = `${home}: services.${name}`;
      const decl = declared[name];
      if (!decl) {
        problems.push(`${at}: ${CONFIG_NAME} declares no such service`);
        continue;
      }
      if (!decl.command) {
        problems.push(`${CONFIG_NAME}: services.${name}.command: missing`);
        continue;
      }
      const found = entryProblems(entry, at);
      if (found.length) {
        problems.push(...found);
        continue;
      }
      const e = /** @type {Record<string, any>} */ (entry);
      const origins = e.origins ?? [];
      const expanded = expandEnv(decl.env, { name, port: e.port, origins, main: home });
      if (expanded.problems.length) {
        problems.push(...expanded.problems);
        continue;
      }
      wanted.push({
        name,
        label: serviceLabel(name),
        command: decl.command,
        health: decl.health ?? null,
        needs: decl.needs ?? [],
        preflight: decl.preflight ?? null,
        port: e.port,
        serve: e.serve ?? [],
        atLogin: e.atLogin ?? false,
        origins,
        restartOnLand: e.restartOnLand ?? false,
        env: expanded.env,
        main: home,
      });
    }
  /** @type {Map<number, string[]>} */
  const byPort = new Map();
  for (const s of wanted) byPort.set(s.port, [...(byPort.get(s.port) ?? []), s.name]);
  const shared = new Set();
  for (const [port, names] of byPort)
    if (names.length > 1) {
      const fields = [...names]
        .sort()
        .map((n) => `services.${n}.port`)
        .join(", ");
      problems.push(`${home}: ${fields}: ${port} is shared; none of them runs`);
      names.forEach((n) => shared.add(n));
    }
  const services = wanted.filter((s) => !shared.has(s.name)).sort((a, b) => a.name.localeCompare(b.name));
  return { services, problems };
}

const message = (/** @type {unknown} */ e) => (e instanceof Error ? e.message : String(e));
