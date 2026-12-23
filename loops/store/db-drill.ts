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
//   (hub-db.ts migrate), and the steps run: one per kind the checkouts' markers list
//   (STEPS; a kind with none is `not drilled: <kind>`, a failure), then `facts` and `dump`.
//   A step that throws is one failed line. Every database made is dropped in a `finally`
//   (DROPDB), and only a name beginning `fleet_drill_` ever is.
// - STEPS: { claims, messages, digests, machines, answers, facts, dump } (a key for each of
//   db-cutover.ts KINDS, then ALWAYS), each async (ctx) => { ok, line }:
//   claims: for each checkout the machine config names with an inbox store, the topics it
//     runs here (fleet-claims.ts runningHere over its worktrees, dispatch's door's worktreesOf,
//     and its PRD rows, `backlog prd list --json`) are claimed into the scratch database
//     through laneStep as the dispatcher's re-claim does (hub-ops.ts OPS claims.edit); then
//     every running claim of this machine in the live hub's claims.list whose topic
//     runningHere names must be in the scratch list, this machine's and running.
//   messages: the outbox's entries (messaging/outbox.ts entries, read only) through messages.sync
//     into the scratch database; each id must be there.
//   digests, machines (recordsStep): the live hub's records of the kind (digest, machine;
//     hub-ops.ts records.list) imported into the scratch database (records.import, as the
//     cutover does) and listed back; every key and record must match, else the first key
//     that differs is named.
//   answers: for each checkout's project, its answers on the live hub (answers.list)
//     imported into the scratch database (answers.import) and listed back, compared the
//     same way.
//   facts: the tender's facts (its front's `facts`, commands/state-tender.ts) published once (facts.publish);
//     this machine's `tender` fact must be listed.
//   dump: the newest dump (store/db-dump.ts dumpsOf) restored into
//     `fleet_drill_restore_<stamp>_<pid>` (RESTOREDB: `pg_restore --no-owner` over the
//     socket) and its schema read; no dump yet is a line, not a failure.
// - socketServer({ run, tools, env }): the default MAKEDB, DROPDB, RESTOREDB and the scratch
//   URL, each tool by absolute path (pg-tools.ts) with the PG* variables stripped
//   (socketEnv) and no -h or -U: the local socket as this user. drop refuses (throws) a name
//   not beginning `fleet_drill_`, running nothing.
//
// It reads the live hub and the outbox and changes neither. Every command goes through RUN.
//
//   node loops/store/db-drill.ts   (as `risa db drill`: loops/store/db-cli.ts)
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { branchKinds, loadConfig } from "../config/config.ts";
import { dumpsDir, dumpsOf, isHubHost, realRun, stampOf } from "./db-dump.ts";
import type { Run, RunResult } from "./db-dump.ts";
import type { Machine } from "../config/machine.ts";
import { worktreesOf } from "../dispatch/door.ts";
import { laneStep, runningHere } from "../fleet/fleet-claims.ts";
import { TTL_SEC, targetOf } from "../fleet/door.ts";
import { machineName } from "../config/machine-name.ts";
import { connect as connectHub, migrate, redact, schemaOf } from "./hub-db.ts";
import { OPS } from "./hub-ops.ts";
import { MARKER_FILE, parseMarker } from "./live-backend.ts";
import { configFor, loadMachineConfig } from "../config/machine.ts";
import { entries, outboxDir } from "../messaging/door.ts";
import { findPgTools, socketEnv, urlParts } from "./pg-tools.ts";
import { TS_HOOK_ARGS } from "../shared/ts-hook-args.ts";

/** Every scratch database's name begins so; nothing else is ever dropped. */
export const DRILL_PREFIX = "fleet_drill_";
/** The steps run whatever the marker lists, after its kinds'. */
export const ALWAYS = ["facts", "dump"] as const;
/** The backlog script a checkout's PRD rows come from, run under node. */
const BACKLOG_SCRIPT = fileURLToPath(new URL("../commands/backlog-front.ts", import.meta.url));
/** The state tender's front, whose `facts` prints this machine's, run under node. */
const TENDER_SCRIPT = fileURLToPath(new URL("../commands/state-tender.ts", import.meta.url));

