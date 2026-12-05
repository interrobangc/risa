// `risa db drill` (fleet-state-2-3): recovery tried before it is needed. On the hub's
// machine only, it makes a scratch database on the same server, migrates it, rebuilds this
// machine's share of every kind the marker lists into it, compares, restores the newest
// dump into a second scratch database, and drops both, pass or fail.
//
// - drill({ url, env, run, out, makeDb, dropDb, restoreDb, connect, hubHost, ... }): the
//   exit code (0 only when every line passed). Off the hub's machine (store/db-dump.ts
//   isHubHost): one line naming the URL's host, exit 1, nothing made. Else
//   `fleet_drill_<stamp>_<pid>` is made (MAKEDB, default socketServer's: `createdb` over the
//   server's local socket as the server's owner, never the hub's role, no PGPASSWORD) and
//   connected to by the URL MAKEDB gives (a socket URL with no password), migrated
//   (hub-db.mjs migrate), and the steps run: one per kind the checkouts' markers list
//   (STEPS; a kind with none is `not drilled: <kind>`, a failure), then `facts` and `dump`.
//   A step that throws is one failed line. Every database made is dropped in a `finally`
//   (DROPDB), and only a name beginning `fleet_drill_` ever is.
// - STEPS: { claims, messages, digests, machines, answers, facts, dump } (a key for each of
//   db-cutover.mjs KINDS, then ALWAYS), each async (ctx) => { ok, line }:
//   claims: for each checkout the machine config names with an inbox store, the topics it
//     runs here (fleet-claims.mjs runningHere over its worktrees, dispatch.mjs worktreesOf,
//     and its PRD rows, `backlog prd list --json`) are claimed into the scratch database
//     through laneStep as the dispatcher's re-claim does (hub-ops.mjs OPS claims.edit); then
//     every running claim of this machine in the live hub's claims.list whose topic
//     runningHere names must be in the scratch list, this machine's and running.
//   messages: the outbox's entries (outbox.mjs entries, read only) through messages.sync
//     into the scratch database; each id must be there.
//   digests, machines (recordsStep): the live hub's records of the kind (digest, machine;
//     hub-ops.mjs records.list) imported into the scratch database (records.import, as the
//     cutover does) and listed back; every key and record must match, else the first key
//     that differs is named.
//   answers: for each checkout's project, its answers on the live hub (answers.list)
//     imported into the scratch database (answers.import) and listed back, compared the
//     same way.
//   facts: the tender's facts (state-tender.mjs tenderFacts) published once (facts.publish);
//     this machine's `tender` fact must be listed.
//   dump: the newest dump (store/db-dump.ts dumpsOf) restored into
//     `fleet_drill_restore_<stamp>_<pid>` (RESTOREDB: `pg_restore --no-owner` over the
//     socket) and its schema read; no dump yet is a line, not a failure.
// - socketServer({ run, tools, env }): the default MAKEDB, DROPDB, RESTOREDB and the scratch
//   URL, each tool by absolute path (pg-tools.mjs) with the PG* variables stripped
//   (socketEnv) and no -h or -U: the local socket as this user. drop refuses (throws) a name
//   not beginning `fleet_drill_`, running nothing.
//
// It reads the live hub and the outbox and changes neither. Every command goes through RUN.
//
//   node loops/db-drill.mjs   (as `risa db drill`: loops/db-cli.mjs)
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { branchKinds, loadConfig } from "./config.mjs";
import { dumpsDir, dumpsOf, isHubHost, realRun, stampOf } from "./store/db-dump.ts";
import { worktreesOf } from "./dispatch.mjs";
import { laneStep, runningHere } from "./fleet-claims.mjs";
import { targetOf } from "./fleet-digest.mjs";
import { machineName } from "./home.mjs";
import { connect as connectHub, migrate, redact, schemaOf } from "./hub-db.mjs";
import { OPS } from "./hub-ops.mjs";
import { MARKER_FILE, parseMarker } from "./live-backend.mjs";
import { configFor, loadMachineConfig } from "./machine.mjs";
import { entries, outboxDir } from "./outbox.mjs";
import { findPgTools, socketEnv, urlParts } from "./pg-tools.mjs";
import { TTL_SEC, tenderFacts } from "./state-tender.mjs";

