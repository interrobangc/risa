// The Postgres server's command-line tools (fleet-state-2-3): where they are, and a hub
// URL taken apart for a child's environment. Each tool is called by absolute path, the
// password in PGPASSWORD (pgEnv), never in the arguments or the output.
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

/** The tools a hub's machine needs: dump, restore, query, make and drop a database. */
export const PG_TOOLS = ["pg_dump", "pg_restore", "psql", "createdb", "dropdb"];

/** The folders a machine's Postgres tools are usually in, after PATH (test-db.mjs findPgBin's). */
export function installFolders() {
  const out: string[] = [];
  for (const base of ["/opt/homebrew/opt", "/usr/local/opt"]) {
    const names = existsSync(base)
      ? readdirSync(base).filter((n: string) => /^postgresql(@\d+)?$/.test(n))
      : [];
    for (const n of names.sort().reverse()) out.push(join(base, n, "bin"));
  }
  out.push("/Applications/Postgres.app/Contents/Versions/latest/bin");
  if (existsSync("/usr/lib/postgresql"))
    for (const v of readdirSync("/usr/lib/postgresql").sort((a: string, b: string) => Number(b) - Number(a)))
      out.push(join("/usr/lib/postgresql", v, "bin"));
  return out;
}

/**
 * The folder holding every one of PG_TOOLS: the first on ENV's PATH, else the first of
 * FOLDERS (default: the usual install folders); null when none has them all.
 */
export function findPgTools({
  env = process.env,
  folders,
}: { env?: Record<string, string | undefined>; folders?: string[] } = {}): string | null {
  const has = (d: string) => PG_TOOLS.every((t) => existsSync(join(d, t)));
  const path = (env.PATH ?? "").split(":").filter(Boolean);
  return [...path, ...(folders ?? installFolders())].find(has) ?? null;
}

/**
 * A postgres URL's parts, decoded: host, port, user, password, database ("" for one it
 * leaves out). Throws on a URL that doesn't parse.
 */
export function urlParts(url: string) {
  const u = new URL(url);
  const host = u.hostname.replace(/^\[(.*)\]$/, "$1");
  return {
    host: decodeURIComponent(host),
    port: u.port,
    user: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password),
    database: decodeURIComponent(u.pathname.replace(/^\//, "")),
  };
}

/**
 * The PG* variables a child tool reads for PARTS (urlParts'), the password among them;
 * a part left empty sets no variable.
 */
export function pgEnv(parts: ReturnType<typeof urlParts>): Record<string, string> {
  const out: Record<string, string> = {};
  const pairs = [
    ["PGHOST", parts.host],
    ["PGPORT", parts.port],
    ["PGUSER", parts.user],
    ["PGPASSWORD", parts.password],
    ["PGDATABASE", parts.database],
  ] as const;
  for (const [k, v] of pairs) if (v) out[k] = v;
  return out;
}

/**
 * ENV without its PG* variables: a child on the server's local socket, as this user, with
 * nothing pointing it elsewhere.
 */
export function socketEnv(env: Record<string, string | undefined>) {
  return Object.fromEntries(Object.entries(env).filter(([k]) => !k.startsWith("PG")));
}
