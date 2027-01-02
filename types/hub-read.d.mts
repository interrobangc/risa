// The hub's read views (RISA-1912), for a project's code that reads the hub as `fleet_read`:
// `import { createReader } from "<the link>/hub-read.mjs"`. One row type per view in the
// `fleet_read` schema (db/migrations/007-read-views.sql), each field typed as the column
// arrives through JSON (`row_to_json`): text and timestamps as strings, numerics and integers
// as numbers, booleans, the record columns (`record`, `fact`, `applied`) as objects whose
// inside isn't promised. A field is nullable where the column is. A view's columns only grow,
// at the end; a name or type never changes (loops/docs/hub.md, "Reading the hub").
//
// Style (loops/test-support/test-type-fields.mjs reads this file as text for the drift tests): exported
// interfaces and object type aliases only, one field per line, `}` alone on its line closing
// each, each `export function` on one line.

/** A JSON object written by a Risa release, its inside not part of the contract. */
export type JsonRecord = Record<string, unknown>;

/** A claim on a topic (`fleet_read.claims`). */
export interface ClaimRow {
  project: string;
  topic: string;
  machine: string;
  account: string | null;
  state: string; // "running" or "landed"
  at: string;
  renewed_at: string;
}

/** A message between projects (`fleet_read.messages`). */
export interface MessageRow {
  id: string;
  to_project: string;
  from_project: string | null;
  from_machine: string | null;
  from_session: string | null;
  to_address: string | null;
  text: string | null;
  sent_at: string;
  taken_at: string | null;
}

/** An open question marked as needing the user (`fleet_read.asks_needs_user`). */
export interface AsksNeedsUserRow {
  project: string;
  id: string;
  topic: string | null;
  session: string | null;
  text: string | null;
  options: unknown[] | null;
  recommended: string | null;
  blocks: string | null;
  card: boolean;
  asked_at: string | null;
  default_at: string | null;
  needs_user_at: string | null;
  machine: string;
  /** The options, by text, that need the user's own words with them; null: a report, or an older release's ask, which says nothing of it. */
  own_words: string[] | null;
}

/**
 * An open question or an open report (`fleet_read.asks_open`), unranked. `risa asks` also lists
 * questions already answered: those decided for the user, till dismissed, and late cards. They
 * aren't here.
 */
export interface AsksOpenRow {
  project: string;
  id: string;
  kind: string; // "question" or "report"
  topic: string | null;
  session: string | null;
  text: string | null;
  options: unknown[] | null;
  recommended: string | null; // the option's text
  blocks: string | null; // as the asker filed it; null: it said nothing, which Risa reads as "now"
  card: boolean;
  asked_at: string | null;
  default_at: string | null; // null too when not written as Risa writes it (UTC, Z)
  machine: string;
  /** The backlog session's: it needs the user "now", or can wait, "later"; null: not judged, or a report. It may change. */
  verdict: "now" | "later" | null;
  verdict_at: string | null; // when the verdict was given or last changed
  /** When a question nobody judged is to be shown anyway: its filing's own time when nobody was live to take it. Null once judged, and for a report. */
  show_at: string | null;
  /** The options, by text, that need the user's own words with them; null: a report, or an older release's ask, which says nothing of it. */
  own_words: string[] | null;
}

/** One open question of an `asks_ranked` row, in rank order. */
export interface RankedQuestion {
  id: string;
  text: string | null;
  urgency: string; // "now", "soon" or "no": how it is ranked, which may be above its `blocks`
  reasons: string[]; // why, as `risa asks` words them
  push: boolean; // to be pushed now, by the row's machine's facts
}

