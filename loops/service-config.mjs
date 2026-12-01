// The service record: the project's declared services (risa.json `services.*`) and
// the machine's opt-ins (~/.risa/services.json, never machine.json), made into one
// record per service this machine runs for a main checkout.
//
// - servicesPath(env): RISA_SERVICES_CONFIG (set empty: none), else ~/.risa/services.json.
// - loadServicesFile({ path, env }): { repos, problems }, never a throw on content. A
//   missing file is no services; unreadable JSON or a wrong shape is a problem.
// - servicesFor({ config, file, main }): { services, problems }. Each record holds
//   name, label, command, health (or null), needs, preflight (or null), port, serve,
//   atLogin, origins, restartOnLand, worktreePorts (or null), env, envLines (the raw
//   env lines), main and dir (where it runs and keeps state: main), sorted by name. An
//   entry with a problem is skipped and the rest load; so is one whose worktreePorts
//   holds any entry's port or overlaps another range anywhere in the file. The file's
//   own problems stay in file.problems: a caller prints both.
// - copyOf(svc, { worktree, port }): the record for a service's copy in a worktree.
//   Pure; the one way a copy is built.
// - worktreeName(path): a worktree's name in a copy's name and label.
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
//         "origins": ["https://web.example.test"], "restartOnLand": false,
//         "worktreePorts": [5300, 5309] } } } ] }
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { CONFIG_NAME, sharedNames } from "./config.mjs";

export const SERVICES_DIR = ".risa";
export const SERVICES_NAME = "services.json";

/** The keys a machine's service entry may hold. */
const ENTRY_KEYS = ["port", "serve", "atLogin", "origins", "restartOnLand", "worktreePorts"];

/** Env names Risa sets itself, which a service's env lines may not. */
const RESERVED_ENV = ["PATH", "PORT", "RISA_SERVICE", "RISA_PREFLIGHT", "RISA_WORKTREE"];

/** The placeholders an env line's template may read. */
const PLACEHOLDERS = ["port", "origin", "main", "name"];

/** @param {unknown} v */
const isObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);

/** @param {unknown} v a whole number from 1024 to 65535 */
const isPort = (v) => Number.isInteger(v) && Number(v) >= 1024 && Number(v) <= 65535;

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
 *   origins: string[], restartOnLand: boolean, worktreePorts: [number, number] | null,
 *   env: Record<string, string>, envLines: string[], main: string, dir: string,
 *   base?: string }} Service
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
  else if (!isPort(e.port)) problems.push(`${at}.port: must be a whole number from 1024 to 65535`);
  if (e.atLogin !== undefined && typeof e.atLogin !== "boolean")
    problems.push(`${at}.atLogin: must be true or false`);
  if (e.serve !== undefined && !(Array.isArray(e.serve) && e.serve.every(oneLine)))
    problems.push(`${at}.serve: must be a list of one-line strings`);
  if (e.origins !== undefined && !(Array.isArray(e.origins) && e.origins.every(isOrigin)))
    problems.push(`${at}.origins: must be a list of http:// or https:// URLs`);
  if (e.restartOnLand !== undefined && typeof e.restartOnLand !== "boolean")
    problems.push(`${at}.restartOnLand: must be true or false`);
  if (e.worktreePorts !== undefined && !isRange(e.worktreePorts))
    problems.push(`${at}.worktreePorts: must be [from, to], whole numbers from 1024 to 65535, from <= to`);
  return problems;
}

/** @param {unknown} v [from, to], each a port, from <= to */
const isRange = (v) => Array.isArray(v) && v.length === 2 && v.every(isPort) && v[0] <= v[1];

/**
 * The range problems across the whole file, every repo: each entry whose worktreePorts
 * holds any entry's port (its own too) or overlaps another entry's range, keyed by
 * "<repo path>\0<name>", each problem naming both. Entries with their own problems
 * are left out: they never run.
 * @param {ServicesFile} file
 * @returns {Map<string, string[]>}
 */
