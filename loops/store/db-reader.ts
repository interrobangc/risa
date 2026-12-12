// `risa db reader [--dry-run] [--rotate]` (hub-readonly): the hub's read-only role
// `fleet_read` (store/hub-reader.ts) made on the hub's machine, and its URL handed over.
//
// Built as `risa db setup` is (store/db-setup.ts): the facts are read first (readFacts), through
// psql on the server's local socket as its owner, in the hub URL's database; readerSteps
// turns them into the ordered steps, each `ok` (already so) or `do`; reader prints `ok:` or
// `did:` for each (`would:` on a dry run, which runs only reading commands). Refused with
// nothing changed: no hub URL, a hub URL that isn't this machine (store/db-dump.ts isHubHost), no
// Postgres tools, a local socket that doesn't admit this user as a superuser, no schema
// `fleet_read` (`risa db migrate` first).
//
// The steps: the role (created with a generated password; an existing one keeps its
// password unless --rotate); its settings and grants (readerStatements, rerun safely); the
// pg_hba.conf line readerHbaLine, naming the hub URL's database (a `fleet_read` line naming
// another database, an older reader's, is named in that step and never edited or removed);
// a reload when that line was added (never a restart); the URL (the hub URL with the reader's name and password) written to ~/.risa/hub-read-url,
// mode 0600. The password goes to psql on standard input, never in an argument or a line.
// With the role there and the file gone, a line says so and names --rotate.
//
// Every command goes through RUN, so the tests run none.
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { isHubHost } from "./db-dump.ts";
import { appendHba, hbaLines, readerHbaLine, realRun, staleReaderLines } from "./db-setup.ts";
import { READER, readerStatements } from "./hub-reader.ts";
import {
  HUB_VAR,
  MachineConfigError,
  hubUrlOf,
  loadMachineConfig,
  machineConfigPath,
} from "../config/machine.mjs";
import { findPgTools, socketEnv, urlParts } from "./pg-tools.mjs";
import type { Run, RunResult } from "./db-setup.ts";

/** The reader's URL file, under HOME: read by risa-console on this machine. */
export const READ_URL_FILE = join(".risa", "hub-read-url");

export type Facts = {
  tools: string;
  database: string;
  port: string;
  owner: string | null;
  role: boolean;
  grants: boolean;
  hbaFile: string;
  hba: boolean;
  /** pg_hba.conf's fleet_read lines naming another database (staleReaderLines). */
  staleHba: string[];
  /** Why pg_hba.conf couldn't be read (its path and the error); absent when it was. */
  hbaUnread?: string;
  urlFile: boolean;
};
/** STALE: the hba step's stale fleet_read lines, named and left in place. */
export type Step = {
  id: "role" | "grants" | "hba" | "reload" | "url";
  state: "ok" | "do";
  say: string;
  stale?: string[];
};

/** A name as an SQL string literal (READER is a constant; a name never holds a quote). */
const lit = (s: string) => `'${s.replace(/'/g, "''")}'`;

/** Whether the role's settings and grants are all in place; asked only once it exists. */
const GRANTS_SQL = `select
  (select rolcanlogin and rolconnlimit = 8
          and coalesce(rolconfig, '{}') @> array['default_transaction_read_only=on', 'statement_timeout=5s']::text[]
     from pg_roles where rolname = ${lit(READER)})
  and has_schema_privilege(${lit(READER)}, ${lit(READER)}, 'USAGE')
  and not exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
                   where n.nspname = ${lit(READER)} and c.relkind in ('r', 'v', 'm')
                     and not has_table_privilege(${lit(READER)}, c.oid, 'SELECT'))
  and exists (select 1 from pg_default_acl d
                join pg_namespace n on n.oid = d.defaclnamespace
                cross join aclexplode(d.defaclacl) a
               where n.nspname = ${lit(READER)} and d.defaclobjtype = 'r'
                 and d.defaclrole = n.nspowner and a.privilege_type = 'SELECT'
                 and a.grantee = (select oid from pg_roles where rolname = ${lit(READER)}))`;

/**
 * The hub's facts for the reader, read only: { facts } or { refused: <line> }. Through psql on
 * the local socket (the hub URL's port and database) as the server's owner: a superuser, the
 * schema's owner (null with no schema), the role, its grants, and pg_hba.conf's reader line.
 * TOOLS: the tools' folder (default findPgTools'); null for none. URL: the hub's.
 */