/**
 * A project's open questions, most urgent first, as MACHINE ranks them (`fleet_read.asks_ranked`):
 * what `risa asks --relay --json` answers there, some seconds old. No row means nobody can vouch for the project now: on its home machine run that
 * command; elsewhere it reads old files. Run it too when your own environment changes
 * RISA_ASK_IDLE_MIN, RISA_TENDER_MIN or RISA_COORDINATOR_MIN, as a row is made on the standard
 * times. An empty QUESTIONS means none is open.
 * For `push`, take the project's HOME row, whichever machine you run on. With none, push nothing and
 * say so in your log, unless this machine is the project's home (its digest names it, or it has no
 * digest): there the command may still say which to push. Either way claim each question first
 * (`risa --no-pin fleet push <project> <id>`) and push none without the claim given. One case needs no
 * claim: a project whose asks are still files on this machine (no `.on-hub` in its asks folder), and
 * only where this machine is its home, as above: another's checkout may hold old files too.
 * Take a row whose SEEN_AT is over 30 s old as no row, an empty list's too. The tender ranks at each
 * scan, every 5 s or a little more, and publishes a change at once, but facts that stay the same only
 * every 20 s, so a healthy row may be that old and a scan; a tender that hangs leaves its last row, push
 * marks and all, for up to a minute.
 */
export interface AsksRankedRow {
  project: string;
  machine: string;
  questions: RankedQuestion[];
  seen_at: string;
  home: boolean | null; // whether MACHINE is the project's home; null: no digest says, or two machines claim it
}

/**
 * A report message the tender holds now (`fleet_read.reports_held`), the coordinator's from
 * HAND_OVER_AT. A mailbox is one machine's: a reader that wants what `messages --held` shows keeps
 * the rows of its own MACHINE. ID (`m<n>`) is unique only with PROJECT and MACHINE. The hold is the
 * standard 30 minutes, whatever a machine's RISA_REPORT_MIN.
 * A machine that publishes no facts has no rows here.
 */
export interface ReportsHeldRow {
  project: string;
  id: string;
  sender: JsonRecord | null;
  sent_at: string;
  holder: string; // "tender"
  hand_over_at: string;
  machine: string;
}

/** A project's latest digest (`fleet_read.digests`). */
export interface DigestRow {
  project: string;
  machine: string | null;
  account: string | null;
  release: string | null;
  at: string;
  record: JsonRecord;
}

/** A machine's latest record (`fleet_read.machines`). */
export interface MachineRow {
  machine: string;
  at: string;
  record: JsonRecord;
}

/** An answer to an ask (`fleet_read.answers`). */
export interface AnswerRow {
  project: string;
  n: number;
  id: string | null;
  kind: string | null;
  reply: string | null;
  by_machine: string | null;
  by_project: string | null;
  by_session: string | null;
  asked_at: string | null;
  applied: JsonRecord | null;
  at: string;
}

/** A live session a machine's state tender published (`fleet_read.sessions`, unexpired). */
export interface SessionRow {
  machine: string;
  pid: number | null;
  account: string | null;
  project: string | null;
  name: string | null;
  kind: string | null;
  topic: string | null;
  dir: string | null;
  state: string | null;
  since: string | null;
  started_at: string | null;
  seen_at: string;
  fact: JsonRecord;
}

/** A session record a machine's state tender published, live, rotating or ended (`fleet_read.session_records`, unexpired; the fact holds no `command`). */
export interface SessionRecordRow {
  machine: string;
  project: string | null;
  name: string | null;
  role: string | null;
  model: string | null;
  ended: string | null;
  seen_at: string;
  fact: JsonRecord;
}

/** A job record a machine's state tender published (`fleet_read.jobs`, unexpired; no log text). */
export interface JobRow {
  machine: string;
  project: string | null;
  id: string | null;
  state: string | null;
  started: string | null;
  owner: string | null;
  label: string | null;
  seen_at: string;
  fact: JsonRecord;
}

/** An account a machine's state tender published (`fleet_read.accounts`, unexpired). */
export interface AccountRow {
  machine: string;
  name: string | null;
  fingerprint: string | null;
  logged_in: boolean | null;
  plan: string | null;
  headroom: number | null;
  stalled_until: string | null;
  read_at: string | null;
  sessions: number | null;
  seen_at: string;
  fact: JsonRecord;
}

/** A reply to the console (`fleet_read.console_replies`: rows to project `console`). */
export interface ConsoleReplyRow {
  id: string;
  seq: number;
  from_project: string | null;
  from_machine: string | null;
  from_session: string | null;
  in_reply_to: string | null;
  text: string | null;
  sent_at: string;
  record: JsonRecord;
}

