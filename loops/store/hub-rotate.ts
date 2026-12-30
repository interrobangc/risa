// The hub's staged URL (fleet-state-3-3): a new password for the hub's `fleet` role, staged
// on each machine before the role's password changes, and the switch to it.
//
// - NEXT_URL_FILE: `.risa/hub-url-next` under the home (mode 0600), JSON { url, base }: the
//   staged URL and the `hub.url` it was staged against.
// - fingerprintOf(password): the first 16 hex of its SHA-256, safe to publish (the password
//   is random).
// - withPassword(url, password): URL with its password swapped for PASSWORD, percent-encoded.
// - stagedUrl / stagedBase / stagedFingerprint({ env }): the file's URL, its base, the
//   fingerprint of its URL's password; null with no file or an unreadable one.
// - stage({ url, password, env }): writes the file (URL, default `hub.url`, with PASSWORD,
//   and URL as its base) through a temp file and a rename; nothing when machine.json has no
//   `hub.url`. Returns whether it wrote.
// - sameServer(a, b): whether two postgres URLs name the same host, port, database and user.
// - promote({ env, refused }): writes the staged URL into machine.json's `hub.url`, only
//   while `hub.url` equals the staged base and is sameServer as the staged URL (so once per
//   staging, and never over a `hub.url` changed by hand since), and with REFUSED only when it
//   equals `hub.url`. Every other key and the file's mode are kept; two-space JSON written
//   beside the file's real path and renamed onto it, so a symlinked config stays a symlink
//   and racing promotions leave a valid file. Returns whether it changed anything.
// - NEXT_KIND / NEXT_KEY: the hub's `records` row that carries a rotation (`hub-next`,
//   `fleet`): { password, fingerprint } while staging, { rotated: <fingerprint> } once the
//   role's password changed, {} after a rotation that didn't finish. TENDER_KIND: each
//   tender's lasting row, keyed by machine, { release }.
// - stageFromHub({ rows, url, env }): ROWS, records.list's result for NEXT_KIND. A `fleet` row
//   holding a string password whose fingerprint differs from the staged file's is staged
//   against URL (default `hub.url`; a URL that isn't postgres is never staged); then a
//   `rotated` equal to the staged fingerprint promotes. Returns { hubNext, hubNow }: the
//   fingerprints of the staged file's and of `hub.url`'s passwords, null where there is
//   none. A row of {}, no row or a malformed one changes nothing.
// Neither stage nor promote looks at RISA_HUB_URL: hub calls' children get it from `hub.url` (hubEnv), and
// connect (hub-db.ts) passes the URL it tried as REFUSED. Passwords are never printed.
import { createHash, randomBytes } from "node:crypto";
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { machineConfigPath } from "../config/machine.ts";
import { urlParts } from "./pg-tools.ts";

/** The staged file, under the home. */
export const NEXT_URL_FILE = join(".risa", "hub-url-next");

/** The hub's row carrying a rotation: its kind and key. */
export const NEXT_KIND = "hub-next";
export const NEXT_KEY = "fleet";
/** Each tender's lasting row's kind, keyed by machine. */
export const TENDER_KIND = "tender";

type Env = Record<string, string | undefined>;

const nextPath = (env: Env) => join(env.HOME || homedir(), NEXT_URL_FILE);

/** A short SHA-256 of PASSWORD: its first 16 hex. */
export const fingerprintOf = (password: string) =>
  createHash("sha256").update(String(password)).digest("hex").slice(0, 16);

/** URL with its password swapped for PASSWORD, percent-encoded. */
export function withPassword(url: string, password: string) {
  urlParts(url);
  const u = new URL(url);
  u.password = encodeURIComponent(password);
  return u.toString();
}

/** The files whose failed read was said: the tender reads them on every scan. */
const said = new Set<string>();

/** Says once that FILE didn't read, by the error's kind alone: its text can quote the password. */
function sayUnread(file: string, e: unknown) {
  const { code, name } = e as NodeJS.ErrnoException;
  if (code === "ENOENT" || code === "ENOTDIR" || said.has(file)) return;
  said.add(file);
  console.error(`hub-rotate: reading ${file} failed (${code ?? name})`);
}

/** The staged file's { url, base }, or null. */
function readStaged(env: Env) {
  let raw;
  try {
    raw = JSON.parse(readFileSync(nextPath(env), "utf8"));
  } catch (e) {
    sayUnread(nextPath(env), e);
    return null;
  }
  if (!raw || typeof raw.url !== "string" || !raw.url) return null;
  return { url: raw.url, base: typeof raw.base === "string" ? raw.base : null };
}

/** The staged URL, or null. */
export const stagedUrl = ({ env = process.env }: { env?: Env } = {}) => readStaged(env)?.url ?? null;

