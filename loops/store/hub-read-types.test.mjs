// The view row types and the typed reader (types/hub-read.mjs, types/hub-read.d.mts): on a
// PGlite database migrated from the release's own migrations, each reader function returns
// its view's seeded row, through PGlite's own `query` ({ rows }) and through a wrapper
// returning a plain array; and each row type declares exactly its view's columns.
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createReader } from "../../types/hub-read.mjs";
import { migrate } from "./hub-db.ts";
import { OPS } from "./hub-ops.ts";
import { reportWindowEnd } from "../attention/report-hold.ts";
import { publishFacts } from "../fleet/state-facts.ts";
import { declaredFields, fieldDrift } from "../test-support/test-type-fields.mjs";
import { envelope, png, sentFile, takeAsk } from "../messaging/console-fixture.ts";

const HUB_READ_TYPES = new URL("../../types/hub-read.d.mts", import.meta.url).pathname;
const T0 = "2026-12-01T09:00:00.000Z";
const T1 = "2026-12-01T09:05:00.000Z";

/** Each view's row type in hub-read.d.mts. */
const ROW_TYPES = {
  claims: "ClaimRow",
  messages: "MessageRow",
  digests: "DigestRow",
  machines: "MachineRow",
  answers: "AnswerRow",
  sessions: "SessionRow",
  session_records: "SessionRecordRow",
  jobs: "JobRow",
  accounts: "AccountRow",
  console_replies: "ConsoleReplyRow",
  console_sends: "ConsoleSendRow",
  console_delivery: "ConsoleDeliveryRow",
  console_activity: "ConsoleActivityRow",
  asks_needs_user: "AsksNeedsUserRow",
  asks_open: "AsksOpenRow",
  asks_ranked: "AsksRankedRow",
  reports_held: "ReportsHeldRow",
  session_tails: "SessionTailRow",
  session_turns: "SessionTurnRow",
  session_drafts: "SessionDraftRow",
  session_list: "SessionListRow",
  console_mail: "ConsoleMailRow",
  console_projects: "ConsoleProjectRow",
  couriers: "CourierRow",
  run_turns: "RunTurnRow",
  run_logs: "RunLogRow",
  sent_files: "SentFileRow",
  provider_usage: "ProviderUsageRow",
  provider_usage_history: "ProviderUsageHistoryRow",
  away_mode: "AwayModeRow",
  phone_notices: "PhoneNoticeRow",
};
/** And those no reader function gives. */
const VIEW_TYPES = { ...ROW_TYPES, sent_file_bytes: "SentFileBytesRow" };

const phone = envelope();
/** A published turn's time: the hub keeps one 30 days by its own clock. */
const BAKED = new Date().toISOString();
const digest = { v: 1, project: "bakery", machine: "galley", account: "crew", release: "0.6.8", at: T0 };
const machine = { v: 1, machine: "galley", release: "0.6.8" };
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
};
const account = {
  name: "crew",
  fingerprint: "0123456789abcdef",
  loggedIn: true,
  plan: "max",
  headroom: 42.5,
  stalledUntil: T1,
  readAt: T0,
  sessions: 1,
};
const reply = {
  id: "m-console-1",
  from: { project: "bakery", machine: "galley", session: "bakery-backlog" },
  to: "console",
  session: null,
  text: "the bread is out",
  sentAt: T1,
  inReplyTo: "c-ask-1",
};
const send = {
  id: "m-send-1",
  from: { project: "console", machine: "deck", session: "console" },
  to: "bakery",
  text: "preheat",
  sentAt: T0,
  via: "console",
  console: { id: "c-1", to: "bakery", sentAt: T0, sig: "ab" },
};
/** A report to the coordinator, sent far ahead so its hold never ends here. */
const heldReport = {
  id: "m-report-1",
  from: { project: "bakery", machine: "galley", session: "slice-ovens-1" },
  to: "bakery",
  text: "Report (fault) from slice-ovens-1: the oven door sticks",
  sentAt: "2999-01-01T09:00:00.000Z",
};
const presence = {
  id: "galley/bakery/bakery-backlog",
  project: "bakery",
  session: "bakery-backlog",
  run: "run-1",
  tool: "claude",
  model: "opus",
  account: "crew",
  context: { size: 1, limit: 2, hard: 3, over: false, note: null },
  store: "bakery",
  presence: "working",
  since: T1,
  liveModel: "claude-opus-5-6",
};
const sessionRecord = {
  project: "bakery",
  name: "bakery-backlog",
  role: "backlog",
  model: "opus",
  rotating: true,
  ended: T1,
  pending: null,
};
/** The two who must be live for a report to be held: their presence and session record facts. */
const holders = ["coordinator", "tender"].map((name) => ({
  key: `bakery/${name}`,
  presence: { ...presence, id: `galley/bakery/${name}`, session: name },
  record: { project: "bakery", name, kind: name, role: name, model: "opus", pending: null },
}));
const job = {
  project: "bakery",
  id: "j1",
  state: "done",
  started: T0,
  owner: "bakery-backlog",
  label: "slice check",
};
const activity = { project: "bakery", session: "bakery-backlog", state: "busy", since: T1, commands: 2 };