/** A console message filed in a mailbox (`fleet_read.console_sends`), with its shown and done times. */
export interface ConsoleSendRow {
  id: string;
  seq: number;
  project: string;
  box: string;
  num: number | null;
  console_id: string | null;
  console_to: string | null;
  console_sent_at: string | null;
  text: string | null;
  sent_at: string;
  shown_at: string | null;
  done_at: string | null;
  dropped_at: string | null;
}

/**
 * Each console send's delivery state (`fleet_read.console_delivery`): box and num are null
 * until it is filed; state is dropped, else read, else delivered (taken), else queued.
 */
export interface ConsoleDeliveryRow {
  console_id: string | null;
  project: string;
  box: string | null;
  num: number | null;
  seq: number;
  sent_at: string;
  taken_at: string | null;
  shown_at: string | null;
  read_at: string | null;
  dropped_at: string | null;
  state: "queued" | "delivered" | "read" | "dropped";
}

/** A session's activity a machine's state tender published (`fleet_read.console_activity`, unexpired). */
export interface ConsoleActivityRow {
  machine: string;
  key: string; // "<project>/<name>"
  project: string | null;
  session: string | null;
  state: string | null;
  since: string | null;
  seen_at: string;
  fact: JsonRecord;
}

/** A live session's last turns a machine's state tender published (`fleet_read.session_tails`, unexpired). */
export interface SessionTailRow {
  machine: string;
  key: string; // "<project>/<name>"
  project: string | null;
  session: string | null;
  turns: unknown[];
  seen_at: string;
}

/** A live session in the session list (`fleet_read.session_list`, unexpired presence facts). */
export interface SessionListRow {
  machine: string;
  key: string; // "<project>/<name>"
  id: string | null; // "<machine>/<project>/<name>"
  project: string | null;
  session: string | null;
  run: string | null;
  tool: string | null;
  model: string | null;
  account: string | null;
  context: JsonRecord | null;
  store: string | null;
  presence: string | null;
  since: string | null;
  seen_at: string;
  /**
   * The full id of the model it runs on now (`claude-opus-5-6`, a Codex model's own), a switch made in the session
   * followed from its next answer on; null when not known: no answer yet, or a machine on an older release. `model` is
   * what it was started with, often an alias.
   */
  live_model: string | null;
}

/**
 * One turn of a session's run (`fleet_read.session_turns`, kept 30 days): SEQ the cursor, N the
 * turn's order within RUN (the tool's own session or thread id) from 0, TEXT at most 64 KB (cut
 * with a marker), AT the transcript's time. The reader's function reads every row; a console
 * paging one session queries `where project = … and session = … and seq > …` itself.
 */
export interface SessionTurnRow {
  seq: number;
  machine: string;
  project: string;
  session: string;
  run: string;
  n: number;
  role: "user" | "assistant";
  text: string;
  at: string | null;
  added_at: string;
}

/**
 * A Codex session's reply so far (`fleet_read.session_drafts`), one row per session while it
 * replies: N the turn number the finished item will take in RUN, TEXT at most 64 KB (cut with a
 * marker), UPDATED_AT when the hub last took it (about once a second; notifies channel `drafts`
 * with the project). Gone once turn N of RUN is in `session_turns`, or after a day unchanged;
 * never kept as history. Claude sessions have none.
 */
export interface SessionDraftRow {
  machine: string;
  project: string;
  session: string;
  run: string;
  n: number;
  text: string;
  updated_at: string;
}

/**
 * A phone chat message (`fleet_read.console_mail`), kept 90 days: state is queued, claimed (an agent took it),
 * rejected, refused, cancelled or expired, `reason` why for the last four; unanswered_at is set on a claimed one
 * that may not have been answered.
 */
export interface ConsoleMailRow {
  id: string;
  version: number | null;
  path: string | null;
  project: string;
  recipient: string | null;
  text: string | null;
  sent_at: string;
  state: string;
  reason: string | null;
  queued_at: string;
  ended_at: string | null;
  machine: string | null;
  session: string | null;
  run: string | null;
  conversation: string | null;
  claimed_at: string | null;
  seen_at: string | null;
  unanswered_at: string | null;
  /** How many pictures it was sent with. */
  pictures: number;
}