/** Every scratch database's name begins so; nothing else is ever dropped. */
export const DRILL_PREFIX = "fleet_drill_";
/** The steps run whatever the marker lists, after its kinds'. */
export const ALWAYS = /** @type {const} */ (["facts", "dump"]);
/** The backlog script a checkout's PRD rows come from, run under node. */
const BACKLOG_SCRIPT = fileURLToPath(new URL("../backlog/backlog.mjs", import.meta.url));

/**
 * @typedef {import("./store/db-dump.ts").Run} Run
 * @typedef {Awaited<ReturnType<typeof connectHub>>} Db
 * @typedef {{ main: string, project: string, store: { read?: (file: string, opts?: { fetch?: boolean }) => string | null },
 *   config?: Record<string, any> }} Checkout
 * @typedef {{ live: Db, scratch: Db, env: Record<string, string | undefined>, machine: string,
 *   checkouts: Checkout[], ops: Record<string, (db: any, args?: any) => Promise<any>>, now: number,
 *   worktrees: (main: string) => { name: string, branch: string, dir: string }[],
 *   rows: (main: string) => { topic: string, state: string }[],
 *   facts: () => { kind: string, key: string, fact: any }[],
 *   restore: (file: string) => Promise<{ ok: boolean, line: string, url?: string }>,
 *   connect: (url: string) => Promise<Db> }} Ctx
 * @typedef {(ctx: Ctx) => Promise<{ ok: boolean, line: string }>} Step
 */

/** Whether NAME is a scratch database's. @param {string} name */
const isScratch = (name) => typeof name === "string" && name.startsWith(DRILL_PREFIX) && /^\w+$/.test(name);

/** Refuses a name not beginning DRILL_PREFIX. @param {string} name */
export function guardScratch(name) {
  if (!isScratch(name))
    throw new Error(
      `refusing to drop ${JSON.stringify(name)}: the drill drops only ${DRILL_PREFIX}* databases`,
    );
}

/** The first non-empty line of a tool's output, or its exit. @param {import("./store/db-dump.ts").RunResult} r */
const toolLine = (r) => (r.err.trim() || r.out.trim()).split("\n")[0]?.trim() || `exit ${r.status}`;

/**
 * The scratch databases on this machine's server over its local socket, as the server's
 * owner (this user): the tools by absolute path, the PG* variables stripped, no -h, -U or
 * password. URL(name) is a socket URL (the socket folder and port the server reports), no
 * password in it.
 * @param {{ run?: Run, tools?: string | null, env?: Record<string, string | undefined> }} [opts]
 */
