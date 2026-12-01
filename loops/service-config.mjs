// The service record: the project's declared services (risa.json `services.*`) and
// the machine's opt-ins (~/.risa/services.json, never machine.json), made into one
// record per service this machine runs for a main checkout.
//
// - servicesPath(env): RISA_SERVICES_CONFIG (set empty: none), else ~/.risa/services.json.
// - loadServicesFile({ path, env }): { repos, problems }, never a throw on content. A
//   missing file is no services; unreadable JSON or a wrong shape is a problem.
// - servicesFor({ config, file, main }): { services, problems }. Each record holds
//   name, label, command, health (or null), needs, port, serve, atLogin and main,
//   sorted by name. An entry with a problem is skipped and the rest load. The file's
//   own problems stay in file.problems: a caller prints both.
//
// The machine file's shape:
//   { "repos": [ { "path": "<main checkout>", "services": { "<name>":
//       { "port": 5175, "serve": ["https:443 -> http://127.0.0.1:5175"], "atLogin": false } } } ] }
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { CONFIG_NAME, sharedNames } from "./config.mjs";

export const SERVICES_DIR = ".risa";
export const SERVICES_NAME = "services.json";

/** The keys a machine's service entry may hold. */
const ENTRY_KEYS = ["port", "serve", "atLogin"];

/** @param {unknown} v */
const isObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);

/** @param {unknown} v */
const oneLine = (v) => typeof v === "string" && /^\S(.*\S)?$/.test(v) && !/[\n\r\t]/.test(v);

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
 *   needs: string[], port: number, serve: string[], atLogin: boolean, main: string }} Service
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
  return problems;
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
      wanted.push({
        name,
        label: serviceLabel(name),
        command: decl.command,
        health: decl.health ?? null,
        needs: decl.needs ?? [],
        port: e.port,
        serve: e.serve ?? [],
        atLogin: e.atLogin ?? false,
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