function rangeProblems(file) {
  /** @type {{ key: string, at: string, port: number, range: [number, number] | null }[]} */
  const entries = [];
  for (const repo of file.repos) {
    const home = resolve(repo.path);
    for (const [name, entry] of Object.entries(repo.services)) {
      const at = `${home}: services.${name}`;
      if (entryProblems(entry, at).length) continue;
      const e = /** @type {Record<string, any>} */ (entry);
      entries.push({ key: `${home}\0${name}`, at, port: e.port, range: e.worktreePorts ?? null });
    }
  }
  /** @type {Map<string, string[]>} */
  const found = new Map();
  const add = (/** @type {string} */ key, /** @type {string} */ problem) =>
    found.set(key, [...(found.get(key) ?? []), problem]);
  const show = (/** @type {[number, number]} */ r) => `[${r[0]}, ${r[1]}]`;
  for (const a of entries) {
    if (!a.range) continue;
    const [from, to] = a.range;
    for (const b of entries) {
      if (b.port >= from && b.port <= to)
        add(a.key, `${a.at}.worktreePorts: ${show(a.range)} holds ${b.at}.port ${b.port}; it doesn't run`);
      if (b !== a && b.range && b.range[0] <= to && from <= b.range[1])
        add(
          a.key,
          `${a.at}.worktreePorts: ${show(a.range)} overlaps ${b.at}.worktreePorts ${show(b.range)}; it doesn't run`,
        );
    }
  }
  return found;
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
 * a preflight, then the service's expanded env lines. A copy (base set) gets its base
 * name as RISA_SERVICE and RISA_WORKTREE its worktree's name. Pure.
 * @param {Pick<Service, "name" | "port" | "env"> & Partial<Pick<Service, "base" | "dir">>} svc
 * @param {{ preflight?: boolean }} [opts]
 * @returns {Record<string, string>}
 */
export function serviceEnv(svc, { preflight = false } = {}) {
  return {
    ...(preflight ? {} : { PORT: String(svc.port) }),
    RISA_SERVICE: svc.base ?? svc.name,
    ...(svc.base && svc.dir ? { RISA_WORKTREE: worktreeName(svc.dir) } : {}),
    ...(preflight ? { RISA_PREFLIGHT: "1" } : {}),
    ...svc.env,
  };
}

/**
 * A worktree's name as a copy's name and label take it: its directory's name,
 * lowercased, each run of anything outside a-z0-9 made "-".
 * @param {string} path
 */
export function worktreeName(path) {
  return basename(resolve(path))
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-");
}

/**
 * The record for a service's copy in a worktree: name <name>@<wt>, base the declared
 * name, label <label>.<wt>, dir the worktree, the given port, and no serve lines,
 * origins, atLogin or restartOnLand. Its env lines are filled in again: {port} the
 * copy's port, {origin} http://127.0.0.1:<port>, {main} still the main checkout, {name}
 * the declared name. Pure.
 * @param {Service} svc a main service's record
 * @param {{ worktree: string, port: number }} at
 * @returns {Service}
 */
export function copyOf(svc, { worktree, port }) {
  const dir = resolve(worktree);
  const wt = worktreeName(dir);
  const base = svc.base ?? svc.name;
  const origin = `http://127.0.0.1:${port}`;
  const { env } = expandEnv(svc.envLines, { name: base, port, origins: [origin], main: svc.main });
  return {
    ...svc,
    name: `${base}@${wt}`,
    base,
    label: `${svc.label}.${wt}`,
    port,
    serve: [],
    atLogin: false,
    origins: [],
    restartOnLand: false,
    env,
    dir,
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
  const ranges = rangeProblems(file);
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
      const crossed = ranges.get(`${home}\0${name}`);
      if (crossed) {
        problems.push(...crossed);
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
        worktreePorts: e.worktreePorts ?? null,
        env: expanded.env,
        envLines: decl.env ?? [],
        main: home,
        dir: home,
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
