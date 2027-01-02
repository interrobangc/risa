// The read views (hub-readonly): the schema fleet_read and its views, on one PGlite
// folder for the file migrated from the release's own migrations, written through the hub's
// operations and read back through the views.
import { copyFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { MIGRATIONS_DIR, connect, migrate, migrationFiles } from "./hub-db.ts";
import { OPS } from "./hub-ops.ts";
import { isListed } from "../attention/ask-list.ts";
import { isLateCard } from "../planning/card-answer.ts";
import { publishFacts } from "../fleet/state-facts.ts";
import { removeTemp, tempDir, testTempDir } from "../test-support/test-temp.mjs";

const T0 = "2026-12-01T09:00:00.000Z";
const T1 = "2026-12-01T09:05:00.000Z";
const LONG_AGO = "2020-01-01T00:00:00.000Z";

const TEXT = "text";
const TIME = "timestamp with time zone";
const JSONB = "jsonb";
const NUM = "numeric";

/** The contract: each view's columns and types, in order. */
const GOLDEN = {
  accounts: [
    ["machine", TEXT],
    ["name", TEXT],
    ["fingerprint", TEXT],
    ["logged_in", "boolean"],
    ["plan", TEXT],
    ["headroom", NUM],
    ["stalled_until", TEXT],
    ["read_at", TEXT],
    ["sessions", NUM],
    ["seen_at", TIME],
    ["fact", JSONB],
  ],
  answers: [
    ["project", TEXT],
    ["n", "integer"],
    ["id", TEXT],
    ["kind", TEXT],
    ["reply", TEXT],
    ["by_machine", TEXT],
    ["by_project", TEXT],
    ["by_session", TEXT],
    ["asked_at", TEXT],
    ["applied", JSONB],
    ["at", TIME],
  ],
  asks_needs_user: [
    ["project", TEXT],
    ["id", TEXT],
    ["topic", TEXT],
    ["session", TEXT],
    ["text", TEXT],
    ["options", JSONB],
    ["recommended", TEXT],
    ["blocks", TEXT],
    ["card", "boolean"],
    ["asked_at", TIME],
    ["default_at", TIME],
    ["needs_user_at", TIME],
    ["machine", TEXT],
    ["own_words", JSONB],
  ],
  asks_open: [
    ["project", TEXT],
    ["id", TEXT],
    ["kind", TEXT],
    ["topic", TEXT],
    ["session", TEXT],
    ["text", TEXT],
    ["options", JSONB],
    ["recommended", TEXT],
    ["blocks", TEXT],
    ["card", "boolean"],
    ["asked_at", TIME],
    ["default_at", TIME],
    ["machine", TEXT],
    ["verdict", TEXT],
    ["verdict_at", TIME],
    ["show_at", TIME],
    ["own_words", JSONB],
  ],
  asks_ranked: [
    ["project", TEXT],
    ["machine", TEXT],
    ["questions", JSONB],
    ["seen_at", TIME],
    ["home", "boolean"],
  ],
  away_mode: [
    ["is_on", "boolean"],
    ["since", TIME],
    ["at", TIME],
    ["why", TEXT],
    ["set_by_machine", TEXT],
    ["set_by_project", TEXT],
    ["set_by_session", TEXT],
    ["set_by_role", TEXT],
    ["cards_project", TEXT],
    ["cards_session", TEXT],
  ],
  claims: [
    ["project", TEXT],
    ["topic", TEXT],
    ["machine", TEXT],
    ["account", TEXT],
    ["state", TEXT],
    ["at", TIME],
    ["renewed_at", TIME],
  ],
  console_activity: [
    ["machine", TEXT],
    ["key", TEXT],
    ["project", TEXT],
    ["session", TEXT],
    ["state", TEXT],
    ["since", TEXT],
    ["seen_at", TIME],
    ["fact", JSONB],
  ],
  console_delivery: [
    ["console_id", TEXT],
    ["project", TEXT],
    ["box", TEXT],
    ["num", "integer"],
    ["seq", "bigint"],
    ["sent_at", TIME],
    ["taken_at", TIME],
    ["shown_at", TIME],
    ["read_at", TIME],
    ["dropped_at", TIME],
    ["state", TEXT],
  ],
  console_mail: [
    ["id", TEXT],
    ["version", "integer"],
    ["path", TEXT],
    ["project", TEXT],
    ["recipient", TEXT],
    ["text", TEXT],
    ["sent_at", TIME],
    ["state", TEXT],
    ["reason", TEXT],
    ["queued_at", TIME],
    ["ended_at", TIME],
    ["machine", TEXT],
    ["session", TEXT],
    ["run", TEXT],
    ["conversation", TEXT],
    ["claimed_at", TIME],
    ["seen_at", TIME],
    ["unanswered_at", TIME],
    ["pictures", "integer"],
  ],
  console_projects: [
    ["project", TEXT],
    ["switched_at", TIME],
  ],
  console_replies: [
    ["id", TEXT],
    ["seq", "bigint"],
    ["from_project", TEXT],
    ["from_machine", TEXT],
    ["from_session", TEXT],
    ["in_reply_to", TEXT],
    ["text", TEXT],
    ["sent_at", TIME],
    ["record", JSONB],
  ],
  console_sends: [
    ["id", TEXT],
    ["seq", "bigint"],
    ["project", TEXT],
    ["box", TEXT],
    ["num", "integer"],
    ["console_id", TEXT],
    ["console_to", TEXT],
    ["console_sent_at", TEXT],
    ["text", TEXT],
    ["sent_at", TIME],
    ["shown_at", TIME],
    ["done_at", TIME],
    ["dropped_at", TIME],
  ],
  couriers: [
    ["machine", TEXT],
    ["release", TEXT],
    ["started_at", TIME],
    ["beat_at", TIME],
    ["door_at", TIME],
    ["key_print", TEXT],
    ["runs", JSONB],
  ],
  digests: [
    ["project", TEXT],
    ["machine", TEXT],
    ["account", TEXT],
    ["release", TEXT],
    ["at", TIME],
    ["record", JSONB],
  ],
  jobs: [
    ["machine", TEXT],
    ["project", TEXT],
    ["id", TEXT],
    ["state", TEXT],
    ["started", TEXT],
    ["owner", TEXT],
    ["label", TEXT],
    ["seen_at", TIME],
    ["fact", JSONB],
  ],
  machines: [
    ["machine", TEXT],
    ["at", TIME],
    ["record", JSONB],
  ],
  messages: [
    ["id", TEXT],
    ["to_project", TEXT],
    ["from_project", TEXT],
    ["from_machine", TEXT],
    ["from_session", TEXT],
    ["to_address", TEXT],
    ["text", TEXT],
    ["sent_at", TIME],
    ["taken_at", TIME],
  ],
  phone_notices: [
    ["id", TEXT],
    ["kind", TEXT],
    ["project", TEXT],
    ["session", TEXT],
    ["title", TEXT],
    ["text", TEXT],
    ["tag", TEXT],
    ["machine", TEXT],
    ["created_at", TIME],
    ["expires_at", TIME],
    ["claimed_by", TEXT],
    ["claimed_at", TIME],
    ["sent_at", TIME],
    ["failed_at", TIME],
  ],
  provider_usage: [
    ["machine", TEXT],
    ["provider", TEXT],
    ["account", TEXT],
    ["login", TEXT],
    ["name", TEXT],
    ["window_minutes", "integer"],
    ["percent", NUM],
    ["resets_at", TIME],
    ["changed_at", TIME],
    ["read_at", TIME],
    ["problem", TEXT],
    ["seen_at", TIME],
    ["window_started_at", TIME],
    ["burn_per_hour", NUM],
    ["runs_out_at", TIME],
    ["lasts", "boolean"],
  ],
  provider_usage_history: [
    ["seq", "bigint"],
    ["machine", TEXT],
    ["provider", TEXT],
    ["account", TEXT],
    ["login", TEXT],
    ["name", TEXT],
    ["percent", NUM],
    ["resets_at", TIME],
    ["changed_at", TIME],
    ["read_at", TIME],
  ],
  reports_held: [
    ["project", TEXT],
    ["id", TEXT],
    ["sender", JSONB],
    ["sent_at", TIME],
    ["holder", TEXT],
    ["hand_over_at", TIME],
    ["machine", TEXT],
  ],
  run_logs: [
    ["conversation", TEXT],
    ["project", TEXT],
    ["session", TEXT],
    ["machine", TEXT],
    ["run", TEXT],
    ["caught_up_at", TIME],
    ["closed_at", TIME],
    ["published_at", TIME],
  ],
  run_turns: [
    ["seq", "bigint"],
    ["project", TEXT],
    ["session", TEXT],
    ["conversation", TEXT],
    ["machine", TEXT],
    ["run", TEXT],
    ["entry", TEXT],
    ["block", "integer"],
    ["role", TEXT],
    ["text", TEXT],
    ["at", TIME],
    ["added_at", TIME],
  ],
  sent_file_bytes: [
    ["id", TEXT],
    ["bytes", "bytea"],
  ],
  sent_files: [
    ["id", TEXT],
    ["project", TEXT],
    ["session", TEXT],
    ["conversation", TEXT],
    ["entry", TEXT],
    ["n", "integer"],
    ["at", TIME],
    ["machine", TEXT],
    ["name", TEXT],
    ["type", TEXT],
    ["size", "bigint"],
    ["caption", TEXT],
    ["state", TEXT],
    ["added_at", TIME],
  ],
  session_drafts: [
    ["machine", TEXT],
    ["project", TEXT],
    ["session", TEXT],
    ["run", TEXT],
    ["n", "integer"],
    ["text", TEXT],
    ["updated_at", TIME],
  ],
  session_list: [
    ["machine", TEXT],
    ["key", TEXT],
    ["id", TEXT],
    ["project", TEXT],
    ["session", TEXT],
    ["run", TEXT],
    ["tool", TEXT],
    ["model", TEXT],
    ["account", TEXT],
    ["context", JSONB],
    ["store", TEXT],
    ["presence", TEXT],
    ["since", TEXT],
    ["seen_at", TIME],
    ["live_model", TEXT],
  ],
  session_records: [
    ["machine", TEXT],
    ["project", TEXT],
    ["name", TEXT],
    ["role", TEXT],
    ["model", TEXT],
    ["ended", TEXT],
    ["seen_at", TIME],
    ["fact", JSONB],
  ],
  session_tails: [
    ["machine", TEXT],
    ["key", TEXT],
    ["project", TEXT],
    ["session", TEXT],
    ["turns", JSONB],
    ["seen_at", TIME],
  ],
  session_turns: [
    ["seq", "bigint"],
    ["machine", TEXT],
    ["project", TEXT],
    ["session", TEXT],
    ["run", TEXT],
    ["n", "integer"],
    ["role", TEXT],
    ["text", TEXT],
    ["at", TIME],
    ["added_at", TIME],
  ],
  sessions: [
    ["machine", TEXT],
    ["pid", NUM],
    ["account", TEXT],
    ["project", TEXT],
    ["name", TEXT],
    ["kind", TEXT],
    ["topic", TEXT],
    ["dir", TEXT],
    ["state", TEXT],
    ["since", TEXT],
    ["started_at", TEXT],
    ["seen_at", TIME],
    ["fact", JSONB],
  ],
};

/** The read-views migration, found by name in the folder. */
const viewsFile = () => {
  const f = migrationFiles().find((m) => m.name === "read-views");
  if (!f) throw new Error("no read-views migration");
  return f;
};

const iso = (v) => (v == null ? null : new Date(v).toISOString());
const num = (v) => (v == null ? null : Number(v));
const json = (v) => (typeof v === "string" ? JSON.parse(v) : v);

/** The schema's relations (tables, views, sequences …) by name and kind. */
const relations = async (db, schema) =>
  (
    await db.query(
      `select c.relname as name, c.relkind as kind from pg_class c
       join pg_namespace n on n.oid = c.relnamespace where n.nspname = $1 order by c.relname`,
      [schema],
    )
  ).map((r) => `${r.name}:${r.kind}`);

describe("the read views", () => {
  /** @type {any} */
  let db;
  /** @type {string} */
  let folder;
  beforeAll(async () => {
    folder = tempDir("hub-read-views-");
    db = await connect(`pglite:${folder}`);
    await migrate(db);
  });
  afterAll(async () => {
    await db?.end();
    removeTemp(folder);
  });

  it("the schema holds exactly the golden views, each with the golden columns and types in order", async () => {
    expect(await relations(db, "fleet_read")).toEqual(Object.keys(GOLDEN).map((v) => `${v}:v`));
    const [{ n }] = await db.query(
      `select count(*)::int as n from pg_proc p join pg_namespace s on s.oid = p.pronamespace
       where s.nspname = 'fleet_read'`,
    );
    expect(n).toBe(0);
    const rows = await db.query(
      `select table_name, column_name, data_type from information_schema.columns
       where table_schema = 'fleet_read' order by table_name, ordinal_position`,
    );
    /** @type {Record<string, string[][]>} */
    const got = {};
    for (const r of rows) (got[r.table_name] ??= []).push([r.column_name, r.data_type]);
    expect(got).toEqual(GOLDEN);
  });

  it("a claim, a message, a digest, a machine record and an answer read back through their views", async () => {
    await OPS["claims.edit"](db, {
      project: "bakery",
      edit: "claim",
      args: { topic: "ovens", machine: "galley", account: "crew", at: T0 },
    });
    const [claim] = await db.query("select * from fleet_read.claims where project = 'bakery'");
    expect({ ...claim, at: iso(claim.at), renewed_at: iso(claim.renewed_at) }).toEqual({
      project: "bakery",
      topic: "ovens",
      machine: "galley",
      account: "crew",
      state: "running",
      at: T0,
      renewed_at: T0,
    });

    await OPS["messages.sync"](db, {
      entries: [
        {
          id: "m-bakery-1",
          from: { project: "cellar", machine: "pantry", session: "cellar-backlog" },
          to: "bakery",
          text: "the flour is in",
          sentAt: T0,
        },
      ],
    });
    await OPS["messages.taken"](db, { ids: ["m-bakery-1"], now: T1 });
    const [msg] = await db.query("select * from fleet_read.messages where id = 'm-bakery-1'");
    expect({ ...msg, sent_at: iso(msg.sent_at), taken_at: iso(msg.taken_at) }).toEqual({
      id: "m-bakery-1",
      to_project: "bakery",
      from_project: "cellar",
      from_machine: "pantry",
      from_session: "cellar-backlog",
      to_address: "bakery",
      text: "the flour is in",
      sent_at: T0,
      taken_at: T1,
    });

    const digest = { v: 1, project: "bakery", machine: "galley", account: "crew", release: "0.6.8", at: T0 };
    await OPS["records.put"](db, { kind: "digest", key: "bakery", record: digest, at: T0 });
    const [d] = await db.query("select * from fleet_read.digests where project = 'bakery'");
    expect({ ...d, at: iso(d.at), record: json(d.record) }).toEqual({
      project: "bakery",
      machine: "galley",
      account: "crew",
      release: "0.6.8",
      at: T0,
      record: digest,
    });

    const machine = { v: 1, machine: "galley", release: "0.6.8" };
    await OPS["records.put"](db, { kind: "machine", key: "galley", record: machine, at: T1 });
    const [m] = await db.query("select * from fleet_read.machines");
    expect({ ...m, at: iso(m.at), record: json(m.record) }).toEqual({
      machine: "galley",
      at: T1,
      record: machine,
    });
    expect(await db.query("select * from fleet_read.digests where project = 'galley'")).toEqual([]);

    const { n } = await OPS["answers.add"](db, {
      project: "bakery",
      entry: {
        id: "ask-3",
        askedAt: T0,
        kind: "answer",
        reply: "yes, bake it",
        by: { machine: "galley", project: "bakery", session: "bakery-backlog" },
      },
      now: T1,
    });
    const [a] = await db.query("select * from fleet_read.answers where project = 'bakery'");
    expect({ ...a, at: iso(a.at) }).toEqual({
      project: "bakery",
      n,
      id: "ask-3",
      kind: "answer",
      reply: "yes, bake it",
      by_machine: "galley",
      by_project: "bakery",
      by_session: "bakery-backlog",
      asked_at: T0,
      applied: null,
      at: T1,
    });
    const mark = { n, at: T1, ok: true, line: "applied" };
    await OPS["answers.applied"](db, { project: "bakery", marks: [mark] });
    const [applied] = await db.query("select applied from fleet_read.answers where project = 'bakery'");
    expect(json(applied.applied)).toEqual({ at: T1, ok: true, line: "applied" });
  });

  it("published session and account facts read back while unexpired; an expired one does not", async () => {
    const session = {
      pid: 4242,
      startedAt: T0,
      account: "crew",
      project: "bakery",
      name: "bakery-backlog",
      kind: "backlog",
      topic: "ovens",
      dir: "/fictional/bakery",
      state: "busy",
      since: T1,
      risa: true,
    };
    const account = {
      name: "crew",
      fingerprint: "0123456789abcdef",
      loggedIn: true,
      plan: "max",
      fiveHour: { percent: 40, resetsAt: T1 },
      sevenDay: null,
      stalledUntil: T1,
      readAt: T0,
      headroom: 42.5,
      sessions: 1,
    };
    await publishFacts(db, {
      machine: "galley",
      facts: [
        { kind: "session", key: "4242", fact: session },
        { kind: "account", key: "crew", fact: account },
      ],
      ttlSec: 3600,
    });
    // publishFacts deletes every expired row; put the stale one back, as a row the tender
    // hasn't swept yet.
    await db.query(
      `insert into machine_facts (machine, kind, key, fact, seen_at, expires_at)
       values ('attic', 'session', '7', $1::text::jsonb, $2, $2), ('attic', 'account', 'crew', $3::text::jsonb, $2, $2)`,
      [JSON.stringify({ ...session, pid: 7 }), LONG_AGO, JSON.stringify(account)],
    );

    const sessions = await db.query("select * from fleet_read.sessions");
    expect(sessions).toHaveLength(1);
    const [s] = sessions;
    expect(s.seen_at).not.toBeNull();
    expect({ ...s, pid: num(s.pid), seen_at: undefined, fact: json(s.fact) }).toEqual({
      machine: "galley",
      pid: 4242,
      account: "crew",
      project: "bakery",
      name: "bakery-backlog",
      kind: "backlog",
      topic: "ovens",
      dir: "/fictional/bakery",
      state: "busy",
      since: T1,
      started_at: T0,
      seen_at: undefined,
      fact: session,
    });

    const accounts = await db.query("select * from fleet_read.accounts");
    expect(accounts).toHaveLength(1);
    const [ac] = accounts;
    expect(ac.seen_at).not.toBeNull();
    expect({
      ...ac,
      headroom: num(ac.headroom),
      sessions: num(ac.sessions),
      seen_at: undefined,
      fact: json(ac.fact),
    }).toEqual({
      machine: "galley",
      name: "crew",
      fingerprint: "0123456789abcdef",
      logged_in: true,
      plan: "max",
      headroom: 42.5,
      stalled_until: T1,
      read_at: T0,
      sessions: 1,
      seen_at: undefined,
      fact: account,
    });
  });

  it("a field missing or of the wrong JSON type gives null, and the view still reads", async () => {
    await publishFacts(db, {
      machine: "scullery",
      facts: [
        { kind: "session", key: "1", fact: { pid: "one", account: 3, state: null, startedAt: {} } },
        { kind: "session", key: "2", fact: [1, 2] },
        {
          kind: "account",
          key: "odd",
          fact: { name: ["odd"], loggedIn: "yes", headroom: "lots", sessions: true },
        },
        { kind: "account", key: "bare", fact: "just text" },
      ],
      ttlSec: 3600,
    });
    const sessions = await db.query(
      "select pid, account, state, started_at, project from fleet_read.sessions where machine = 'scullery'",
    );
    expect(sessions).toEqual([
      { pid: null, account: null, state: null, started_at: null, project: null },
      { pid: null, account: null, state: null, started_at: null, project: null },
    ]);
    const accounts = await db.query(
      "select name, logged_in, headroom, sessions, plan from fleet_read.accounts where machine = 'scullery'",
    );
    expect(accounts).toEqual([
      { name: null, logged_in: null, headroom: null, sessions: null, plan: null },
      { name: null, logged_in: null, headroom: null, sessions: null, plan: null },
    ]);

    await OPS["records.put"](db, {
      kind: "digest",
      key: "larder",
      record: { machine: 7, release: false },
      at: T0,
    });
    await OPS["records.put"](db, { kind: "digest", key: "cellar", record: [], at: T0 });
    const digests = await db.query(
      "select project, machine, account, release from fleet_read.digests where project in ('cellar', 'larder') order by project",
    );
    expect(digests).toEqual([
      { project: "cellar", machine: null, account: null, release: null },
      { project: "larder", machine: null, account: null, release: null },
    ]);

    await OPS["messages.sync"](db, {
      entries: [{ id: "m-odd", from: "nobody", to: "larder", text: 12, sentAt: T0 }],
    });
    const [msg] = await db.query(
      "select from_project, from_machine, from_session, to_address, text from fleet_read.messages where id = 'm-odd'",
    );
    expect(msg).toEqual({
      from_project: null,
      from_machine: null,
      from_session: null,
      to_address: "larder",
      text: null,
    });

    await OPS["answers.add"](db, {
      project: "larder",
      entry: { id: "ask-9", by: "someone", reply: 5 },
      now: T1,
    });
    const [a] = await db.query(
      "select id, kind, reply, by_machine, by_project, by_session, asked_at from fleet_read.answers where project = 'larder'",
    );
    expect(a).toEqual({
      id: "ask-9",
      kind: null,
      reply: null,
      by_machine: null,
      by_project: null,
      by_session: null,
      asked_at: null,
    });
  });

  describe("away_mode", () => {
    const by = { machine: "galley", project: "bakery", session: "coordinator", role: "coordinator" };
    const on = { on: true, since: T0, by, why: "gone to bed", cards: null, at: T0 };
    const put = (/** @type {any} */ record, at = T0) =>
      OPS["records.put"](db, { kind: "away-mode", key: "fleet", record, at });
    const read = async () => {
      const { createReader } = await import("../../types/hub-read.mjs");
      return createReader((text) => db.query(text)).away_mode();
    };

    it("has no row until it is set, then the setting as it is now", async () => {
      await db.query("delete from records where kind = 'away-mode'");
      expect(await read()).toEqual([]);
      await put(on);
      expect(await read()).toMatchObject([
        { is_on: true, why: "gone to bed", set_by_session: "coordinator", cards_session: null },
      ]);
      await put({ ...on, on: false, why: null, since: T1, at: T1 }, T1);
      const [off, ...more] = await read();
      expect(more).toEqual([]);
      expect([off.is_on, off.why, iso(off.since), iso(off.at)]).toEqual([false, null, T1, T1]);
    });

    it("gives null for a field of the wrong type, and still answers", async () => {
      await put({ ...on, on: "yes", since: "soon", by: "me", cards: "taster" });
      const [odd] = await read();
      expect({ ...odd, at: iso(odd.at) }).toEqual({
        ...Object.fromEntries(GOLDEN.away_mode.map(([column]) => [column, null])),
        at: T0,
        why: "gone to bed",
      });
      for (const since of [5, null, "2026-13-45T99:00:00.000Z"]) {
        await put({ ...on, since, cards: { project: 1, session: ["taster"] } });
        expect(await read()).toMatchObject([
          { is_on: true, since: null, cards_project: null, cards_session: null },
        ]);
      }
      await put([]);
      expect(await read()).toMatchObject([{ is_on: null }]);
    });

    it("tells its channel of the first write and of each after, and of no other record", async () => {
      await db.query("delete from records where kind = 'away-mode'");
      /** @type {string[]} */
      const heard = [];
      const stop = await db.listen("away", (/** @type {string} */ key) => heard.push(key));
      try {
        await OPS["records.put"](db, { kind: "digest", key: "orchard", record: {}, at: T0 });
        await put(on);
        await vi.waitFor(() => expect(heard).toEqual(["fleet"]));
        await put({ ...on, on: false }, T1);
        await vi.waitFor(() => expect(heard).toEqual(["fleet", "fleet"]));
      } finally {
        await stop();
      }
    });
  });

  it("asks_needs_user reads only the open marked question, through the reader", async () => {
    const q = (extra) => ({
      kind: "question",
      askedAt: T0,
      topic: "ovens",
      text: "t",
      options: ["a", "b"],
      ...extra,
    });
    const mark = { needsUser: true, needsUserAt: T1 };
    const make = async (ask) =>
      (await OPS["asks.create"](db, { project: "pantry", machine: "galley", ask })).id;
    const open = await make(q({ ...mark, card: true, defaultAt: T1 }));
    await make(q({}));
    await make(q({ ...mark, answeredAt: T1 }));
    await make(q({ ...mark, doneAt: T1 }));
    const archived = await make(q({ ...mark }));
    await OPS["asks.archive"](db, { project: "pantry", ids: [archived] });
    const { createReader } = await import("../../types/hub-read.mjs");
    const got = await createReader((text) => db.query(text))
      .asks_needs_user()
      .then((r) => r.filter((x) => x.project === "pantry"));
    expect(got.map((r) => r.id)).toEqual([open]);
    expect(got[0].card).toBe(true);
    expect(Array.isArray(got[0].options)).toBe(true);
    expect(got[0].needs_user_at).toBeTruthy();
  });

  it("asks_open reads the open questions and reports, one project's given it, through the reader", async () => {
    const make = async (project, ask) =>
      (
        await OPS["asks.create"](db, {
          project,
          machine: "galley",
          ask: { kind: "question", askedAt: T0, topic: "ovens", text: "t", options: ["a", "b"], ...ask },
        })
      ).id;
    const report = { kind: "report", options: [] };
    const plain = await make("cellar", {});
    const card = await make("cellar", { card: true, blocks: "soon", recommended: "b", defaultAt: T1 });
    const open = await make("cellar", report);
    await make("cellar", { answer: "a", answeredAt: T1 });
    await make("cellar", { answer: "a", answeredAt: T1, defaulted: true });
    await make("cellar", { answer: "a", answeredAt: T1, settled: true });
    await make("cellar", { card: true, planned: T0, answer: "b", answeredAt: T1 }); // a late card
    const marked = await make("cellar", { ...report, defaulted: true, settled: true });
    await make("cellar", { doneAt: T1 });
    await make("cellar", { ...report, doneAt: T1 });
    const archived = [await make("cellar", {}), await make("cellar", report)];
    await OPS["asks.archive"](db, { project: "cellar", ids: archived });
    const other = await make("attic", report);

    const { createReader } = await import("../../types/hub-read.mjs");
    const reader = createReader((text) => db.query(text));
    const got = await reader.asks_open({ project: "cellar" });
    expect(
      got.map(({ id, kind, blocks, card, recommended }) => [id, kind, blocks, card, recommended]),
    ).toEqual([
      [plain, "question", null, false, null],
      [card, "question", "soon", true, "b"],
      [open, "report", null, false, null],
      [marked, "report", null, false, null],
    ]);
    expect(got.every((r) => r.project === "cellar" && r.machine === "galley")).toBe(true);
    // The command's own rule over the same asks, less the questions already answered that it still
    // shows: those decided for the user and the late card. A report is listed till dismissed.
    const listed = (await OPS["asks.list"](db, { project: "cellar" }))
      .map((r) => r.ask)
      .filter((ask) => isListed(ask, isLateCard));
    const answered = listed.filter((ask) => ask.kind === "question" && ask.answeredAt);
    expect(answered).toHaveLength(3);
    expect(got.map((r) => r.id)).toEqual(
      listed.filter((ask) => !answered.includes(ask)).map((ask) => ask.id),
    );
    expect((await reader.asks_open({ project: "attic" })).map((r) => r.id)).toEqual([other]);
    const all = (await reader.asks_open()).filter((r) => ["attic", "cellar"].includes(r.project));
    expect(all.map((r) => [r.project, r.id])).toEqual([
      ["attic", other],
      ["cellar", plain],
      ["cellar", card],
      ["cellar", open],
      ["cellar", marked],
    ]);
  });

  it("asks_open lists every ask, a malformed card as no card and a default time not in Risa's form as none", async () => {
    const T = "2026-12-01T09:00:00";
    const cases = [
      { card: "x", defaultAt: "", time: null },
      { card: "", defaultAt: "soon", time: null },
      { card: 1, defaultAt: 5, time: null },
      { card: {}, defaultAt: [T1], time: null },
      { card: null, defaultAt: null, time: null },
      { card: true, defaultAt: `${T}.123Z`, time: `${T}.123Z` },
      { defaultAt: `${T}Z`, time: `${T}.000Z` },
      { defaultAt: `${T}.1234567Z`, time: null },
      { defaultAt: `${T}+00:00`, time: null },
      { defaultAt: "0999-12-01T09:00:00Z", time: null },
      { defaultAt: "2026-13-45T99:00:00Z", time: null },
      { defaultAt: "2026-04-31T09:00:00Z", time: null },
      { defaultAt: "2026-02-29T09:00:00Z", time: null },
      { defaultAt: "2028-02-29T09:00:00Z", time: "2028-02-29T09:00:00.000Z" },
      // Digits of other scripts: an Arabic-Indic six, full-width ones.
      { defaultAt: "202\u0666-12-01T09:00:00Z", time: null },
      { defaultAt: "2026-12-\uff10\uff11T09:00:00Z", time: null },
    ];
    for (const { time: _time, ...fields } of cases)
      await OPS["asks.create"](db, {
        project: "odd-asks",
        machine: "galley",
        ask: { kind: "question", askedAt: T0, topic: "ovens", text: "t", options: [], ...fields },
      });
    const { createReader } = await import("../../types/hub-read.mjs");
    const got = await createReader((text) => db.query(text)).asks_open({ project: "odd-asks" });
    const byId = Object.fromEntries(got.map((r) => [r.id, [r.card, iso(r.default_at)]]));
    expect(byId).toEqual(
      Object.fromEntries(cases.map(({ card, time }, n) => [`a${n + 1}`, [card === true, time]])),
    );
  });

  it("both views name the options that need the user's own words, none for an ask that marked none (RISA-6110)", async () => {
    const make = (ask) =>
      OPS["asks.create"](db, {
        project: "worded-asks",
        machine: "galley",
        ask: {
          kind: "question",
          askedAt: T0,
          topic: "t",
          text: "t",
          options: ["a", "Other"],
          needsUser: true,
          ...ask,
        },
      });
    await make({ ownWords: ["Other"] });
    await make({ ownWords: [] });
    await make({});
    await make({ ownWords: "Other" });
    await make({ kind: "report", options: [], ownWords: ["Other"] });
    const { createReader } = await import("../../types/hub-read.mjs");
    const reader = createReader((text) => db.query(text));
    const open = await reader.asks_open({ project: "worded-asks" });
    expect(open.map((r) => r.own_words)).toEqual([["Other"], [], null, null, null]);
    const users = (await reader.asks_needs_user()).filter((r) => r.project === "worded-asks");
    expect(users.map((r) => r.own_words)).toEqual([["Other"], [], null, null]);
  });

  it("asks_open says what the backlog session judged, or when a question it didn't judge is shown (RISA-6249)", async () => {
    const cases = [
      [{ verdict: "now", verdictAt: T1, showAt: T1 }, ["now", T1, null]],
      [{ card: true, verdict: "later", verdictAt: T1 }, ["later", T1, null]],
      [{ showAt: T1 }, [null, null, T1]],
      // An older release's, and one whose fields aren't Risa's: shown from its filing.
      [{}, [null, null, T0]],
      [{ verdict: "maybe", verdictAt: T1, showAt: "soon" }, [null, null, T0]],
      [{ kind: "report", verdict: "now", showAt: T1 }, [null, null, null]],
    ];
    for (const [fields] of cases)
      await OPS["asks.create"](db, {
        project: "judged-asks",
        machine: "galley",
        ask: { kind: "question", askedAt: T0, topic: "ovens", text: "t", options: [], ...fields },
      });
    const { createReader } = await import("../../types/hub-read.mjs");
    const got = await createReader((text) => db.query(text)).asks_open({ project: "judged-asks" });
    const byId = Object.fromEntries(got.map((r) => [r.id, [r.verdict, iso(r.verdict_at), iso(r.show_at)]]));
    const at = (/** @type {any} */ t) => (t ? iso(t) : null);
    expect(byId).toEqual(
      Object.fromEntries(cases.map(([, [v, ...times]], n) => [`a${n + 1}`, [v, ...times.map(at)]])),
    );
  });

  describe("asks_ranked", () => {
    /** The rows of the stores named `ranked-…`, each as [project, machine, ids]. */
    const ranked = async (/** @type {any} */ filter) => {
      const { createReader } = await import("../../types/hub-read.mjs");
      const rows = await createReader((text) => db.query(text)).asks_ranked(filter);
      return rows.filter((r) => r.project.startsWith("ranked-"));
    };
    const short = (/** @type {any[]} */ rows) =>
      rows.map((r) => [r.project, r.machine, r.questions.map((/** @type {any} */ q) => q.id)]);
    const make = async (/** @type {string} */ project, text = "t") =>
      (
        await OPS["asks.create"](db, {
          project,
          machine: "galley",
          ask: { kind: "question", askedAt: T0, topic: "ovens", text, options: [] },
        })
      ).id;
    const entry = (/** @type {any} */ id, more = {}) => ({
      id,
      urgency: "soon",
      reasons: [],
      push: false,
      ...more,
    });
    const publish = (/** @type {string} */ machine, /** @type {Record<string, any>} */ facts) =>
      publishFacts(db, {
        machine,
        facts: Object.entries(facts).map(([key, fact]) => ({ kind: "asks-ranked", key, fact })),
        ttlSec: 3600,
      });

    it("gives the fact's order, urgency, reasons and push with the ask's text, less those no longer open", async () => {
      const project = "ranked-cellar";
      const ids = [];
      for (const text of ["one", "two", "three", "four"]) ids.push(await make(project, text));
      const [a, b, c, d] = ids;
      const top = { urgency: "now", reasons: ["holds a slot"], push: true };
      const questions = [entry(d, top), entry("a99"), entry(a), entry(c), entry(b)];
      await publish("ranker", { "cellar-repo": { project, questions } });
      const [row] = await ranked({ project });
      expect(row).toMatchObject({ project, machine: "ranker" });
      expect(row.questions).toEqual([
        { id: d, text: "four", ...top },
        { id: a, text: "one", urgency: "soon", reasons: [], push: false },
        { id: c, text: "three", urgency: "soon", reasons: [], push: false },
        { id: b, text: "two", urgency: "soon", reasons: [], push: false },
      ]);
      // Each drops at once, with the fact as it was.
      const settle = async (/** @type {string} */ id, /** @type {any} */ fields) => {
        const { rev, ask } = await OPS["asks.get"](db, { project, id });
        await OPS["asks.update"](db, { project, id, rev, ask: { ...ask, ...fields } });
      };
      const left = async () => short(await ranked({ project }));
      await settle(d, { answer: "yes", answeredAt: T1 });
      expect(await left()).toEqual([[project, "ranker", [a, c, b]]]);
      await settle(a, { doneAt: T1 });
      expect(await left()).toEqual([[project, "ranker", [c, b]]]);
      await OPS["asks.archive"](db, { project, ids: [c] });
      expect(await left()).toEqual([[project, "ranker", [b]]]);
      // The last one gone, the row stays: nothing is open.
      await settle(b, { answer: "yes", answeredAt: T1 });
      expect(await left()).toEqual([[project, "ranker", []]]);
    });

    it("gives no row for an expired or a malformed fact, and the others all the same", async () => {
      const id = await make("ranked-good");
      await make("ranked-old");
      await publish("ranker", {
        good: { project: "ranked-good", questions: [entry(id), 5, null, "a1", { id: [id] }, {}] },
        old: { project: "ranked-old", questions: [entry("a1")] },
        bare: null,
        text: "ranked-text",
        list: ["ranked-list"],
        none: { project: "ranked-none" },
        object: { project: "ranked-object", questions: { 0: entry("a1") } },
        word: { project: "ranked-word", questions: "none" },
        number: { project: 5, questions: [] },
        unnamed: { questions: [] },
      });
      await db.query(
        "update machine_facts set expires_at = now() where kind = 'asks-ranked' and key = 'old'",
      );
      const { createReader } = await import("../../types/hub-read.mjs");
      const rows = await createReader((text) => db.query(text)).asks_ranked();
      expect(short(rows.filter((r) => r.machine === "ranker"))).toEqual([["ranked-good", "ranker", [id]]]);
    });

    it("gives a row per machine, and one project's given it", async () => {
      const id = await make("ranked-twin");
      const twin = { project: "ranked-twin", questions: [entry(id)] };
      await publish("ranker", { twin, other: { project: "ranked-other", questions: [] } });
      await publish("buoy", { twin: { ...twin, questions: [entry(id, { push: true })] } });
      expect(short(await ranked())).toEqual([
        ["ranked-other", "ranker", []],
        ["ranked-twin", "buoy", [id]],
        ["ranked-twin", "ranker", [id]],
      ]);
      const rows = await ranked({ project: "ranked-twin" });
      expect(rows.map((r) => [r.machine, r.questions[0].push])).toEqual([
        ["buoy", true],
        ["ranker", false],
      ]);
    });

    it("marks the row of the machine the digest names, and none while no digest or two machines say", async () => {
      const project = "ranked-home";
      for (const machine of ["ranker", "buoy"]) await publish(machine, { home: { project, questions: [] } });
      const homes = async () => (await ranked({ project })).map((r) => [r.machine, r.home]);
      const digest = (/** @type {any} */ record) =>
        OPS["records.put"](db, { kind: "digest", key: project, record });
      const lease = (/** @type {string} */ machine) =>
        db.query(
          `insert into leads (project, machine, renewed_at) values ($1, $2, '2020-01-01')
             on conflict (project) do update set machine = excluded.machine`,
          [project, machine],
        );
      const none = [
        ["buoy", null],
        ["ranker", null],
      ];
      expect(await homes()).toEqual(none);
      for (const machine of [5, "", null, ["ranker"]]) {
        await digest({ machine });
        expect(await homes()).toEqual(none);
      }
      // No lease at all: an older release takes none.
      await digest({ machine: "ranker" });
      const atRanker = [
        ["buoy", false],
        ["ranker", true],
      ];
      expect(await homes()).toEqual(atRanker);
      await lease("ranker");
      expect(await homes()).toEqual(atRanker);
      // A lapsed lease counts too: which of the two is home, no one can say.
      await lease("buoy");
      expect(await homes()).toEqual(none);
      await digest({ machine: "buoy" });
      expect(await homes()).toEqual([
        ["buoy", true],
        ["ranker", false],
      ]);
    });
  });

  it("console_sends and console_delivery read one store's rows given its project, every store's without", async () => {
    const stores = ["larder", "o'scullery"];
    const from = { project: "console", machine: "deck", session: "console" };
    await OPS["messages.sync"](db, {
      entries: stores.map((to, i) => ({
        id: `cf-${i}`,
        from,
        to,
        text: "t",
        sentAt: T0,
        via: "console",
        console: { id: `cfc-${i}`, to, sentAt: T0, sig: "ab" },
      })),
    });
    for (const [i, project] of stores.entries())
      await OPS["mailbox.file"](db, {
        project,
        machine: "galley",
        entries: [{ id: `cf-${i}`, box: `${project}-cook`, verified: true }],
        now: T1,
      });
    const { createReader } = await import("../../types/hub-read.mjs");
    const reader = createReader((text) => db.query(text));
    const ours = (rows) => rows.filter((r) => stores.includes(r.project)).map((r) => r.project);
    for (const view of ["console_sends", "console_delivery"]) {
      for (const project of stores)
        expect((await reader[view]({ project })).map((r) => r.project)).toEqual([project]);
      expect(ours(await reader[view]())).toEqual(stores);
    }
    await db.query("set enable_seqscan = off");
    try {
      const plan = await db.query(
        "explain select * from fleet_read.console_delivery v where v.project = 'larder' order by v.seq",
      );
      expect(plan.map((r) => r["QUERY PLAN"]).join("\n")).toContain("messages_console_project");
    } finally {
      await db.query("reset enable_seqscan");
    }
  });

  it("adds nothing to public", async () => {
    const dir = testTempDir("hub-read-views-before-");
    const views = viewsFile();
    for (const f of migrationFiles())
      if (f.n !== views.n) copyFileSync(join(MIGRATIONS_DIR, f.file), join(dir, f.file));
    const before = await connect("pglite:");
    try {
      await migrate(before, { dir });
      expect(await relations(db, "public")).toEqual(await relations(before, "public"));
    } finally {
      await before.end();
    }
  });
});