const tail = {
  project: "bakery",
  session: "bakery-backlog",
  turns: [{ role: "user", text: "preheat", at: T0 }],
};

/** What the machine's tender makes of the ask a1 of the store `bakery`. */
const ranking = {
  project: "bakery",
  questions: [{ id: "a1", urgency: "now", reasons: ["holds a slot"], push: true }],
};

const markedAsk = {
  kind: "question",
  askedAt: T0,
  topic: "ovens",
  session: "bakery-backlog",
  text: "bake it?",
  options: ["yes", "no"],
  ownWords: ["no"],
  recommended: "yes",
  blocks: "ovens",
  card: true,
  defaultAt: T1,
  needsUser: true,
  needsUserAt: T1,
};

const away = {
  on: true,
  since: T0,
  by: { machine: "galley", project: "bakery", session: "coordinator", role: "coordinator" },
  why: "gone to bed",
  cards: { project: "bakery", session: "taster" },
  at: T1,
};

/** Each view's seeded row, its timestamps as instants (`at`) compared after parsing. */
const EXPECTED = {
  claims: [
    {
      project: "bakery",
      topic: "ovens",
      machine: "galley",
      account: "crew",
      state: "running",
      at: T0,
      renewed_at: T0,
    },
  ],
  messages: [
    {
      id: "m-bakery-1",
      to_project: "bakery",
      from_project: "cellar",
      from_machine: "pantry",
      from_session: "cellar-backlog",
      to_address: "bakery",
      text: "the flour is in",
      sent_at: T0,
      taken_at: null,
    },
    {
      id: "m-console-1",
      to_project: "console",
      from_project: "bakery",
      from_machine: "galley",
      from_session: "bakery-backlog",
      to_address: "console",
      text: "the bread is out",
      sent_at: T1,
      taken_at: null,
    },
    {
      id: "m-report-1",
      to_project: "bakery",
      from_project: "bakery",
      from_machine: "galley",
      from_session: "slice-ovens-1",
      to_address: "bakery",
      text: heldReport.text,
      sent_at: heldReport.sentAt,
      taken_at: T1,
    },
    {
      id: "m-send-1",
      to_project: "bakery",
      from_project: "console",
      from_machine: "deck",
      from_session: "console",
      to_address: "bakery",
      text: "preheat",
      sent_at: T0,
      taken_at: T1,
    },
  ],
  digests: [
    { project: "bakery", machine: "galley", account: "crew", release: "0.6.8", at: T0, record: digest },
  ],
  machines: [{ machine: "galley", at: T1, record: machine }],
  answers: [
    {
      project: "bakery",
      n: 1,
      id: "ask-3",
      kind: "answer",
      reply: "yes, bake it",
      by_machine: "galley",
      by_project: "bakery",
      by_session: "bakery-backlog",
      asked_at: T0,
      applied: { at: T1, ok: true, line: "applied" },
      at: T1,
    },
  ],
  sessions: [
    {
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
      seen_at: "seen",
      fact: session,
    },
  ],
  session_records: [
    {
      machine: "galley",
      project: "bakery",
      name: "bakery-backlog",
      role: "backlog",
      model: "opus",
      ended: T1,
      seen_at: "seen",
      fact: sessionRecord,
    },
    ...holders.map(({ record }) => ({
      machine: "galley",
      project: "bakery",
      name: record.name,
      role: record.role,
      model: "opus",
      ended: null,
      seen_at: "seen",
      fact: record,
    })),
  ],
  jobs: [
    {
      machine: "galley",
      project: "bakery",
      id: "j1",
      state: "done",
      started: T0,
      owner: "bakery-backlog",
      label: "slice check",
      seen_at: "seen",
      fact: job,
    },
  ],
  accounts: [
    {
      machine: "galley",
      name: "crew",
      fingerprint: "0123456789abcdef",
      logged_in: true,
      plan: "max",
      headroom: 42.5,
      stalled_until: T1,
      read_at: T0,
      sessions: 1,
      seen_at: "seen",
      fact: account,
    },
  ],
  console_replies: [
    {
      id: "m-console-1",
      seq: 2,
      from_project: "bakery",
      from_machine: "galley",
      from_session: "bakery-backlog",
      in_reply_to: "c-ask-1",
      text: "the bread is out",
      sent_at: T1,
      record: reply,
    },
  ],
  asks_needs_user: [
    {
      project: "bakery",
      id: "a1",
      topic: "ovens",
      session: "bakery-backlog",
      text: "bake it?",
      options: ["yes", "no"],
      recommended: "yes",
      blocks: "ovens",
      card: true,
      asked_at: T0,
      default_at: T1,
      needs_user_at: T1,
      machine: "galley",
      own_words: ["no"],
    },
  ],
  asks_open: [
    {
      project: "bakery",
      id: "a1",
      kind: "question",
      topic: "ovens",
      session: "bakery-backlog",
      text: "bake it?",
      options: ["yes", "no"],
      recommended: "yes",
      blocks: "ovens",
      card: true,
      asked_at: T0,
      default_at: T1,
      machine: "galley",
      verdict: null,
      verdict_at: null,
      show_at: T0,
      own_words: ["no"],
    },
  ],
  asks_ranked: [
    {
      project: "bakery",
      machine: "galley",
      questions: [{ ...ranking.questions[0], text: "bake it?" }],
      seen_at: "seen",
      home: true,
    },
  ],
  reports_held: [
    {
      project: "bakery",
      id: "m2",
      sender: heldReport.from,
      sent_at: heldReport.sentAt,
      holder: "tender",
      hand_over_at: new Date(reportWindowEnd(heldReport)).toISOString(),
      machine: "galley",
    },
  ],
  console_sends: [
    {
      id: "m-send-1",
      seq: 3,
      project: "bakery",
      box: "",
      num: 1,
      console_id: "c-1",
      console_to: "bakery",
      console_sent_at: T0,
      text: "preheat",
      sent_at: T0,
      shown_at: null,
      done_at: null,
      dropped_at: null,
    },
  ],
  console_delivery: [
    {
      console_id: "c-1",
      project: "bakery",
      box: "",
      num: 1,
      seq: 3,
      sent_at: T0,
      taken_at: T1,
      shown_at: null,
      read_at: null,
      dropped_at: null,
      state: "delivered",
    },
  ],
  console_activity: [
    {
      machine: "galley",
      key: "bakery/bakery-backlog",
      project: "bakery",
      session: "bakery-backlog",
      state: "busy",
      since: T1,
      seen_at: "seen",
      fact: activity,
    },
  ],
  session_tails: [{ machine: "galley", key: "bakery/bakery-backlog", ...tail, seen_at: "seen" }],
  session_list: [
    {
      machine: "galley",
      key: "bakery/bakery-backlog",
      id: "galley/bakery/bakery-backlog",
      project: "bakery",
      session: "bakery-backlog",
      run: "run-1",
      tool: "claude",
      model: "opus",
      account: "crew",
      context: { size: 1, limit: 2, hard: 3, over: false, note: null },
      store: "bakery",
      presence: "working",
      since: T1,
      seen_at: "seen",
      live_model: "claude-opus-5-6",
    },
    ...holders.map(({ key, presence: { liveModel, ...fact } }) => ({
      machine: "galley",
      key,
      ...fact,
      seen_at: "seen",
      live_model: liveModel,
    })),
  ],
  session_turns: [
    {
      seq: 1,
      machine: "galley",
      project: "bakery",
      session: "bakery-backlog",
      run: "run-1",
      n: 0,
      role: "user",
      text: "bake it",
      at: T0,
      added_at: T1,
    },
  ],
  session_drafts: [
    {
      machine: "galley",
      project: "bakery",
      session: "bakery-backlog",
      run: "run-1",
      n: 1,
      text: "the oven is",
      updated_at: T1,
    },
  ],
  console_mail: [
    {
      id: phone.id,
      version: phone.version,
      path: phone.path,
      project: "bakery",
      recipient: "scout",
      text: "is the oven hot?",
      sent_at: phone.sentAt,
      state: "claimed",
      reason: null,
      queued_at: "set",
      ended_at: null,
      machine: "galley",
      session: "scout",
      run: "run-1",
      conversation: "talk-1",
      claimed_at: "set",
      seen_at: null,
      unanswered_at: "set",
      pictures: 0,
    },
  ],
  console_projects: [{ project: "bakery", switched_at: "set" }],
  couriers: [
    {
      machine: "galley",
      release: "0.6.8",
      started_at: T0,
      beat_at: "set",
      door_at: "set",
      key_print: "ab12",
      runs: [],
    },
  ],
  run_turns: [
    {
      seq: 1,
      project: "bakery",
      session: "scout",
      conversation: "talk-1",
      machine: "galley",
      run: "run-1",
      entry: "entry-1",
      block: 0,
      role: "assistant",
      text: "it is hot",
      at: BAKED,
      added_at: expect.any(String),
    },
  ],
  run_logs: [
    {
      conversation: "talk-1",
      project: "bakery",
      session: "scout",
      machine: "galley",
      run: "run-1",
      caught_up_at: "set",
      closed_at: null,
      published_at: "set",
    },
  ],
  sent_files: [
    {
      id: expect.stringMatching(/^[0-9a-f]{32}$/),
      project: "bakery",
      session: "scout",
      conversation: "talk-1",
      entry: "entry-2",
      n: 0,
      at: expect.any(String),
      machine: "galley",
      name: "loaf.png",
      type: null,
      size: png().length,
      caption: "the loaf",
      state: "unreadable",
      added_at: expect.any(String),
    },
  ],
  // Read at T1, its reset long past: a figure of a window that is over has no rate.
  provider_usage: [
    {
      machine: "galley",
      provider: "claude",
      account: "crew",
      login: "0123456789abcdef",
      name: "five_hour",
      window_minutes: 300,
      percent: 12.5,
      resets_at: T1,
      changed_at: T0,
      read_at: T1,
      problem: null,
      seen_at: "seen",
      window_started_at: "2026-12-01T04:05:00.000Z",
      burn_per_hour: null,
      runs_out_at: null,
      lasts: null,
    },
  ],
  provider_usage_history: [
    {
      seq: 1,
      machine: "galley",
      provider: "claude",
      account: "crew",
      login: "0123456789abcdef",
      name: "five_hour",
      percent: 12.5,
      resets_at: T1,
      changed_at: T0,
      read_at: T1,
    },
  ],
  phone_notices: [
    {
      id: "p-1",
      kind: "ping",
      project: "bakery",
      session: "slice-ovens-1",
      title: "ovens",
      text: "the bread is out",
      tag: null,
      machine: "galley",
      created_at: BAKED,
      expires_at: new Date(Date.parse(BAKED) + 3_600_000).toISOString(),
      claimed_by: null,
      claimed_at: null,
      sent_at: null,
      failed_at: null,
    },
  ],
  away_mode: [
    {
      is_on: true,
      since: T0,
      at: T1,
      why: "gone to bed",
      set_by_machine: "galley",
      set_by_project: "bakery",
      set_by_session: "coordinator",
      set_by_role: "coordinator",
      cards_project: "bakery",
      cards_session: "taster",
    },
  ],
};

