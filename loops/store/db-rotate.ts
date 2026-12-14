// `risa db rotate [--wait <seconds>] [--without <machine>]…` (fleet-state-3-3): a new
// password for the hub's own role, handed to every machine through the hub before the
// role's password changes, so no machine is locked out.
//
// rotate({ env, out, err, run, connect, hubHost, now, sleep, wait, without, tools,
// checkouts, release }) resolves to the exit code. On the hub's machine only (db-dump.ts
// isHubHost), with `hub.url` in machine.json (a RISA_HUB_URL naming another URL refuses).
// Before anything is put or staged, each configured store on this machine (db-drill.ts
// checkoutsOf) must list `machines` in its marker (markerKinds), else `not rotated: machine
// records aren't on the hub yet (risa db cutover machines)`, exit 1. Then:
//
// 1. The password. A staged file (hub-rotate.mjs) that isn't sameServer as `hub.url`
//    counts as none. With one, its URL is probed: accepted while `hub.url` differs (an
//    earlier run stopped just after the change), straight to step 4's row, promote and
//    proof; refused for its password (28P01), its password is taken (a rerun); any other
//    failure, exit 1 with the hub's line, nothing put. Accepted and equal to `hub.url` (a
//    finished rotation), or no staged file: a new random password, staged.
// 2. records.put of { password, fingerprint } under NEXT_KIND/NEXT_KEY; then a poll every
//    POLL_MS until every machine's tender fact carries the fingerprint as `hubNext`, or the
//    wait is over. The machines: the keys of the `tender` records (less those marked
//    { retired: true }) and of the `machine` records (less the retired), joined with the
//    machines of the live tender facts, less WITHOUT; every machine seen during the wait
//    stays one to wait on, with its last-known release. `staged: <machine>` as each stages;
//    at the end of the wait `waiting: <machine> (tender on <release>)` (`no tender`
//    without a fact; a release below RELEASE adds the `risa autostart install` hint), then
//    `not rotated: waiting on …`, exit 1.
// 3. The password leaves the row ({}) before the role changes, and in a finally and on
//    SIGINT, SIGHUP and SIGTERM (exit 128 + the signal's number) when it doesn't.
// 4. `alter role <user> password '<literal>'` through psql on the local socket, on standard
//    input (RUN); then at once { rotated: <fingerprint> } on the connection already open;
//    promote (hub-rotate.mjs); a connect with the new URL, the proof. `rotated: <user> on
//    <n> machines`. Each WITHOUT machine's `tender` record becomes { retired: true }.
// 5. For the rest of the wait, `switched: <machine>` as each tender fact's `hubNow` carries
//    the fingerprint; `not switched yet: …` for the rest; exit 0. Closing lines: the
//    machines left out, and ~/.risa/hub-url (db-setup.ts URL_FILE) while it is there.
// Steps 1-5 run holding the rotation lock (rotate-lock.ts), taken after the refusals above and
// released on every way out, a signal's too; a live run holding it: `db rotate: another
// rotation is running on this machine; nothing changed`, exit 1.
//
// The password is never in an argument, an output line or an error: every URL shown is
// redacted, and every line has the password masked.
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { checkoutsOf, markerKinds } from "./db-drill.ts";
import { isHubHost } from "./db-dump.ts";
import { URL_FILE, realRun } from "./db-setup.ts";
import { connect as connectHub, redact, versionBelow } from "./hub-db.mjs";
import { OPS } from "./hub-ops.mjs";
import { ident, literal } from "./hub-reader.ts";
import {
  NEXT_KEY,
  NEXT_KIND,
  NEXT_URL_FILE,
  TENDER_KIND,
  fingerprintOf,
  promote,
  sameServer,
  stage,
  stagedBase,
  stagedUrl,
} from "./hub-rotate.mjs";
import { HUB_VAR, MachineConfigError, loadMachineConfig, machineConfigPath } from "../config/machine.mjs";
import { findPgTools, socketEnv, urlParts } from "./pg-tools.mjs";
import { releaseOf } from "../fleet/state-tender.ts";
import { takeRotateLock } from "./rotate-lock.ts";
import type { Run } from "./db-setup.ts";