/** A project whose console messages go by phone chat's mailbox (`fleet_read.console_projects`). */
export interface ConsoleProjectRow {
  project: string;
  switched_at: string;
}

/** A machine's phone chat courier (`fleet_read.couriers`): its last beat, and the live sessions it told of. */
export interface CourierRow {
  machine: string;
  release: string | null;
  started_at: string | null;
  beat_at: string;
  door_at: string | null;
  key_print: string | null;
  runs: unknown[];
}

/**
 * One text of an agent's conversation as its machine's courier published it (`fleet_read.run_turns`, kept 30 days by
 * its own time), in projects of `console_projects` alone: notifies channel `run_turns` with the project. The reader's
 * function reads every row; a console paging one conversation queries `where conversation = … and seq > …` itself.
 * ENTRY is the program's id for the message, BLOCK the text's place in it. Two rows under one ENTRY and BLOCK are a
 * conflict: show both. A forked conversation's copied entries stand under the conversation that had them first.
 * RUN is the launch's id, where `session_turns` has the conversation there. ROLE `mail` is a phone message that
 * entered here, TEXT its ids joined by a comma; `unreadable` a line that couldn't be read and `uncaptured` a finished
 * answer that never reached the file, both with no TEXT. TEXT is at most 64 KB (cut with a marker).
 *
 * Which store to read, for each conversation one and never both: this one once its `run_logs` row has a
 * `caught_up_at`, else `session_turns`. But `session_turns` too while that row has a `closed_at` and `session_turns`
 * has a turn of the conversation (its `run`) with an `at` after it: someone resumed it by hand, outside Risa, and
 * only `session_turns` follows it until a run of Risa's holds it again. Switching a project off empties
 * `caught_up_at` of its conversations: each is read in `session_turns` until the project is on and its file is
 * read to the end again. A Codex conversation from before the project was last switched on stays there for good: its
 * file may lack what was said until then.
 */
export interface RunTurnRow {
  seq: number;
  project: string;
  session: string;
  conversation: string;
  machine: string;
  run: string;
  entry: string;
  block: number;
  role: "user" | "assistant" | "mail" | "unreadable" | "uncaptured";
  text: string | null;
  at: string | null;
  added_at: string;
}

/**
 * A conversation of `run_turns` (`fleet_read.run_logs`): CAUGHT_UP_AT is when all of it was first here, null
 * until then and again once its project was switched off; CLOSED_AT the file's last write once its run was over and all of it read, null while a run holds it;
 * PUBLISHED_AT the last time anything of it came. How far behind a live one is: `behindSince` in its courier's `runs`.
 */
export interface RunLogRow {
  conversation: string;
  project: string;
  session: string;
  machine: string;
  run: string;
  caught_up_at: string | null;
  closed_at: string | null;
  published_at: string;
}

/**
 * A file an agent sent the user with its program's send-a-file tool (`fleet_read.sent_files`), in projects of
 * `console_projects` alone, kept 30 days from AT, when it was sent: a new one notifies channel `run_turns` with the
 * project. ENTRY is the program's id for the message that sent it and N its place in that send, from 0. ENTRY matches no
 * row of `run_turns`: to place a file in its chat, go by CONVERSATION and AT, then ENTRY and N. NAME is its base name,
 * TYPE what its first bytes say it is, one of four picture types, else null (never the name's word for it), SIZE its
 * bytes, null when unknown, CAPTION what the agent wrote of it, the same on each file of one send.
 *
 * STATE `kept`: its bytes are in `sent_file_bytes`, exactly SIZE of them. Every other has none: `too-big`, over 10 MB;
 * `no-room`, the 500 MB for all files were full; `unreadable`, it was gone, changed or not a file when it was to be
 * copied; `expired`, over 14 days old; `lost`, the database crashed and its copy went.
 */