export function socketServer({ run = realRun, tools, env = process.env } = {}) {
  const bin = () => {
    const b = tools === undefined ? findPgTools({ env }) : tools;
    if (!b)
      throw new Error(
        "no Postgres tools found (psql, createdb, dropdb, pg_restore) on PATH or in the usual folders",
      );
    return b;
  };
  const child = { env: socketEnv(env) };
  /** @type {{ user: string, dir: string, port: string } | null} */
  let where = null;
  const locate = () => {
    if (where) return where;
    const r = run(
      join(bin(), "psql"),
      [
        "-X",
        "-A",
        "-t",
        "--no-password",
        "-d",
        "postgres",
        "-c",
        "select current_user, split_part(current_setting('unix_socket_directories'), ',', 1), current_setting('port')",
      ],
      child,
    );
    if (r.status !== 0) throw new Error(`the server's local socket: ${toolLine(r)}`);
    const [user, dir, port] = r.out
      .trim()
      .split("\n")[0]
      .split("|")
      .map((s) => s.trim());
    if (!user || !dir)
      throw new Error(`the server's local socket: psql said ${JSON.stringify(r.out.trim())}`);
    return (where = { user, dir, port: port || "5432" });
  };
  const url = (/** @type {string} */ name) => {
    const w = locate();
    return `postgres://${encodeURIComponent(w.user)}@/${name}?host=${encodeURIComponent(w.dir)}&port=${w.port}`;
  };
  return {
    url,
    /** Makes NAME; its socket URL. @param {string} name */
    make: async (name) => {
      if (!isScratch(name)) throw new Error(`not a scratch database's name: ${name}`);
      const r = run(join(bin(), "createdb"), ["--no-password", name], child);
      if (r.status !== 0) throw new Error(`createdb ${name}: ${toolLine(r)}`);
      return url(name);
    },
    /** Drops NAME (only a scratch one). @param {string} name */
    drop: async (name) => {
      guardScratch(name);
      const r = run(join(bin(), "dropdb"), ["--no-password", "--if-exists", "--force", name], child);
      if (r.status !== 0) throw new Error(`dropdb ${name}: ${toolLine(r)}`);
    },
    /** Restores FILE into NAME. @param {string} name @param {string} file */
    restore: async (name, file) => {
      const r = run(join(bin(), "pg_restore"), ["--no-owner", "--no-password", "-d", name, file], child);
      return r.status === 0 ? { ok: true, line: "" } : { ok: false, line: `pg_restore: ${toolLine(r)}` };
    },
  };
}

/**
 * The checkouts MACHINE names whose config has an inbox store: { main, project, store,
 * config }. One whose config doesn't load is left out.
 * @param {import("./machine.mjs").Machine | null} machine @param {Record<string, string | undefined>} env
 * @returns {Checkout[]}
 */
export function checkoutsOf(machine, env) {
  /** @type {Checkout[]} */
  const out = [];
  for (const r of machine?.repos ?? []) {
    try {
      const config = loadConfig({ path: configFor({ top: r.path, main: r.path }), env }).config;
      const target = targetOf(config, env);
      if (target) out.push({ main: r.path, project: target.project, store: target.store, config });
    } catch {
      // Not a checkout the drill can read.
    }
  }
  return out;
}

/** The kinds the checkouts' markers list (their last fetched copies), once each, sorted. @param {Checkout[]} checkouts */
export function markerKinds(checkouts) {
  const kinds = new Set();
  for (const c of checkouts) {
    try {
      for (const k of parseMarker(c.store.read?.(MARKER_FILE, { fetch: false }) ?? null).kinds) kinds.add(k);
    } catch {
      // A marker that doesn't read lists nothing.
    }
  }
  return [...kinds].sort();
}

/** MAIN's PRD rows, `backlog prd list --json` under node. @param {Run} run @param {Record<string, string | undefined>} env */
const rowsVia = (run, env) => (/** @type {string} */ main) => {
  const child = { ...env };
  delete child.RISA_CONFIG;
  const r = run(process.execPath, [BACKLOG_SCRIPT, "prd", "list", "--json"], { env: child, cwd: main });
  if (r.status !== 0) throw new Error(`backlog prd list in ${main}: ${toolLine(r)}`);
  return JSON.parse(r.out);
};

/** A claim's name. @param {{ project: string, topic: string }} c */
const nameOf = (c) => `${c.project}/${c.topic}`;

