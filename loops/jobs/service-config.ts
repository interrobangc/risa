// The service record: the project's declared services (risa.json `services.*`) and
// the machine's opt-ins (~/.risa/services.json, never machine.json), made into one
// record per service this machine runs for a main checkout.
//
// - servicesPath(env): RISA_SERVICES_CONFIG (set empty: none), else ~/.risa/services.json.
// - loadServicesFile({ path, env }): { repos, problems }, never a throw on content. A
//   missing file is no services; unreadable JSON or a wrong shape is a problem.
// - servicesFor({ config, file, main }): { services, problems }. Each record holds
//   name, label, command, health (or null), needs, preflight (or null), port (0: none,
//   a worker that listens on no port; RISA-3421), serve,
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
// - landingConfig(main, env): the config path a main-checkout read takes: a pinned
//   RISA_CONFIG, else MAIN's own (a landing's restart, a worktree's release on rm).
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
import { CONFIG_NAME, configIn, configPath, sharedNames } from "../config/config.ts";

export const SERVICES_DIR = ".risa";
export const SERVICES_NAME = "services.json";

/**
 * The config a landing's restart reads: a pinned RISA_CONFIG (not its found mark,
 * RISA_CONFIG_FOUND), else MAIN's own. A found one is the checkout the landing ran
 * in, a hotfix or PRD worktree whose config may predate a service the trunk declares
 * (RISA-2019), so it gives way to MAIN's (configPath with MAIN as the directory).
 */
export function landingConfig(main: string, env: NodeJS.ProcessEnv) {
  if (env.RISA_CONFIG) return configPath(env, main);
  return configIn(main) || join(main, CONFIG_NAME);
}

/** The keys a machine's service entry may hold. */
const ENTRY_KEYS = ["port", "serve", "atLogin", "origins", "restartOnLand", "worktreePorts"];

/** Env names Risa sets itself, which a service's env lines may not. */
const RESERVED_ENV = ["PATH", "PORT", "RISA_SERVICE", "RISA_PREFLIGHT", "RISA_WORKTREE"];

/** The placeholders an env line's template may read. */
const PLACEHOLDERS = ["port", "origin", "main", "name"];

/** @param v */
const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** @param v a whole number from 1024 to 65535 */
const isPort = (v: unknown) => Number.isInteger(v) && Number(v) >= 1024 && Number(v) <= 65535;

/** @param v */
const oneLine = (v: unknown) => typeof v === "string" && /^\S(.*\S)?$/.test(v) && !/[\n\r\t]/.test(v);

/** @param v an http:// or https:// URL on one line */
const isOrigin = (v: unknown) => {
  if (!oneLine(v) || !/^https?:\/\//.test(v as string)) return false;
  try {
    return ["http:", "https:"].includes(new URL(v as string).protocol);
  } catch {
    // fallback: not a URL: no origin
    return false;
  }
};

/**
 * Where the machine's services file is, or null when RISA_SERVICES_CONFIG is set empty.
 * @param env
 */
export function servicesPath(env: Record<string, string | undefined> = process.env) {
  if (env.RISA_SERVICES_CONFIG !== undefined)
    return env.RISA_SERVICES_CONFIG ? resolve(env.RISA_SERVICES_CONFIG) : null;
  return join(env.HOME || homedir(), SERVICES_DIR, SERVICES_NAME);
}

export type ServicesRepo = { path: string; services: Record<string, Record<string, unknown>> };
export type ServicesFile = { repos: ServicesRepo[]; problems: string[] };
export type Service = {
  name: string;
  label: string;
  command: string;
  health: string | null;
  needs: string[];
  preflight: string | null;
  port: number;
  serve: string[];
  atLogin: boolean;
  origins: string[];
  restartOnLand: boolean;
  worktreePorts: [number, number] | null;
  env: Record<string, string>;
  envLines: string[];
  main: string;
  dir: string;
  base?: string;
};

/**
 * The machine's services file: its repos, and a line per problem. A repo of the wrong
 * shape is skipped; a missing file (or none named) is no repos and no problems.
 */
export function loadServicesFile({
  path,
  env = process.env,
}: { path?: string | null; env?: Record<string, string | undefined> } = {}): ServicesFile {
  const file = path === undefined ? servicesPath(env) : path;
  if (!file) return { repos: [], problems: [] };
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return { repos: [], problems: [] };
    return { repos: [], problems: [`${file}: can't read it (${message(e)})`] };
  }
  let raw: any;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    return { repos: [], problems: [`${file}: not JSON (${message(e)})`] };
  }
  if (!isObject(raw)) return { repos: [], problems: [`${file}: the file must hold one JSON object`] };
  const problems: string[] = [];
  for (const key of Object.keys(raw)) if (key !== "repos") problems.push(`${file}: ${key}: unknown key`);
  if (raw.repos === undefined) return { repos: [], problems };
  if (!Array.isArray(raw.repos))
    return { repos: [], problems: [...problems, `${file}: repos: must be a list`] };
  const repos: ServicesRepo[] = [];
  raw.repos.forEach((repo: any, i: number) => {
    const at = `${file}: repos.${i}`;
    if (!isObject(repo)) return problems.push(`${at}: must be an object`);
    const unknown = Object.keys(repo).filter((k) => k !== "path" && k !== "services");
    if (unknown.length) return problems.push(...unknown.map((k) => `${at}.${k}: unknown key`));
    if (typeof repo.path !== "string" || repo.path === "")
      return problems.push(`${at}.path: must be the main checkout's path`);
    const services = repo.services ?? {};
    if (!isObject(services)) return problems.push(`${at}.services: must be an object of services`);
    repos.push({ path: repo.path, services: services as ServicesRepo["services"] });
  });
  return { repos, problems };
}