export interface SentFileRow {
  id: string;
  project: string;
  session: string;
  conversation: string;
  entry: string;
  n: number;
  at: string;
  machine: string;
  name: string;
  type: "image/png" | "image/jpeg" | "image/webp" | "image/gif" | null;
  size: number | null;
  caption: string | null;
  state: "kept" | "too-big" | "no-room" | "unreadable" | "expired" | "lost";
  added_at: string;
}

/**
 * A `kept` file's bytes (`fleet_read.sent_file_bytes`, a `bytea`), for 14 days from when it was sent. No reader function:
 * read one file, by its ID alone, in pieces of 1 MB, `substring(bytes from … for 1048576)`, as the role's 5-second limit
 * counts the sending of a statement's answer too. The pieces together are as long as its row's SIZE, or it has just gone.
 */
export interface SentFileBytesRow {
  id: string;
  bytes: string;
}

/**
 * One limit of one account on one machine (`fleet_read.provider_usage`), a row whether or not it was ever read. NAME:
 * `five_hour` and `weekly` of either provider, `weekly:fable` (Fable's own weekly limit) of Claude. ACCOUNT is the
 * name in the machine's config, `default` for the default folder where none is given, or the account's folder. An
 * account the config itself calls `default`, in another folder, goes by that folder here and by its name in
 * `accounts`: match the two by `login` and that view's `fingerprint`. Reading this never asks a provider anything.
 *
 * LOGIN is the login's fingerprint: rows with one `login`, on whichever machine, are one allowance. Null: not known.
 * Codex gives none, so its `login` is always null and a change of its login can't be seen.
 *
 * PERCENT, CHANGED_AT and READ_AT are null when no figure was ever read under this login, never 0 for that. PROBLEM
 * says why a figure is missing, or why the one here is no longer read; null: it is current. RESETS_AT is null when the
 * provider gave none; one that has passed means the figure is of a window that is over. CHANGED_AT is when the figure
 * last changed, READ_AT when it was last read, SEEN_AT when the machine last told of the limit.
 *
 * WINDOW_STARTED_AT (null with no reset): the reset less WINDOW_MINUTES, or the last early reset. BURN_PER_HOUR is
 * points of percent an hour since then, as of READ_AT; RUNS_OUT_AT when 100% is reached at that rate; LASTS whether
 * that isn't before the reset. All three are null with no figure or no reset, once the reset has passed, and until 2%
 * of the window had passed at READ_AT, when it is too early to tell; but at 100% LASTS is false however early.
 * RUNS_OUT_AT null beside a rate: nothing is used, so it never runs out, or not before the year 10000.
 */
export interface ProviderUsageRow {
  machine: string;
  provider: string;
  account: string;
  login: string | null;
  name: string;
  window_minutes: number;
  percent: number | null;
  resets_at: string | null;
  changed_at: string | null;
  read_at: string | null;
  problem: string | null;
  seen_at: string;
  window_started_at: string | null;
  burn_per_hour: number | null;
  runs_out_at: string | null;
  lasts: boolean | null;
}

/**
 * Every figure a limit had (`fleet_read.provider_usage_history`), one row each time it changed, in the order of SEQ,
 * kept 90 days after it was last read (READ_AT). LOGIN: whose it was, so a series ends where it changes; null as in
 * `ProviderUsageRow`. The reader's function reads every row; a page of one account queries with its own `where`.
 */
export interface ProviderUsageHistoryRow {
  seq: number;
  machine: string;
  provider: string;
  account: string;
  login: string | null;
  name: string;
  percent: number;
  resets_at: string | null;
  changed_at: string;
  read_at: string;
}

/**
 * Away mode, the fleet's one switch (`fleet_read.away_mode`): at most one row. No row means it was never set, which is
 * off. A null IS_ON means the row couldn't be made sense of: show "not known", never "off". Every write of it notifies
 * channel `away`, with `fleet`: read the view again then. `risa away --console` turns it on and off.
 */