/** @type {Step} */
async function claimsStep(ctx) {
  const at = new Date(ctx.now).toISOString();
  /** @type {string[]} */
  const missing = [];
  /** @type {string[]} */
  const said = [];
  let rebuilt = 0;
  for (const c of ctx.checkouts) {
    const kinds = c.config ? branchKinds(c.config) : null;
    const running = runningHere({
      worktrees: ctx.worktrees(c.main),
      rows: ctx.rows(c.main),
      ...(kinds ? { prdBranch: (/** @type {string} */ t) => kinds.branch("prd", t) } : {}),
    });
    // The claims are made first (the ops are async), then laneStep says them as the
    // dispatcher's re-claim does: the scratch database holds no claim, so each is unclaimed.
    /** @type {Map<string, any>} */
    const got = new Map();
    for (const topic of running)
      try {
        got.set(
          topic,
          await ctx.ops["claims.edit"](ctx.scratch, {
            project: c.project,
            edit: "claim",
            args: { topic, machine: ctx.machine, account: null, at },
          }),
        );
      } catch (e) {
        got.set(topic, e instanceof Error ? e : new Error(String(e)));
      }
    const r = laneStep({
      project: c.project,
      machine: ctx.machine,
      lanes: [],
      claims: { v: 1, claims: [] },
      renew: () => {},
      land: () => {},
      drop: () => {},
      merged: () => false,
      now: ctx.now,
      unclaimed: running,
      claim: (topic) => {
        const v = got.get(topic);
        if (v instanceof Error) throw v;
        return v;
      },
    });
    said.push(...r.lines.filter((l) => !/claimed .* again: the hub had no claim$/.test(l)));
    const live = await ctx.ops["claims.list"](ctx.live, { project: c.project });
    const scratch = await ctx.ops["claims.list"](ctx.scratch, { project: c.project });
    const here = new Set(running);
    for (const want of live.claims ?? []) {
      if (want.state !== "running" || want.machine !== ctx.machine || !here.has(want.topic)) continue;
      const has = (scratch.claims ?? []).find(
        (/** @type {any} */ s) =>
          s.topic === want.topic && s.machine === ctx.machine && s.state === "running",
      );
      if (has) rebuilt++;
      else missing.push(nameOf(want));
    }
  }
  if (missing.length)
    return {
      ok: false,
      line: `claims: failed: not rebuilt: ${missing.join(", ")}${said.length ? ` (${said.join("; ")})` : ""}`,
    };
  return { ok: true, line: `claims: ok (${rebuilt} of this machine's running claims rebuilt)` };
}

/** @type {Step} */
async function messagesStep(ctx) {
  const list = entries({ dir: outboxDir(/** @type {NodeJS.ProcessEnv} */ (ctx.env)) });
  if (!list.length) return { ok: true, line: "messages: ok (the outbox is empty)" };
  await ctx.ops["messages.sync"](ctx.scratch, { entries: list });
  const rows = await ctx.scratch.query("select id from messages");
  const have = new Set(rows.map((/** @type {any} */ r) => r.id));
  const missing = list.map((e) => e.id).filter((id) => !have.has(id));
  if (missing.length)
    return { ok: false, line: `messages: failed: not in the scratch database: ${missing.join(", ")}` };
  return {
    ok: true,
    line: `messages: ok (${list.length} outbox ${list.length === 1 ? "entry" : "entries"} synced)`,
  };
}

/** VALUE as JSON with every object's keys sorted, so equal documents compare equal. @param {any} value @returns {string} */
const canonical = (value) =>
  JSON.stringify(value, (_k, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, v[k]]),
        )
      : v,
  );

/**
 * The first key of WANT whose value GOT lacks or holds otherwise (or GOT's first extra key),
 * else null. @param {Map<string, any>} want @param {Map<string, any>} got
 */
function firstDiffering(want, got) {
  for (const [k, v] of want) if (!got.has(k) || canonical(got.get(k)) !== canonical(v)) return k;
  for (const k of got.keys()) if (!want.has(k)) return k;
  return null;
}

/**
 * The step NAME for the records of KIND: the live hub's rows imported into the scratch
 * database and listed back, compared by key and record.
 * @param {string} name @param {string} kind @returns {Step}
 */
export function recordsStep(name, kind) {
  return async (ctx) => {
    const rows = await ctx.ops["records.list"](ctx.live, { kind });
    await ctx.ops["records.import"](ctx.scratch, {
      kind,
      rows: rows.map((/** @type {any} */ r) => ({ key: r.key, record: r.record, at: r.record?.at })),
    });
    const back = await ctx.ops["records.list"](ctx.scratch, { kind });
    const key = firstDiffering(
      new Map(rows.map((/** @type {any} */ r) => [r.key, r.record])),
      new Map(back.map((/** @type {any} */ r) => [r.key, r.record])),
    );
    if (key !== null) return { ok: false, line: `${name}: failed: ${key} differs in the scratch database` };
    return { ok: true, line: `${name}: ok (${rows.length} records)` };
  };
}