export function readFacts({
  run = realRun,
  env = process.env,
  home = homedir(),
  tools,
  url,
}: {
  run?: Run;
  env?: Record<string, string | undefined>;
  home?: string;
  tools?: string | null;
  url: string;
}): { facts: Facts; refused?: undefined } | { refused: string; facts?: undefined } {
  const dir = tools === undefined ? findPgTools({ env }) : tools;
  if (!dir)
    return {
      refused:
        "no Postgres tools found (pg_dump, pg_restore, psql, createdb, dropdb) on PATH or in Homebrew's folders",
    };
  const { port, database } = urlParts(url);
  const db = database || "fleet";
  const local = socketEnv(env);
  /** One query on the local socket: its trimmed answer, or null. */
  const q = (sql: string) => {
    const args = ["-X", "-A", "-t", "-q", ...(port ? ["-p", port] : []), "-d", db, "-c", sql];
    const r = run(join(dir, "psql"), args, { env: local });
    return r.status === 0 ? r.out.trim() : null;
  };
  const superuser = q("select rolsuper from pg_roles where rolname = current_user");
  if (superuser !== "t")
    return {
      refused: `the server's local socket doesn't admit this user as its owner (${superuser === null ? "psql refused" : "not a superuser"}): run it as the user Postgres runs as, with Postgres running; nothing changed`,
    };
  const owner =
    q(`select pg_get_userbyid(nspowner) from pg_namespace where nspname = ${lit(READER)}`) || null;
  const role = q(`select 1 from pg_roles where rolname = ${lit(READER)}`) === "1";
  const hbaFile = q("show hba_file") ?? "";
  // Read once: the presence check and the stale lines both come from this text. Unreadable:
  // without the line and no stale lines to name, and the reason carried for reader to say.
  let hbaText = "";
  let hbaUnread: string | undefined;
  try {
    hbaText = hbaFile ? readFileSync(hbaFile, "utf8") : "";
  } catch (e) {
    hbaUnread = `can't read ${hbaFile}: ${e instanceof Error ? e.message : e}`;
  }
  return {
    facts: {
      tools: dir,
      database: db,
      port,
      owner,
      role,
      grants: role && owner !== null && q(GRANTS_SQL) === "t",
      hbaFile,
      hba: hbaLines(hbaText).includes(readerHbaLine(db)),
      staleHba: staleReaderLines(hbaText, db),
      ...(hbaUnread ? { hbaUnread } : {}),
      urlFile: existsSync(join(home, READ_URL_FILE)),
    },
  };
}

/**
 * The ordered steps for FACTS (the schema there), each ok or do; the reload only when the
 * pg_hba.conf line is to be added, the URL file only with a new password. Pure.
 */
export function readerSteps(facts: Facts, { rotate = false }: { rotate?: boolean } = {}): Step[] {
  const step = (id: Step["id"], ok: boolean, okSay: string, doSay: string) =>
    ({ id, state: ok ? "ok" : "do", say: ok ? okSay : doSay }) as Step;
  const fresh = !facts.role || rotate;
  const steps = [
    step(
      "role",
      !fresh,
      `the role ${READER} exists (its password left as it is)`,
      facts.role
        ? `set a new password for the role ${READER}`
        : `create the role ${READER} with a generated password`,
    ),
    step(
      "grants",
      facts.grants,
      `${READER}'s settings and grants (read-only, 5 s, 8 connections, select on the schema ${READER})`,
      `set ${READER}'s settings and grants (read-only, 5 s, 8 connections, select on the schema ${READER})`,
    ),
    {
      ...step(
        "hba",
        facts.hba,
        `pg_hba.conf has \`${readerHbaLine(facts.database)}\``,
        `append \`${readerHbaLine(facts.database)}\` to ${facts.hbaFile || "pg_hba.conf"}`,
      ),
      ...(facts.staleHba.length ? { stale: facts.staleHba } : {}),
    },
  ];
  if (!facts.hba)
    steps.push({ id: "reload", state: "do", say: "reload Postgres's settings (pg_reload_conf)" });
  if (fresh || facts.urlFile)
    steps.push(
      step(
        "url",
        !fresh,
        `the URL is in ~/${READ_URL_FILE} (left as it is)`,
        `write the URL to ~/${READ_URL_FILE} (0600)`,
      ),
    );
  return steps;
}