/** The timestamp columns, a string through JSON, normalized to ISO; `seen_at` (set by the tender's clock) only checked as a timestamp. */
const TIMES = [
  "started_at",
  "at",
  "renewed_at",
  "sent_at",
  "taken_at",
  "asked_at",
  "default_at",
  "show_at",
  "needs_user_at",
  "hand_over_at",
  "console_sent_at",
  "added_at",
  "updated_at",
  "resets_at",
  "changed_at",
  "read_at",
  "window_started_at",
  "since",
  "created_at",
  "expires_at",
];
/** Phone chat's times, by the hub's own clock: only checked as timestamps. */
const SET = [
  "queued_at",
  "claimed_at",
  "unanswered_at",
  "switched_at",
  "beat_at",
  "door_at",
  "caught_up_at",
  "published_at",
];
const normal = (/** @type {any} */ row) => {
  const out = { ...row };
  for (const k of SET) if (out[k] && !Number.isNaN(Date.parse(out[k]))) out[k] = "set";
  for (const k of TIMES) if (typeof out[k] === "string") out[k] = new Date(out[k]).toISOString();
  if (out.seen_at) out.seen_at = Number.isNaN(Date.parse(out.seen_at)) ? out.seen_at : "seen";
  return out;
};

describe("the hub read types and reader", () => {
  /** @type {any} */
  let pg;
  beforeAll(async () => {
    pg = await PGlite.create();
    const face = (/** @type {any} */ s) => ({
      query: async (/** @type {string} */ text, params = []) => (await s.query(text, params)).rows,
      exec: async (/** @type {string} */ script) => void (await s.exec(script)),
    });
    const db = {
      ...face(pg),
      tx: (/** @type {any} */ fn) => pg.transaction((/** @type {any} */ t) => fn(face(t))),
    };
    await migrate(db);
    await OPS["claims.edit"](db, {
      project: "bakery",
      edit: "claim",
      args: { topic: "ovens", machine: "galley", account: "crew", at: T0 },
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
        reply,
        send,
        heldReport,
      ],
    });
    await OPS["mailbox.file"](db, {
      project: "bakery",
      machine: "galley",
      entries: [
        { id: "m-send-1", box: "", verified: true },
        { id: "m-report-1", box: "", verified: true },
      ],
      now: T1,
    });
    await OPS["records.put"](db, { kind: "digest", key: "bakery", record: digest, at: T0 });
    await OPS["records.put"](db, { kind: "machine", key: "galley", record: machine, at: T1 });
    await OPS["phone.file"](db, {
      id: "p-1",
      kind: "ping",
      project: "bakery",
      session: "slice-ovens-1",
      title: "ovens",
      text: "the bread is out",
      said: "ping me when the bread is out",
      machine: "galley",
      createdAt: BAKED,
    });
    await OPS["records.put"](db, { kind: "away-mode", key: "fleet", record: away, at: T1 });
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
    await OPS["answers.applied"](db, {
      project: "bakery",
      marks: [{ n, at: T1, ok: true, line: "applied" }],
    });
    await OPS["asks.create"](db, { project: "bakery", machine: "galley", ask: markedAsk });
    await publishFacts(db, {
      machine: "galley",
      facts: [
        { kind: "session", key: "4242", fact: session },
        { kind: "account", key: "crew", fact: account },
        { kind: "session-record", key: "bakery/bakery-backlog", fact: sessionRecord },
        { kind: "job", key: "bakery/j1", fact: job },
        { kind: "activity", key: "bakery/bakery-backlog", fact: activity },
        { kind: "tail", key: "bakery/bakery-backlog", fact: tail },
        { kind: "asks-ranked", key: "bakery-repo", fact: ranking },
        { kind: "presence", key: "bakery/bakery-backlog", fact: presence },
        ...holders.flatMap(({ key, presence: fact, record }) => [
          { kind: "presence", key, fact },
          { kind: "session-record", key, fact: record },
        ]),
      ],
      ttlSec: 3600,
    });
    await OPS["turns.append"](db, {
      machine: "galley",
      turns: [
        {
          project: "bakery",
          session: "bakery-backlog",
          run: "run-1",
          n: 0,
          role: "user",
          text: "bake it",
          at: T0,
        },
      ],
      now: T1,
    });
    await OPS["console.switch"](db, { project: "bakery" });
    await OPS["console.send"](db, phone);
    await OPS["console.take"](db, takeAsk("bakery", { conversation: "talk-1" }));
    await OPS["console.unanswered"](db, { ids: [phone.id], machine: "galley" });
    await OPS["courier.beat"](db, {
      machine: "galley",
      release: "0.6.8",
      startedAt: T0,
      doorAt: T1,
      keyPrint: "ab12",
      runs: [],
    });
    await OPS["run_turns.append"](db, {
      project: "bakery",
      name: "scout",
      machine: "galley",
      run: "run-1",
      conversation: "talk-1",
      from: 0,
      to: 40,
      end: true,
      entries: [{ entry: "entry-1", block: 0, role: "assistant", text: "it is hot", at: BAKED }],
    });
    await OPS["files.put"](
      db,
      // With no copy: the bakery's release here is one that would dump it.
      sentFile("bakery", png(), {
        conversation: "talk-1",
        entry: "entry-2",
        caption: "the loaf",
        state: "unreadable",
        data: null,
      }),
    );
    await OPS["provider_usage.put"](db, {
      machine: "galley",
      accounts: [
        {
          provider: "claude",
          account: "crew",
          login: account.fingerprint,
          limits: [
            {
              name: "five_hour",
              minutes: 300,
              problem: null,
              figure: { percent: 12.5, resetsAt: T1, changedAt: T0, readAt: T1 },
            },
          ],
        },
      ],
      now: T1,
    });
    await OPS["turns.draft"](db, {
      machine: "galley",
      project: "bakery",
      session: "bakery-backlog",
      run: "run-1",
      n: 1,
      text: "the oven is",
      now: T1,
    });
  });
  afterAll(async () => {
    await pg?.close();
  });

  const queries = {
    "PGlite's query ({ rows })": () => (/** @type {string} */ text) => pg.query(text),
    "a wrapper returning an array": () => async (/** @type {string} */ text) => (await pg.query(text)).rows,
  };

  for (const [how, make] of Object.entries(queries))
    it(`each reader function returns its view's rows, through ${how}`, async () => {
      const reader = createReader(make());
      expect(Object.keys(reader).sort()).toEqual(Object.keys(ROW_TYPES).sort());
      for (const view of Object.keys(ROW_TYPES)) {
        const rows = await reader[view]();
        expect(rows.map(normal), view).toEqual(EXPECTED[view]);
      }
    });

  it("each row type declares exactly its view's columns", async () => {
    const types = declaredFields(HUB_READ_TYPES);
    const { rows } = await pg.query(
      `select table_name, column_name from information_schema.columns
       where table_schema = 'fleet_read' order by table_name, ordinal_position`,
    );
    /** @type {Record<string, string[]>} */
    const columns = {};
    for (const r of rows) (columns[r.table_name] ??= []).push(r.column_name);
    expect(Object.keys(columns).sort()).toEqual(Object.keys(VIEW_TYPES).sort());
    const drift = Object.entries(VIEW_TYPES).flatMap(([view, type]) =>
      types[type]
        ? fieldDrift(
            `${view} (${type})`,
            types[type],
            Object.fromEntries(columns[view].map((c) => [c, null])),
          )
        : [`${view}: no type ${type}`],
    );
    expect(drift).toEqual([]);
  });
});