/** @type {Step} */
async function answersStep(ctx) {
  let n = 0;
  for (const project of new Set(ctx.checkouts.map((c) => c.project))) {
    const file = (await ctx.ops["answers.list"](ctx.live, { project }))[project] ?? {
      v: 1,
      seq: 0,
      answers: [],
    };
    if (file.answers.length)
      await ctx.ops["answers.import"](ctx.scratch, {
        files: [{ project, seq: file.seq, answers: file.answers }],
      });
    const back = (await ctx.ops["answers.list"](ctx.scratch, { project }))[project]?.answers ?? [];
    const key = firstDiffering(
      new Map(file.answers.map((/** @type {any} */ e) => [`${project} ${e.n}`, e])),
      new Map(back.map((/** @type {any} */ e) => [`${project} ${e.n}`, e])),
    );
    if (key !== null) return { ok: false, line: `answers: failed: ${key} differs in the scratch database` };
    n += file.answers.length;
  }
  return { ok: true, line: `answers: ok (${n} answers)` };
}

/** @type {Step} */
async function factsStep(ctx) {
  await ctx.ops["facts.publish"](ctx.scratch, { machine: ctx.machine, facts: ctx.facts(), ttlSec: TTL_SEC });
  const got = await ctx.ops["facts.list"](ctx.scratch, { machine: ctx.machine, kind: "tender" });
  if (!got.rows?.length) return { ok: false, line: `facts: failed: no tender fact of ${ctx.machine} listed` };
  return { ok: true, line: `facts: ok (${ctx.machine}'s tender fact listed)` };
}

/** @type {Step} */
async function dumpStep(ctx) {
  const dir = dumpsDir(ctx.env);
  let names = [];
  try {
    names = readdirSync(dir);
  } catch {
    // No folder: no dump.
  }
  const newest = dumpsOf(names)[0];
  if (!newest) return { ok: true, line: `dump: none yet in ${dir}: nothing to restore` };
  const file = join(dir, newest);
  const r = await ctx.restore(file);
  if (!r.ok || !r.url) return { ok: false, line: `dump: failed: ${file}: ${r.line}` };
  const db = await ctx.connect(r.url);
  try {
    const schema = await schemaOf(db);
    if (!schema) return { ok: false, line: `dump: failed: ${file} restored with no schema` };
    return { ok: true, line: `dump: ok (${newest} restored, schema ${schema})` };
  } finally {
    await db.end();
  }
}

/** The drill's steps by name: the marker's kinds that have one, then ALWAYS. */
export const STEPS = /** @type {Record<string, Step>} */ ({
  claims: claimsStep,
  messages: messagesStep,
  digests: recordsStep("digests", "digest"),
  machines: recordsStep("machines", "machine"),
  answers: answersStep,
  facts: factsStep,
  dump: dumpStep,
});

/**
 * The drill; its exit code.
 * @param {{ url?: string | null, env?: Record<string, string | undefined>, run?: Run,
 *   out?: (l: string) => void, makeDb?: (name: string) => Promise<string>,
 *   dropDb?: (name: string) => Promise<void>, restoreDb?: (name: string, file: string) => Promise<{ ok: boolean, line: string }>,
 *   connect?: (url: string) => Promise<Db>, hubHost?: (url: string) => Promise<boolean>,
 *   tools?: string | null, now?: number, pid?: number, checkouts?: Checkout[],
 *   worktrees?: Ctx["worktrees"], rows?: Ctx["rows"], facts?: Ctx["facts"],
 *   ops?: Ctx["ops"], steps?: Record<string, Step> }} [opts]
 */