/** The hub's URL, or a line saying why there is none. */
function hubUrl(env: Record<string, string | undefined>) {
  try {
    const url = hubUrlOf(env[HUB_VAR] === undefined ? loadMachineConfig({ env }) : null, env);
    if (url) return { url };
    const where = machineConfigPath(env) ?? "the machine config";
    return { none: `no hub configured: set "hub": { "url": "postgres://…" } in ${where}, or ${HUB_VAR}` };
  } catch (e) {
    if (!(e instanceof MachineConfigError)) throw e;
    return { none: `the machine config doesn't load: ${e.problems.join("; ")}` };
  }
}

/**
 * Runs `risa db reader`; resolves to the exit code. OUT takes each line, ERR a refusal or
 * failure. HUBHOST, TOOLS: for tests.
 */
export async function reader({
  dryRun = false,
  rotate = false,
  run = realRun,
  env = process.env,
  out = console.log,
  err = out,
  home = env.HOME || homedir(),
  tools,
  hubHost = isHubHost,
}: {
  dryRun?: boolean;
  rotate?: boolean;
  run?: Run;
  env?: Record<string, string | undefined>;
  out?: (l: string) => void;
  err?: (l: string) => void;
  home?: string;
  tools?: string | null;
  hubHost?: (url: string) => Promise<boolean>;
} = {}) {
  const hub = hubUrl(env);
  if (!hub.url) {
    err(`db reader: ${hub.none}`);
    return 1;
  }
  if (!(await hubHost(hub.url))) {
    err("db reader: the hub isn't this machine: run it on the hub's machine; nothing changed");
    return 1;
  }
  const got = readFacts({ run, env, home, tools, url: hub.url });
  if (got.refused !== undefined) {
    err(`db reader: ${got.refused}`);
    return 1;
  }
  const f = got.facts;
  if (!f.owner) {
    err(`db reader: the hub has no schema ${READER} yet: run \`risa db migrate\` first; nothing changed`);
    return 1;
  }
  const owner = f.owner;
  const local = socketEnv(env);
  const psql = join(f.tools, "psql");
  const psqlArgs = ["-X", "-q", "-v", "ON_ERROR_STOP=1", ...(f.port ? ["-p", f.port] : []), "-d", f.database];
  /** STATEMENTS on psql's standard input. */
  const runSql = (statements: string[]) =>
    run(psql, psqlArgs, { env: local, input: `${statements.join(";\n")};\n` });
  const secret = randomBytes(24).toString("base64url");
  const hide = (s: string) => s.replaceAll(secret, "***");
  const urlFile = join(home, READ_URL_FILE);
  const doers: Record<Step["id"], () => RunResult | string> = {
    role: () =>
      runSql(
        readerStatements({ owner, password: secret, exists: f.role }).filter(
          (s) => s.startsWith("create role") || / password /.test(s),
        ),
      ),
    grants: () => runSql(readerStatements({ owner, exists: true })),
    hba: () => appendHba(f.hbaFile, readerHbaLine(f.database)),
    reload: () => runSql(["select pg_reload_conf()"]),
    url: () => {
      try {
        const u = new URL(hub.url);
        u.username = READER;
        u.password = secret; // base64url: nothing to encode
        mkdirSync(join(home, ".risa"), { recursive: true });
        writeFileSync(urlFile, `${u.href}\n`, { mode: 0o600 });
        chmodSync(urlFile, 0o600);
        return { status: 0, out: "", err: "" };
      } catch (e) {
        return `can't write ~/${READ_URL_FILE}: ${e instanceof Error ? e.message : e}`;
      }
    },
  };
  if (f.hbaUnread) out(`note: ${f.hbaUnread}`);
  for (const s of readerSteps(f, { rotate })) {
    for (const l of s.stale ?? [])
      out(
        `note: pg_hba.conf's \`${l}\` admits ${READER} to another database than ${f.database}; left as it is: remove it by hand once the new line works`,
      );
    if (s.state === "ok") out(`ok: ${s.say}`);
    else if (dryRun) out(`would: ${s.say}`);
    else {
      const r = doers[s.id]();
      if (typeof r === "string" || r.status !== 0) {
        const why =
          typeof r === "string" ? r : (r.err.trim() || r.out.trim()).split("\n")[0] || `exit ${r.status}`;
        err(`db reader: failed to ${s.say}: ${hide(why)}`);
        return 1;
      }
      out(`did: ${s.say}`);
    }
  }
  if (f.role && !rotate && !f.urlFile)
    out(
      `no ~/${READ_URL_FILE}, and the password can't be read back: \`risa db reader --rotate\` sets a new one and writes the file`,
    );
  return 0;
}
