// `risa db setup [--dry-run]` (fleet-state-2-3): Homebrew's Postgres on macOS made ready
// to be the fleet's hub, changing nothing already right.
//
// The facts are read first (readFacts), over the server's local socket as its owner: a
// socket that refuses this user, or a user that isn't a superuser there, refuses setup
// with nothing changed. setupSteps turns the facts into the ordered steps, each `ok`
// (already so) or `do`; setup prints `ok:` or `did:` for each (`would:` on a dry run,
// which runs only reading commands). The steps: start at login (`brew services start`);
// listen_addresses to the tailnet address (`alter system`); the fleet line appended to
// pg_hba.conf; the role `fleet` with a generated password, its URL written to
// ~/.risa/hub-url (0600) and never printed; the database `fleet` owned by it; a restart
// only when one of the two settings changed. An existing role, database or pg_hba.conf
// line is never changed; nothing runs sudo; nothing installs Postgres. It ends with the
// `hub` line for each machine's config (the password left out) and `risa db migrate`.
//
// Every command goes through RUN, so the tests run none.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { findPgTools, socketEnv } from "./pg-tools.mjs";

/** The pg_hba.conf line setup appends: the fleet role, its database, the tailnet, a password. */
export const HBA_LINE = "host fleet fleet 100.64.0.0/10 scram-sha-256";
/**
 * The reader's line (hub-readonly, db-reader.ts): the role `fleet_read` on DATABASE (the hub
 * URL's, which the reader's URL names), the tailnet, a password. `host` admits ssl and not.
 */
export const readerHbaLine = (database: string) => `host ${database} fleet_read 100.64.0.0/10 scram-sha-256`;
/** Where the doc's manual steps are, for a machine setup doesn't serve. */
export const DOC = "loops/docs/hub.md (Standing it up)";
/** The URL file, under HOME: the hand-off to each machine's config, read by nothing. */
export const URL_FILE = join(".risa", "hub-url");

const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;

export type RunResult = { status: number; out: string; err: string };
export type Run = (
  cmd: string,
  args: string[],
  opts?: { env?: Record<string, string | undefined>; input?: string },
) => RunResult;
export type Facts = {
  tools: string;
  ip: string;
  formula: string;
  port: string;
  atLogin: boolean;
  listen: string;
  hbaFile: string;
  hba: boolean;
  role: boolean;
  database: boolean;
  sleeps: boolean;
};
export type Step = {
  id: "login" | "listen" | "hba" | "role" | "database" | "restart";
  state: "ok" | "do";
  say: string;
};

/** A command in a child: its status, stdout and stderr. */
export const realRun: Run = (cmd, args, { env = process.env, input } = {}) => {
  const r = spawnSync(cmd, args, { encoding: "utf8", env, input, timeout: 60_000 });
  return { status: r.status ?? 1, out: r.stdout ?? "", err: `${r.stderr ?? ""}${r.error?.message ?? ""}` };
};

/**
 * pg_hba.conf's TEXT as lines, comments and spacing aside: the one reading of a line that the
 * presence check (hbaHas) and the stale-line check (staleReaderLines) share. Pure.
 */