export interface AwayModeRow {
  is_on: boolean | null;
  /** When it was turned on, or off; a change of its words alone keeps it. */
  since: string | null;
  /** When the row was last written: a signed request no later than this changes nothing. */
  at: string;
  why: string | null; // the user's words, where they were given
  set_by_machine: string | null;
  set_by_project: string | null; // null when the console set it, or a terminal outside a project
  set_by_session: string | null; // "console" when the console set it
  set_by_role: string | null;
  /** The session that accepts cards meanwhile, with its project; both null: cards wait for the user. */
  cards_project: string | null;
  cards_session: string | null;
}

/**
 * A notice for the user's phone (`fleet_read.phone_notices`), a question aside: every one not yet expired, sent and
 * claimed ones too, oldest first. To send: SENT_AT and FAILED_AT both null. Claim each before each try (`risa --no-pin
 * fleet push --notice <id>`), send none without the claim given, then mark it (`--sent`, or `--failed "<why>"` once you
 * give up). An alarm whose outage ended before it was sent isn't here, and has no `over`. A hub without the view answers
 * Postgres' undefined-table error (42P01): no notices.
 */
export interface PhoneNoticeRow {
  id: string;
  kind: "ping" | "alarm" | "over" | "usage"; // `over`: the outage its alarm told of ended
  project: string;
  session: string | null; // whose chat a tap opens, as `session_list` names it
  title: string;
  text: string;
  tag: string | null; // one per outage: an alarm and its `over` share it
  machine: string; // who filed it
  created_at: string;
  expires_at: string;
  claimed_by: string | null;
  claimed_at: string | null;
  sent_at: string | null; // a phone took it
  failed_at: string | null; // its sender gave up
}

/** Runs one statement with no parameters: the rows, as an array or as `{ rows }`. */
export type HubQuery = (text: string) => PromiseLike<readonly unknown[] | { rows: readonly unknown[] }>;

/** A filter for the reads that take one: only this project's (store's) rows. */
export interface ConsoleFilter {
  project?: string;
}

/** One function per view, each resolving to its rows in the view's key order. */
export interface HubReader {
  claims(): Promise<ClaimRow[]>;
  messages(): Promise<MessageRow[]>;
  digests(): Promise<DigestRow[]>;
  machines(): Promise<MachineRow[]>;
  answers(): Promise<AnswerRow[]>;
  sessions(): Promise<SessionRow[]>;
  session_records(): Promise<SessionRecordRow[]>;
  jobs(): Promise<JobRow[]>;
  accounts(): Promise<AccountRow[]>;
  console_replies(): Promise<ConsoleReplyRow[]>;
  console_sends(filter?: ConsoleFilter): Promise<ConsoleSendRow[]>;
  console_delivery(filter?: ConsoleFilter): Promise<ConsoleDeliveryRow[]>;
  console_activity(): Promise<ConsoleActivityRow[]>;
  asks_needs_user(): Promise<AsksNeedsUserRow[]>;
  asks_open(filter?: ConsoleFilter): Promise<AsksOpenRow[]>;
  asks_ranked(filter?: ConsoleFilter): Promise<AsksRankedRow[]>;
  reports_held(filter?: ConsoleFilter): Promise<ReportsHeldRow[]>;
  session_tails(): Promise<SessionTailRow[]>;
  session_turns(): Promise<SessionTurnRow[]>;
  session_drafts(): Promise<SessionDraftRow[]>;
  session_list(): Promise<SessionListRow[]>;
  console_mail(filter?: ConsoleFilter): Promise<ConsoleMailRow[]>;
  console_projects(): Promise<ConsoleProjectRow[]>;
  couriers(): Promise<CourierRow[]>;
  run_turns(filter?: ConsoleFilter): Promise<RunTurnRow[]>;
  run_logs(filter?: ConsoleFilter): Promise<RunLogRow[]>;
  sent_files(filter?: ConsoleFilter): Promise<SentFileRow[]>;
  provider_usage(): Promise<ProviderUsageRow[]>;
  provider_usage_history(): Promise<ProviderUsageHistoryRow[]>;
  away_mode(): Promise<AwayModeRow[]>;
  phone_notices(): Promise<PhoneNoticeRow[]>;
}

export function createReader(query: HubQuery): HubReader;