/** The `hub.url` the staged URL was staged against, or null. */
export const stagedBase = ({ env = process.env }: { env?: Env } = {}) => readStaged(env)?.base ?? null;

/** The fingerprint of the staged URL's password, or null. */
export function stagedFingerprint({ env = process.env }: { env?: Env } = {}) {
  const url = stagedUrl({ env });
  if (!url) return null;
  try {
    const { password } = urlParts(url);
    return password ? fingerprintOf(password) : null;
  } catch {
    // fallback: not a URL: it has no password to print
    return null;
  }
}

/** Whether A and B name the same host, port, database and user. */
export function sameServer(a: string, b: string) {
  try {
    const x = urlParts(a);
    const y = urlParts(b);
    const port = (p: string) => p || "5432";
    return (
      x.host === y.host && port(x.port) === port(y.port) && x.database === y.database && x.user === y.user
    );
  } catch {
    // fallback: not a URL: no server to match
    return false;
  }
}

/** The machine config's path and raw JSON, or null (none, unreadable, not an object). */
function readMachine(env: Env) {
  const path = machineConfigPath(env);
  if (!path) return null;
  try {
    const raw = JSON.parse(readFileSync(path, "utf8"));
    return raw && typeof raw === "object" && !Array.isArray(raw) ? { path, raw } : null;
  } catch (e) {
    sayUnread(path, e);
    return null;
  }
}

const hubUrlIn = (raw: any): string | null =>
  typeof raw?.hub?.url === "string" && raw.hub.url ? raw.hub.url : null;

/** Write TEXT to PATH through a temp file beside it and a rename, with MODE. */
function writeAtomic(path: string, text: string, mode: number) {
  const tmp = join(dirname(path), `.${basename(path)}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`);
  try {
    writeFileSync(tmp, text, { mode });
    chmodSync(tmp, mode);
    renameSync(tmp, path);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

/**
 * Stage PASSWORD: URL (default machine.json's `hub.url`) with it, written to the staged file
 * with URL as its base. Nothing when machine.json has no `hub.url`. Returns whether it wrote.
 */
export function stage({ url, password, env = process.env }: { url?: string; password: string; env?: Env }) {
  const current = hubUrlIn(readMachine(env)?.raw);
  if (!current) return false;
  const base = url ?? current;
  const file = nextPath(env);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeAtomic(file, `${JSON.stringify({ url: withPassword(base, password), base })}\n`, 0o600);
  return true;
}

/**
 * Write the staged URL into machine.json's `hub.url` (the module's rule above). Returns
 * whether it changed anything.
 */
export function promote({ env = process.env, refused }: { env?: Env; refused?: string } = {}) {
  const staged = readStaged(env);
  if (!staged) return false;
  const m = readMachine(env);
  const current = hubUrlIn(m?.raw);
  if (!m || !current) return false;
  if (refused !== undefined && refused !== current) return false;
  if (current !== staged.base || current === staged.url || !sameServer(current, staged.url)) return false;
  const real = realpathSync(m.path);
  const mode = statSync(real).mode & 0o777;
  const next = { ...m.raw, hub: { ...m.raw.hub, url: staged.url } };
  writeAtomic(real, `${JSON.stringify(next, null, 2)}\n`, mode);
  return true;
}

/** The fingerprint of URL's password, or null (none, not a URL). */
function passwordFingerprint(url: string | null) {
  if (!url) return null;
  try {
    const { password } = urlParts(url);
    return password ? fingerprintOf(password) : null;
  } catch {
    // fallback: not a URL: it has no password to print
    return null;
  }
}

const isPostgres = (url: unknown): url is string =>
  typeof url === "string" && /^postgres(ql)?:\/\//i.test(url);

/**
 * Stage and promote from the hub's NEXT_KIND rows (the module's rule above).
 */
export function stageFromHub({
  rows,
  url,
  env = process.env,
}: {
  rows?: { key: string; record: any }[] | null;
  url?: string | null;
  env?: Env;
}): { hubNext: string | null; hubNow: string | null } {
  const row = (Array.isArray(rows) ? rows : []).find((r) => r?.key === NEXT_KEY)?.record;
  if (row && typeof row === "object" && !Array.isArray(row)) {
    const { password, rotated } = row;
    const base = url ?? hubUrlIn(readMachine(env)?.raw);
    if (
      typeof password === "string" &&
      password &&
      isPostgres(base) &&
      fingerprintOf(password) !== stagedFingerprint({ env })
    )
      stage({ url: base, password, env });
    if (typeof rotated === "string" && rotated && rotated === stagedFingerprint({ env })) promote({ env });
  }
  return {
    hubNext: stagedFingerprint({ env }),
    hubNow: passwordFingerprint(hubUrlIn(readMachine(env)?.raw)),
  };
}