export function hbaLines(text: string) {
  return text.split("\n").map((l) => l.replace(/#.*/, "").trim().split(/\s+/).join(" "));
}

/**
 * Whether pg_hba.conf at FILE has LINE (comments and spacing aside): { has }, or { unread:
 * <why> } for a file there that can't be read. A missing file counts as without the line, and
 * appending says why.
 */
export function hbaHas(
  file: string,
  line: string,
): { has: boolean; unread?: undefined } | { has?: undefined; unread: string } {
  try {
    return { has: hbaLines(readFileSync(file, "utf8")).includes(line) };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return { has: false };
    return { unread: `can't read ${file || "pg_hba.conf"}: ${e instanceof Error ? e.message : e}` };
  }
}

/**
 * The `fleet_read` lines in pg_hba.conf's TEXT that name another database than DATABASE (an
 * older `risa db reader` wrote the role's line for `fleet`): each as written, comments and
 * spacing aside. A line whose database list holds DATABASE or `all` admits the right one and
 * isn't listed. Pure; nothing here edits or removes a line.
 */
export function staleReaderLines(text: string, database: string) {
  return hbaLines(text).filter((l) => {
    const [, dbs = "", users = ""] = l.split(" ");
    if (!users.split(",").includes("fleet_read")) return false;
    const names = dbs.split(",");
    return !names.includes(database) && !names.includes("all");
  });
}

/**
 * LINE appended to pg_hba.conf at FILE: an ok result, or the line saying why it couldn't be.
 */
export function appendHba(file: string, line: string): RunResult | string {
  try {
    const text = readFileSync(file, "utf8");
    appendFileSync(file, `${text.endsWith("\n") || !text ? "" : "\n"}${line}\n`);
    return { status: 0, out: "", err: "" };
  } catch (e) {
    return `can't append to ${file}: ${e instanceof Error ? e.message : e}`;
  }
}

/** The Homebrew formula a tools folder belongs to (postgresql@17), or null. */
export function formulaOf(dir: string) {
  let real = dir;
  try {
    real = realpathSync(join(dir, "psql"));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(`db-setup: ${dir}/psql not resolved: ${e instanceof Error ? e.message : e}`);
    // fallback: the folder's own path is matched instead.
  }
  return real.match(/\/(postgresql(?:@\d+)?)\//)?.[1] ?? dir.match(/\/(postgresql(?:@\d+)?)\//)?.[1] ?? null;
}

/**
 * The machine's facts, read only: { facts } or { refused: <line> }. The first fact is the
 * local socket answering as a superuser; then the tools, the tailnet address ($RISA_TAILSCALE,
 * else `tailscale ip -4`), whether Postgres starts at login (its LaunchAgent under HOME),
 * listen_addresses, port, the pg_hba.conf line (an unreadable file refuses), the role, the database and the sleep setting.
 * TOOLS: the tools' folder (default findPgTools'); null for none.
 */
export function readFacts({
  run = realRun,
  env = process.env,
  home = homedir(),
  tools,
}: {
  run?: Run;
  env?: Record<string, string | undefined>;
  home?: string;
  tools?: string | null;
} = {}): { facts: Facts; refused?: undefined } | { refused: string; facts?: undefined } {
  const dir = tools === undefined ? findPgTools({ env }) : tools;
  if (!dir)
    return {
      refused:
        "no Postgres tools found (pg_dump, pg_restore, psql, createdb, dropdb) on PATH or in Homebrew's folders: install Postgres (`brew install postgresql@17`), then run setup again",
    };
  const local = socketEnv(env);
  /** One query on the local socket: its trimmed answer, or null. */
  const q = (sql: string) => {
    const r = run(join(dir, "psql"), ["-X", "-A", "-t", "-q", "-d", "postgres", "-c", sql], { env: local });
    return r.status === 0 ? r.out.trim() : null;
  };
  const superuser = q("select rolsuper from pg_roles where rolname = current_user");
  if (superuser !== "t")
    return {
      refused: `the server's local socket doesn't admit this user as its owner (${superuser === null ? "psql refused" : "not a superuser"}): run setup as the user Postgres runs as, with Postgres running; nothing changed`,
    };
  let ip = (env.RISA_TAILSCALE ?? "").trim();
  if (!ip) {
    const r = run("tailscale", ["ip", "-4"], { env: local });
    ip = r.status === 0 ? (r.out.trim().split("\n")[0] ?? "").trim() : "";
  }
  if (!IPV4.test(ip))
    return {
      refused:
        "no tailnet address (RISA_TAILSCALE unset and `tailscale ip -4` gave none): install Tailscale (`brew install --cask tailscale`) and log in, then run setup again",
    };
  const formula = formulaOf(dir);
  if (!formula)
    return { refused: `the Postgres at ${dir} isn't Homebrew's: set it up by hand, as ${DOC} says` };
  const hbaFile = q("show hba_file") ?? "";
  const hba = hbaHas(hbaFile, HBA_LINE);
  if (hba.unread !== undefined) return { refused: `${hba.unread}; nothing changed` };
  const sleep = run("pmset", ["-g"], { env: local });
  const sleepMin = sleep.status === 0 ? sleep.out.match(/^\s*sleep\s+(\d+)/m)?.[1] : undefined;
  return {
    facts: {
      tools: dir,
      ip,
      formula,
      port: q("show port") || "5432",
      atLogin: existsSync(join(home, "Library", "LaunchAgents", `homebrew.mxcl.${formula}.plist`)),
      listen: q("show listen_addresses") ?? "",
      hbaFile,
      hba: hba.has,
      role: q("select 1 from pg_roles where rolname = 'fleet'") === "1",
      database: q("select 1 from pg_database where datname = 'fleet'") === "1",
      sleeps: sleepMin !== undefined && sleepMin !== "0",
    },
  };
}

/**
 * The ordered steps for FACTS, each ok (already so) or do; the restart only when a setting
 * (listen_addresses, pg_hba.conf) is to change. Pure.
 */
export function setupSteps(facts: Facts): Step[] {
  const step = (id: Step["id"], ok: boolean, okSay: string, doSay: string) =>
    ({ id, state: ok ? "ok" : "do", say: ok ? okSay : doSay }) as Step;
  const steps = [
    step(
      "login",
      facts.atLogin,
      `Postgres starts at login (brew services, ${facts.formula})`,
      `start Postgres at login: brew services start ${facts.formula}`,
    ),
    step(
      "listen",
      facts.listen === facts.ip,
      `listen_addresses = '${facts.ip}'`,
      `listen_addresses '${facts.listen}' to '${facts.ip}' (alter system)`,
    ),
    step(
      "hba",
      facts.hba,
      `pg_hba.conf has \`${HBA_LINE}\``,
      `append \`${HBA_LINE}\` to ${facts.hbaFile || "pg_hba.conf"}`,
    ),
    step(
      "role",
      facts.role,
      "the role fleet exists (left as it is)",
      `create the role fleet with a generated password, its URL in ~/${URL_FILE}`,
    ),
    step(
      "database",
      facts.database,
      "the database fleet exists (left as it is)",
      "create the database fleet owned by fleet",
    ),
  ];
  if (steps.some((s) => (s.id === "listen" || s.id === "hba") && s.state === "do"))
    steps.push({
      id: "restart",
      state: "do",
      say: `restart Postgres for the settings: brew services restart ${facts.formula}`,
    });
  return steps;
}

/**
 * Runs setup; returns the exit code. OUT takes each line, ERR a refusal or failure.
 * PLATFORM: process.platform's; anything but darwin points at the doc.
 */
export function setup({
  dryRun = false,
  run = realRun,
  env = process.env,
  out = console.log,
  err = out,
  home = homedir(),
  platform = process.platform,
  tools,
}: {
  dryRun?: boolean;
  run?: Run;
  env?: Record<string, string | undefined>;
  out?: (l: string) => void;
  err?: (l: string) => void;
  home?: string;
  platform?: string;
  tools?: string | null;
} = {}) {
  if (platform !== "darwin") {
    err(`db setup: for macOS with Homebrew's Postgres only; on this machine follow ${DOC}`);
    return 1;
  }
  const got = readFacts({ run, env, home, tools });
  if (got.refused !== undefined) {
    err(`db setup: ${got.refused}`);
    return 1;
  }
  const f = got.facts;
  const local = socketEnv(env);
  const psql = join(f.tools, "psql");
  const urlFile = join(home, URL_FILE);
  let madeRole = false;
  const doers: Record<Step["id"], () => RunResult | string> = {
    login: () => run("brew", ["services", "start", f.formula], { env: local }),
    listen: () =>
      run(
        psql,
        [
          "-X",
          "-q",
          "-v",
          "ON_ERROR_STOP=1",
          "-d",
          "postgres",
          "-c",
          `alter system set listen_addresses = '${f.ip}'`,
        ],
        {
          env: local,
        },
      ),
    hba: () => appendHba(f.hbaFile, HBA_LINE),
    role: () => {
      const secret = randomBytes(24).toString("base64url");
      // The password on stdin, never in the arguments.
      const r = run(psql, ["-X", "-q", "-v", "ON_ERROR_STOP=1", "-d", "postgres"], {
        env: local,
        input: `create role fleet login password '${secret}';\n`,
      });
      if (r.status !== 0)
        return { ...r, err: r.err.replaceAll(secret, "***"), out: r.out.replaceAll(secret, "***") };
      mkdirSync(join(home, ".risa"), { recursive: true });
      writeFileSync(urlFile, `postgres://fleet:${encodeURIComponent(secret)}@${f.ip}:${f.port}/fleet\n`, {
        mode: 0o600,
      });
      chmodSync(urlFile, 0o600);
      madeRole = true;
      return r;
    },
    database: () => run(join(f.tools, "createdb"), ["--owner", "fleet", "fleet"], { env: local }),
    restart: () => run("brew", ["services", "restart", f.formula], { env: local }),
  };
  for (const s of setupSteps(f)) {
    if (s.state === "ok") out(`ok: ${s.say}`);
    else if (dryRun) out(`would: ${s.say}`);
    else {
      const r = doers[s.id]();
      if (typeof r === "string" || r.status !== 0) {
        const why =
          typeof r === "string" ? r : (r.err.trim() || r.out.trim()).split("\n")[0] || `exit ${r.status}`;
        err(`db setup: failed to ${s.say}: ${why}`);
        return 1;
      }
      out(`did: ${s.say}`);
    }
  }
  if (f.sleeps)
    out(
      "warning: this machine may sleep, and the hub with it: `sudo pmset -c sleep 0` keeps it awake on power",
    );
  out(
    `each machine's config: "hub": { "url": "postgres://fleet:<password>@${f.ip}:${f.port}/fleet" } (the password ${madeRole || existsSync(urlFile) ? `in ~/${URL_FILE}` : "the fleet role's"})`,
  );
  out("then: risa db migrate");
  if (madeRole) out(`delete ~/${URL_FILE} once every machine's config has the URL`);
  return 0;
}