/** Milliseconds between polls of the machines. */
export const POLL_MS = 5000;

/** The exit code for each signal the command clears the row on. */
const SIGNALS = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 } as const;

/** TEXT with every URL's password masked. */
const scrub = (text: string) => String(text).replace(/[a-z][a-z0-9+.-]*:\/\/[^\s"'`]*@/gi, (u) => redact(u));

/** Whether E is a refusal for the password (SQLSTATE 28P01), the error or its cause. */
const refusedForPassword = (e: any) => e?.code === "28P01" || e?.cause?.code === "28P01";

/** NAMES as one list. */
const listOf = (names: string[]) => names.join(", ");

/**
 * The machines to wait on, with each live tender fact: Map name → { release, hubNext,
 * hubNow } (null fields without a fact).
 */
async function machinesOn(db: any, without: string[]) {
  const tenders = await OPS["records.list"](db, { kind: TENDER_KIND });
  const records = await OPS["records.list"](db, { kind: "machine" });
  const facts = await OPS["facts.list"](db, { kind: "tender" });
  const retired = new Set(
    tenders
      .filter((r: { record?: { retired?: unknown } }) => r.record?.retired === true)
      .map((r: { key: string }) => r.key),
  );
  const found: Map<string, { release: string | null; hubNext: string | null; hubNow: string | null }> =
    new Map();
  const none = () => ({ release: null, hubNext: null, hubNow: null });
  for (const r of [...tenders, ...records]) if (!retired.has(r.key)) found.set(r.key, none());
  for (const f of facts.rows ?? []) {
    if (f.kind !== "tender") continue;
    found.set(f.machine, {
      release: typeof f.fact?.release === "string" ? f.fact.release : null,
      hubNext: f.fact?.hubNext ?? null,
      hubNow: f.fact?.hubNow ?? null,
    });
  }
  for (const m of without) found.delete(m);
  return new Map([...found].sort(([a], [b]) => a.localeCompare(b)));
}

/**
 * Runs `risa db rotate`; resolves to the exit code.
 *   TOOLS: the Postgres tools' folder (default findPgTools'); CHECKOUTS: the configured
 *   stores (default checkoutsOf this machine's config); RELEASE: this release's version.
 */
export async function rotate({
  env = process.env,
  out = console.log,
  err = out,
  run = realRun,
  connect = connectHub,
  hubHost = isHubHost,
  now = Date.now,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  wait = 120,
  without = [],
  tools,
  checkouts,
  release = releaseOf(),
}: {
  env?: Record<string, string | undefined>;
  out?: (l: string) => void;
  err?: (l: string) => void;
  run?: Run;
  connect?: (url: string, opts?: { env?: Record<string, string | undefined> }) => Promise<any>;
  hubHost?: (url: string) => Promise<boolean>;
  now?: () => number;
  sleep?: (ms: number) => Promise<unknown>;
  wait?: number;
  without?: string[];
  tools?: string | null;
  checkouts?: { store: { read?: Function } }[];
  release?: string | null;
} = {}) {
  const secrets: string[] = [];
  const hide = (s: string) => {
    let t = scrub(s);
    for (const p of secrets) if (p) t = t.split(p).join("***").split(encodeURIComponent(p)).join("***");
    return t;
  };
  const say = (l: string) => out(hide(l));
  const fail = (l: string) => {
    err(hide(l));
    return 1;
  };
  const why = (e: unknown) => (e instanceof Error ? e.message : String(e));
  const left = [...new Set(without)];

  let machine: any;
  try {
    machine = loadMachineConfig({ env });
  } catch (e) {
    if (!(e instanceof MachineConfigError)) throw e;
    return fail(`db rotate: the machine config doesn't load: ${e.problems.join("; ")}`);
  }
  const current = typeof machine?.hub?.url === "string" && machine.hub.url ? machine.hub.url : null;
  if (!current)
    return fail(
      `db rotate: no hub.url to rotate: set "hub": { "url": "postgres://…" } in ${machineConfigPath(env) ?? "the machine config"}`,
    );
  if (env[HUB_VAR] !== undefined && env[HUB_VAR] !== current)
    return fail(`db rotate: ${HUB_VAR} overrides hub.url here: unset it; nothing changed`);
  if (!/^postgres(ql)?:/i.test(current) || !(await hubHost(current)))
    return fail("db rotate: the hub isn't this machine: run it on the hub's machine; nothing changed");
  for (const c of checkouts ?? checkoutsOf(machine, env))
    if (!markerKinds([c as any]).includes("machines"))
      return fail("not rotated: machine records aren't on the hub yet (risa db cutover machines)");
  const dir = tools === undefined ? findPgTools({ env }) : tools;
  if (!dir)
    return fail(
      "db rotate: no Postgres tools found (pg_dump, pg_restore, psql, createdb, dropdb) on PATH or in Homebrew's folders; nothing changed",
    );
  const { user, port, database } = urlParts(current);
  secrets.push(urlParts(current).password);
  // The lock, held from the staged file's read through promote and the proof (RISA-1625).
  const lock = takeRotateLock({ env, now });
  if (!lock) return fail("db rotate: another rotation is running on this machine; nothing changed");
  try {
    // 1. The password.
    let db: any = null;
    let resumed = false;
    let password: string;
    const staged = stagedUrl({ env });
    const usable = staged && sameServer(staged, current) ? staged : null;
    if (usable) {
      secrets.push(urlParts(usable).password);
      try {
        db = await connect(usable, { env });
      } catch (e) {
        if (!refusedForPassword(e)) return fail(`db rotate: ${why(e)}; nothing changed`);
      }
      resumed = !!db && usable !== current;
    }
    if (!db) {
      try {
        db = await connect(current, { env });
      } catch (e) {
        return fail(`db rotate: ${why(e)}; nothing changed`);
      }
    }
    if (resumed) password = urlParts(usable as string).password;
    else if (usable && usable !== current) {
      // Refused for its password: an earlier run's, not yet set on the role.
      password = urlParts(usable).password;
      if (stagedBase({ env }) !== current) stage({ password, env });
    } else {
      password = randomBytes(24).toString("base64url");
      secrets.push(password);
      stage({ password, env });
    }
    const fingerprint = fingerprintOf(password);
    const next = stagedUrl({ env }) as string;
    const put = (record: object) => OPS["records.put"](db, { kind: NEXT_KIND, key: NEXT_KEY, record });

    let holding = false;
    const clear = async () => {
      if (!holding) return;
      await put({});
      holding = false;
    };
    const handlers: [string, () => void][] = Object.entries(SIGNALS).map(([sig, code]) => [
      sig,
      () => {
        err(`not rotated: stopped (${sig}); the old password still works`);
        clear()
          .catch(() => {})
          .finally(() => {
            lock.release();
            process.exit(code);
          });
      },
    ]);
    for (const [sig, h] of handlers) process.on(sig, h);
    const deadline = now() + Math.max(0, wait) * 1000;
    let code = 0;
    try {
      let names: string[];
      if (resumed) names = [...(await machinesOn(db, left)).keys()];
      else {
        // 2. The row, and the wait for every machine to stage.
        holding = true;
        await put({ password, fingerprint });
        const done: Set<string> = new Set();
        // Every machine seen during the wait, with its last-known fact: one whose fact
        // expires mid-wait still has to stage.
        const seen: Map<string, any> = new Map();
        for (;;) {
          for (const [m, f] of await machinesOn(db, left)) {
            const was = seen.get(m);
            seen.set(m, was && f.release === null ? { ...f, release: was.release } : f);
          }
          for (const [m, f] of seen)
            if (f.hubNext === fingerprint && !done.has(m)) {
              done.add(m);
              say(`staged: ${m}`);
            }
          if ([...seen.keys()].every((m) => done.has(m)) || now() >= deadline) break;
          await sleep(POLL_MS);
        }
        const missing = [...seen.keys()].sort((a, b) => a.localeCompare(b)).filter((m) => !done.has(m));
        if (missing.length) {
          await clear();
          for (const m of missing) {
            const r = seen.get(m)?.release;
            let old = false;
            try {
              old = !!(r && release && versionBelow(r, release));
            } catch {
              // fallback: this release's own version doesn't read; the line goes without its hint.
              old = false;
            }
            say(
              `waiting: ${m} (${r ? `tender on ${r}` : "no tender"}${old ? ": run risa autostart install from this release there" : ""})`,
            );
          }
          return fail(
            `not rotated: waiting on ${listOf(missing)} (rerun risa db rotate; --without <machine> leaves one out)`,
          );
        }
        names = [...seen.keys()].sort((a, b) => a.localeCompare(b));
        // 3. The password leaves the row before the role changes.
        await clear();
        // 4. The change.
        const r = run(
          join(dir, "psql"),
          ["-X", "-q", "-v", "ON_ERROR_STOP=1", ...(port ? ["-p", port] : []), "-d", database || "fleet"],
          { env: socketEnv(env), input: `alter role ${ident(user)} password ${literal(password)};\n` },
        );
        if (r.status !== 0) {
          const line = (r.err.trim() || r.out.trim()).split("\n")[0] || `exit ${r.status}`;
          return fail(`not rotated: psql refused the change: ${line}; the old password still works`);
        }
      }
      try {
        await put({ rotated: fingerprint });
      } catch (e) {
        code = 1;
        err(
          hide(
            `db rotate: the rotated row couldn't be put, so tenders switch on their first refused call: ${why(e)}`,
          ),
        );
      }
      promote({ env });
      try {
        const proof = await connect(next, { env });
        await proof.end().catch(() => {});
      } catch (e) {
        return fail(`db rotate: the password changed, but the new URL doesn't connect: ${why(e)}`);
      }
      say(`rotated: ${user} on ${names.length} machines`);
      for (const m of left)
        await OPS["records.put"](db, { kind: TENDER_KIND, key: m, record: { retired: true } });

      // 5. The switch.
      const switched: Set<string> = new Set();
      for (;;) {
        const seen = await machinesOn(db, left);
        for (const m of names)
          if (!switched.has(m) && seen.get(m)?.hubNow === fingerprint) {
            switched.add(m);
            say(`switched: ${m}`);
          }
        if (names.every((m) => switched.has(m)) || now() >= deadline) break;
        await sleep(POLL_MS);
      }
      const behind = names.filter((m) => !switched.has(m));
      if (behind.length) say(`not switched yet: ${listOf(behind)} (each switches on its tender's next scan)`);
      if (left.length)
        say(
          `left out: ${listOf(left)}: locked out until its hub.url is set by hand from this machine's ~/${NEXT_URL_FILE}; --without is for a retired machine (one that is off: rerun when it is up)`,
        );
      if (existsSync(join(env.HOME || homedir(), URL_FILE)))
        say(`~/${URL_FILE} holds the old password: delete it; a new machine's URL is this machine's hub.url`);
      return code;
    } catch (e) {
      return fail(`db rotate: ${why(e)}`);
    } finally {
      try {
        await clear();
      } catch (e) {
        err(hide(`db rotate: the hub's row still holds the password; the next run takes it out: ${why(e)}`));
      }
      for (const [sig, h] of handlers) process.off(sig, h);
      await db.end().catch(() => {});
    }
  } finally {
    lock.release();
  }
}