export async function drill({
  url,
  env = process.env,
  run = realRun,
  out = console.log,
  makeDb,
  dropDb,
  restoreDb,
  connect = connectHub,
  hubHost = isHubHost,
  tools,
  now = Date.now(),
  pid = process.pid,
  checkouts,
  worktrees = worktreesOf,
  rows,
  facts,
  ops = OPS,
  steps = STEPS,
} = {}) {
  /** @type {import("./machine.mjs").Machine | null} */
  let machineConfig = null;
  try {
    machineConfig = loadMachineConfig({ env });
  } catch {
    // No config: RISA_HUB_URL's hub, and no checkouts.
  }
  const hub = url ?? null;
  if (!hub) {
    out("drill failed: no hub URL on this machine");
    return 1;
  }
  if (!(await hubHost(hub))) {
    /** @type {string} */
    let host;
    try {
      host = urlParts(hub).host || "?";
    } catch {
      host = redact(hub);
    }
    out(
      `drill failed: the drill runs on the hub's machine only, and the hub's host (${host}) is not this machine`,
    );
    return 1;
  }
  const server = makeDb && dropDb && restoreDb ? null : socketServer({ run, tools, env });
  const make = makeDb ?? /** @type {NonNullable<typeof server>} */ (server).make;
  const drop = dropDb ?? /** @type {NonNullable<typeof server>} */ (server).drop;
  const restoreInto = restoreDb ?? /** @type {NonNullable<typeof server>} */ (server).restore;
  const machine = machineName(env);
  const stamp = `${stampOf(now).replace(/-/g, "_")}_${pid}`;
  const scratchName = `${DRILL_PREFIX}${stamp}`;
  const restoreName = `${DRILL_PREFIX}restore_${stamp}`;
  /** @type {string[]} */
  const made = [];
  /** @type {Db[]} */
  const open = [];
  const connectTo = async (/** @type {string} */ u) => {
    const db = await connect(u);
    open.push(db);
    return db;
  };
  /** @type {{ ok: boolean, line: string }[]} */
  const lines = [];
  const say = (/** @type {{ ok: boolean, line: string }} */ l) => {
    lines.push(l);
    out(l.line);
  };
  try {
    made.push(scratchName);
    const scratchUrl = await make(scratchName);
    const scratch = await connectTo(scratchUrl);
    await migrate(scratch);
    const live = await connectTo(hub);
    const list = checkouts ?? checkoutsOf(machineConfig, env);
    /** @type {Ctx} */
    const ctx = {
      live,
      scratch,
      env,
      machine,
      checkouts: list,
      ops,
      now,
      worktrees,
      rows: rows ?? rowsVia(run, env),
      facts: facts ?? (() => tenderFacts({ env, machine: machineConfig, now })),
      restore: async (file) => {
        made.push(restoreName);
        const u = await make(restoreName);
        const r = await restoreInto(restoreName, file);
        return { ...r, url: u };
      },
      connect: connect,
    };
    const kinds = markerKinds(list).filter((k) => !ALWAYS.includes(/** @type {any} */ (k)));
    for (const name of [...kinds, ...ALWAYS]) {
      const step = Object.hasOwn(steps, name) ? steps[name] : null;
      if (!step) {
        say({ ok: false, line: `not drilled: ${name}` });
        continue;
      }
      try {
        say(await step(ctx));
      } catch (e) {
        say({ ok: false, line: `${name}: failed: ${e instanceof Error ? e.message : e}` });
      }
    }
  } catch (e) {
    say({ ok: false, line: `drill: failed: ${redact(e instanceof Error ? e.message : String(e))}` });
  } finally {
    for (const db of open)
      try {
        await db.end();
      } catch {
        // Already closed.
      }
    for (const name of made.reverse())
      try {
        guardScratch(name);
        await drop(name);
      } catch (e) {
        say({ ok: false, line: `drill: couldn't drop ${name}: ${e instanceof Error ? e.message : e}` });
      }
  }
  const failed = lines.filter((l) => !l.ok);
  if (!failed.length) {
    out("drill passed");
    return 0;
  }
  out(`drill failed: ${failed.map((l) => l.line).join("; ")}`);
  return 1;
}