export type Db = Awaited<ReturnType<typeof connectHub>>;
export type Checkout = {
  main: string;
  project: string;
  store: { read?: (file: string, opts?: { fetch?: boolean }) => string | null };
  config?: Record<string, any>;
};
export type Ctx = {
  live: Db;
  scratch: Db;
  env: Record<string, string | undefined>;
  machine: string;
  checkouts: Checkout[];
  ops: Record<string, (db: any, args?: any) => Promise<any>>;
  now: number;
  worktrees: (main: string) => { name: string; branch: string; dir: string }[];
  rows: (main: string) => { topic: string; state: string }[];
  facts: () => { kind: string; key: string; fact: any }[];
  restore: (file: string) => Promise<{ ok: boolean; line: string; url?: string }>;
  connect: (url: string) => Promise<Db>;
};
export type Step = (ctx: Ctx) => Promise<{ ok: boolean; line: string }>;

/** Whether NAME is a scratch database's. */
const isScratch = (name: string) =>
  typeof name === "string" && name.startsWith(DRILL_PREFIX) && /^\w+$/.test(name);

/** Refuses a name not beginning DRILL_PREFIX. */
export function guardScratch(name: string) {
  if (!isScratch(name))
    throw new Error(
      `refusing to drop ${JSON.stringify(name)}: the drill drops only ${DRILL_PREFIX}* databases`,
    );
}

/** The first non-empty line of a tool's output, or its exit. */
const toolLine = (r: RunResult) =>
  (r.err.trim() || r.out.trim()).split("\n")[0]?.trim() || `exit ${r.status}`;

/**
 * The scratch databases on this machine's server over its local socket, as the server's
 * owner (this user): the tools by absolute path, the PG* variables stripped, no -h, -U or
 * password. URL(name) is a socket URL (the socket folder and port the server reports), no
 * password in it.
 */
export function socketServer({
  run = realRun,
  tools,
  env = process.env,
}: { run?: Run; tools?: string | null; env?: Record<string, string | undefined> } = {}) {
  const bin = () => {
    const b = tools === undefined ? findPgTools({ env }) : tools;
    if (!b)
      throw new Error(
        "no Postgres tools found (psql, createdb, dropdb, pg_restore) on PATH or in the usual folders",
      );
    return b;
  };
  const child = { env: socketEnv(env) };
  let where: { user: string; dir: string; port: string } | null = null;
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
  const url = (name: string) => {
    const w = locate();
    return `postgres://${encodeURIComponent(w.user)}@/${name}?host=${encodeURIComponent(w.dir)}&port=${w.port}`;
  };
  return {
    url,
    /** Makes NAME; its socket URL. */
    make: async (name: string) => {
      if (!isScratch(name)) throw new Error(`not a scratch database's name: ${name}`);
      const r = run(join(bin(), "createdb"), ["--no-password", name], child);
      if (r.status !== 0) throw new Error(`createdb ${name}: ${toolLine(r)}`);
      return url(name);
    },
    /** Drops NAME (only a scratch one). */
    drop: async (name: string) => {
      guardScratch(name);
      const r = run(join(bin(), "dropdb"), ["--no-password", "--if-exists", "--force", name], child);
      if (r.status !== 0) throw new Error(`dropdb ${name}: ${toolLine(r)}`);
    },
    /** Restores FILE into NAME. */
    restore: async (name: string, file: string) => {
      const r = run(join(bin(), "pg_restore"), ["--no-owner", "--no-password", "-d", name, file], child);
      return r.status === 0 ? { ok: true, line: "" } : { ok: false, line: `pg_restore: ${toolLine(r)}` };
    },
  };
}

/**
 * The checkouts MACHINE names whose config has an inbox store: { main, project, store,
 * config }. One whose config doesn't load is left out.
 */
export function checkoutsOf(machine: Machine | null, env: Record<string, string | undefined>): Checkout[] {
  const out: Checkout[] = [];
  for (const r of machine?.repos ?? []) {
    try {
      const config = loadConfig({ path: configFor({ top: r.path, main: r.path }), env }).config;
      const target = targetOf(config, env);
      if (target) out.push({ main: r.path, project: target.project, store: target.store, config });
    } catch (e) {
      console.error(`db-drill: checkout ${r.path} not read: ${e instanceof Error ? e.message : e}`);
    }
  }
  return out;
}