/**
 * The problems with one machine entry, each naming its field.
 * @param entry @param at the entry's field (services.web)
 */
function entryProblems(entry: unknown, at: string) {
  if (!isObject(entry)) return [`${at}: must be an object`];
  const e = entry as Record<string, unknown>;
  const unknown = Object.keys(e).filter((k) => !ENTRY_KEYS.includes(k));
  if (unknown.length) return unknown.map((k) => `${at}.${k}: unknown key`);
  const problems: string[] = [];
  if (e.port !== undefined && !isPort(e.port))
    problems.push(`${at}.port: must be a whole number from 1024 to 65535`);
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

/** @param v [from, to], each a port, from <= to */
const isRange = (v: unknown) => Array.isArray(v) && v.length === 2 && v.every(isPort) && v[0] <= v[1];

/**
 * The range problems across the whole file, every repo: each entry whose worktreePorts
 * holds any entry's port (its own too) or overlaps another entry's range, keyed by
 * "<repo path>\0<name>", each problem naming both. Entries with their own problems
 * are left out: they never run.
 * @param file
 */
function rangeProblems(file: ServicesFile): Map<string, string[]> {
  const entries: { key: string; at: string; port: number; range: [number, number] | null }[] = [];
  for (const repo of file.repos) {
    const home = resolve(repo.path);
    for (const [name, entry] of Object.entries(repo.services)) {
      const at = `${home}: services.${name}`;
      if (entryProblems(entry, at).length) continue;
      const e = entry as Record<string, any>;
      entries.push({ key: `${home}\0${name}`, at, port: e.port ?? 0, range: e.worktreePorts ?? null });
    }
  }
  const found = new Map<string, string[]>();
  const add = (key: string, problem: string) => found.set(key, [...(found.get(key) ?? []), problem]);
  const show = (r: [number, number]) => `[${r[0]}, ${r[1]}]`;
  for (const a of entries) {
    if (!a.range) continue;
    const [from, to] = a.range;
    for (const b of entries) {
      if (b.port && b.port >= from && b.port <= to)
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
 * @param lines risa.json's services.<name>.env
 * @param svc
 */
function expandEnv(
  lines: unknown,
  { name, port, origins, main }: { name: string; port: number; origins: string[]; main: string },
): { env: Record<string, string>; problems: string[] } {
  const env: Record<string, string> = {};
  const problems: string[] = [];
  // A portless service (port 0) has no {port} and no {origin}: a line reading one is a problem.
  const values: Record<string, string | undefined> = port
    ? { port: String(port), origin: origins[0], main, name }
    : { main, name };
  for (const line of (lines ?? []) as string[]) {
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
    const bad: string[] = [];
    const value = line.slice(eq + 1).replace(/\{([A-Za-z_]\w*)\}/g, (whole: string, p: string) => {
      if (!PLACEHOLDERS.includes(p))
        bad.push(`{${p}} is not a placeholder (${PLACEHOLDERS.map((x) => `{${x}}`).join(", ")})`);
      else if (values[p] === undefined)
        bad.push(
          port
            ? `{${p}} needs origins in this machine's entry`
            : `{${p}} needs services.${name}.port in this machine's entry`,
        );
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
 * preflight, which must never bind the live port, nor for a portless service), RISA_SERVICE, RISA_PREFLIGHT=1 for
 * a preflight, then the service's expanded env lines. A copy (base set) gets its base
 * name as RISA_SERVICE and RISA_WORKTREE its worktree's name. Pure.
 * @param svc
 * @param opts
 */
export function serviceEnv(
  svc: Pick<Service, "name" | "port" | "env"> & Partial<Pick<Service, "base" | "dir">>,
  { preflight = false }: { preflight?: boolean } = {},
): Record<string, string> {
  return {
    ...(preflight || !svc.port ? {} : { PORT: String(svc.port) }),
    RISA_SERVICE: svc.base ?? svc.name,
    ...(svc.base && svc.dir ? { RISA_WORKTREE: worktreeName(svc.dir) } : {}),
    ...(preflight ? { RISA_PREFLIGHT: "1" } : {}),
    ...svc.env,
  };
}

/**
 * A worktree's name as a copy's name and label take it: its directory's name,
 * lowercased, each run of anything outside a-z0-9 made "-".
 * @param path
 */
export function worktreeName(path: string) {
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
 * @param svc a main service's record
 * @param at
 */
export function copyOf(svc: Service, { worktree, port }: { worktree: string; port: number }): Service {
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
 * @param opts
 */
export function servicesFor({
  config,
  file,
  main,
}: {
  config: Record<string, any>;
  file: ServicesFile;
  main: string;
}): { services: Service[]; problems: string[] } {
  const home = resolve(main);
  const declared = (config.services ?? {}) as Record<string, Record<string, any>>;
  const { serviceLabel } = sharedNames(config);
  const problems: string[] = [];
  const repos = file.repos.filter((r) => resolve(r.path) === home);
  if (!repos.length) return { services: [], problems };
  const ranges = rangeProblems(file);
  const wanted: Service[] = [];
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
      const e = entry as Record<string, any>;
      const origins = e.origins ?? [];
      const expanded = expandEnv(decl.env, { name, port: e.port ?? 0, origins, main: home });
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
        port: e.port ?? 0,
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
  const byPort = new Map<number, string[]>();
  for (const s of wanted) if (s.port) byPort.set(s.port, [...(byPort.get(s.port) ?? []), s.name]);
  const shared = new Set<string>();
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

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