/** The kinds the checkouts' markers list (their last fetched copies), once each, sorted. */
export function markerKinds(checkouts: Checkout[]) {
  const kinds = new Set<string>();
  for (const c of checkouts) {
    try {
      for (const k of parseMarker(c.store.read?.(MARKER_FILE, { fetch: false }) ?? null).kinds) kinds.add(k);
    } catch (e) {
      console.error(`db-drill: marker of ${c.project} not read: ${e instanceof Error ? e.message : e}`);
    }
  }
  return [...kinds].sort();
}

/** MAIN's PRD rows, `backlog prd list --json` under node. */
const rowsVia = (run: Run, env: Record<string, string | undefined>) => (main: string) => {
  const child = { ...env };
  delete child.RISA_CONFIG;
  const r = run(process.execPath, [...TS_HOOK_ARGS, BACKLOG_SCRIPT, "prd", "list", "--json"], {
    env: child,
    cwd: main,
  });
  if (r.status !== 0) throw new Error(`backlog prd list in ${main}: ${toolLine(r)}`);
  return JSON.parse(r.out);
};

/** This machine's facts, `state-tender.ts facts` under node; what it says goes to stderr, its last line the reason when it fails. */
const factsVia = (run: Run, env: Record<string, string | undefined>) => () => {
  const r = run(process.execPath, [...TS_HOOK_ARGS, TENDER_SCRIPT, "facts"], { env });
  const said = r.err.trim();
  if (said) console.error(said);
  if (r.status !== 0)
    throw new Error(`this machine's facts: ${said.split("\n").at(-1) || `exit ${r.status}`}`);
  return JSON.parse(r.out);
};

/** A claim's name. */
const nameOf = (c: { project: string; topic: string }) => `${c.project}/${c.topic}`;

async function claimsStep(ctx: Ctx): ReturnType<Step> {
  const at = new Date(ctx.now).toISOString();
  const missing: string[] = [];
  const said: string[] = [];
  let rebuilt = 0;
  for (const c of ctx.checkouts) {
    const kinds = c.config ? branchKinds(c.config) : null;
    const running = runningHere({
      worktrees: ctx.worktrees(c.main),
      rows: ctx.rows(c.main),
      ...(kinds ? { prdBranch: (t: string) => kinds.branch("prd", t) } : {}),
    });
    // The claims are made first (the ops are async), then laneStep says them as the
    // dispatcher's re-claim does: the scratch database holds no claim, so each is unclaimed.
    const got = new Map<string, any>();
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
        (s: any) => s.topic === want.topic && s.machine === ctx.machine && s.state === "running",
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

async function messagesStep(ctx: Ctx): ReturnType<Step> {
  const list = entries({ dir: outboxDir(ctx.env as NodeJS.ProcessEnv) });
  if (!list.length) return { ok: true, line: "messages: ok (the outbox is empty)" };
  await ctx.ops["messages.sync"](ctx.scratch, { entries: list });
  const rows = await ctx.scratch.query("select id from messages");
  const have = new Set(rows.map((r: any) => r.id));
  const missing = list.map((e) => e.id).filter((id) => !have.has(id));
  if (missing.length)
    return { ok: false, line: `messages: failed: not in the scratch database: ${missing.join(", ")}` };
  return {
    ok: true,
    line: `messages: ok (${list.length} outbox ${list.length === 1 ? "entry" : "entries"} synced)`,
  };
}

/** VALUE as JSON with every object's keys sorted, so equal documents compare equal. */
const canonical = (value: any): string =>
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
 * else null.
 */
function firstDiffering(want: Map<string, any>, got: Map<string, any>) {
  for (const [k, v] of want) if (!got.has(k) || canonical(got.get(k)) !== canonical(v)) return k;
  for (const k of got.keys()) if (!want.has(k)) return k;
  return null;
}

/**
 * The step NAME for the records of KIND: the live hub's rows imported into the scratch
 * database and listed back, compared by key and record.
 */
export function recordsStep(name: string, kind: string): Step {
  return async (ctx) => {
    const rows = await ctx.ops["records.list"](ctx.live, { kind });
    await ctx.ops["records.import"](ctx.scratch, {
      kind,
      rows: rows.map((r: any) => ({ key: r.key, record: r.record, at: r.record?.at })),
    });
    const back = await ctx.ops["records.list"](ctx.scratch, { kind });
    const key = firstDiffering(
      new Map(rows.map((r: any) => [r.key, r.record])),
      new Map(back.map((r: any) => [r.key, r.record])),
    );
    if (key !== null) return { ok: false, line: `${name}: failed: ${key} differs in the scratch database` };
    return { ok: true, line: `${name}: ok (${rows.length} records)` };
  };
}

async function answersStep(ctx: Ctx): ReturnType<Step> {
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
      new Map(file.answers.map((e: any) => [`${project} ${e.n}`, e])),
      new Map(back.map((e: any) => [`${project} ${e.n}`, e])),
    );
    if (key !== null) return { ok: false, line: `answers: failed: ${key} differs in the scratch database` };
    n += file.answers.length;
  }
  return { ok: true, line: `answers: ok (${n} answers)` };
}

async function factsStep(ctx: Ctx): ReturnType<Step> {
  await ctx.ops["facts.publish"](ctx.scratch, { machine: ctx.machine, facts: ctx.facts(), ttlSec: TTL_SEC });
  const got = await ctx.ops["facts.list"](ctx.scratch, { machine: ctx.machine, kind: "tender" });
  if (!got.rows?.length) return { ok: false, line: `facts: failed: no tender fact of ${ctx.machine} listed` };
  return { ok: true, line: `facts: ok (${ctx.machine}'s tender fact listed)` };
}

async function dumpStep(ctx: Ctx): ReturnType<Step> {
  const dir = dumpsDir(ctx.env);
  let names = [];
  try {
    names = readdirSync(dir);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(`db-drill: dumps folder ${dir} not read: ${e instanceof Error ? e.message : e}`);
    // fallback: no folder, no dump.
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
export const STEPS = {
  claims: claimsStep,
  messages: messagesStep,
  digests: recordsStep("digests", "digest"),
  machines: recordsStep("machines", "machine"),
  answers: answersStep,
  facts: factsStep,
  dump: dumpStep,
} as Record<string, Step>;

/** The drill; its exit code. */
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
}: {
  url?: string | null;
  env?: Record<string, string | undefined>;
  run?: Run;
  out?: (l: string) => void;
  makeDb?: (name: string) => Promise<string>;
  dropDb?: (name: string) => Promise<void>;
  restoreDb?: (name: string, file: string) => Promise<{ ok: boolean; line: string }>;
  connect?: (url: string) => Promise<Db>;
  hubHost?: (url: string) => Promise<boolean>;
  tools?: string | null;
  now?: number;
  pid?: number;
  checkouts?: Checkout[];
  worktrees?: Ctx["worktrees"];
  rows?: Ctx["rows"];
  facts?: Ctx["facts"];
  ops?: Ctx["ops"];
  steps?: Record<string, Step>;
} = {}) {
  let machineConfig: Machine | null = null;
  try {
    machineConfig = loadMachineConfig({ env });
  } catch (e) {
    out(`db-drill: machine config not read: ${e instanceof Error ? e.message : e}`);
  }
  const hub = url ?? null;
  if (!hub) {
    out("drill failed: no hub URL on this machine");
    return 1;
  }
  if (!(await hubHost(hub))) {
    let host: string;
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
  const make = makeDb ?? (server as NonNullable<typeof server>).make;
  const drop = dropDb ?? (server as NonNullable<typeof server>).drop;
  const restoreInto = restoreDb ?? (server as NonNullable<typeof server>).restore;
  const machine = machineName(env);
  const stamp = `${stampOf(now).replace(/-/g, "_")}_${pid}`;
  const scratchName = `${DRILL_PREFIX}${stamp}`;
  const restoreName = `${DRILL_PREFIX}restore_${stamp}`;
  const made: string[] = [];
  const open: Db[] = [];
  const connectTo = async (u: string) => {
    const db = await connect(u);
    open.push(db);
    return db;
  };
  const lines: { ok: boolean; line: string }[] = [];
  const say = (l: { ok: boolean; line: string }) => {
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
    const ctx: Ctx = {
      live,
      scratch,
      env,
      machine,
      checkouts: list,
      ops,
      now,
      worktrees,
      rows: rows ?? rowsVia(run, env),
      facts: facts ?? factsVia(run, env),
      restore: async (file) => {
        made.push(restoreName);
        const u = await make(restoreName);
        const r = await restoreInto(restoreName, file);
        return { ...r, url: u };
      },
      connect: connect,
    };
    const kinds = markerKinds(list).filter((k) => !ALWAYS.includes(k as any));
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
        // fallback: already closed.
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
