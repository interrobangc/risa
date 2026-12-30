// The agents' conversations on the hub, as each machine's courier publishes them (realtime-chat-turns-2, RISA-5549):
// the run_turns.* operations, which the store serves from messaging's door over db/migrations/NNN-run-turns.sql. The
// one writer of run_turns and run_logs, but for hub-console.ts and hub-turns.ts, which empty a caught_up_at.
//
// - run_turns.append({ project, name, machine, run, conversation, from, to, end, closedAt?, entries }): what was read
//   of the conversation's file from byte FROM to TO, in one transaction. Another name's conversation is refused with
//   its owner. Where the hub isn't at FROM, nothing is stored and the answer is `{ position }`, where it is. Else
//   each entry goes in once, the messages a `mail` entry names are marked seen where its token claimed them, and the
//   position is TO, which may be lower: a file that shrank is read again. END says TO is the file's end; only then
//   is the conversation caught up (never, where its file may be REMADE and it began before the project was last switched
//   on), and closed (CLOSEDAT: its run is over) or open again (none). A PROJECT that isn't switched on to
//   phone chat is refused as `off`, nothing stored.
// - run_turns.positions({ conversations }): of each that is a name's there, whose, how far it is stored, and by which
//   run's file.
//
// It notifies the channel `run_turns` with the project when a row came or the conversation was caught up, closed or
// opened again. Both answer HubOld below the migration.
import { createHash } from "node:crypto";
import { HubOld, schemaOf } from "../store/hub-db.ts";
import type { Db, Tx } from "../store/hub-db.ts";
import { markSeen, need, ownerOf } from "./hub-console.ts";
import type { Owner } from "./hub-console.ts";
import { KEEP_DAYS, judgeConversation, keepBefore, runTurnsSchema, storedText } from "./hub-turns.ts";

export { runTurnsSchema };

/** Days a conversation's position is kept after its last append: far past its last turn. */
const LOG_DAYS = 90;

const TEXT_ROLES = ["user", "assistant", "mail"] as const;
const BARE_ROLES = ["unreadable", "uncaptured"] as const;
export type RunTurnRole = (typeof TEXT_ROLES)[number] | (typeof BARE_ROLES)[number];

/** One text of a conversation. A `mail` entry's TEXT is its messages' ids, joined by a comma, and TOKEN their take's. */
export type RunTurnEntry = {
  entry: string;
  block: number;
  role: RunTurnRole;
  text: string | null;
  at: string | null;
  token?: string;
};
export type AppendAsk = {
  project: string;
  name: string;
  machine: string;
  run: string;
  conversation: string;
  from: number;
  to: number;
  end: boolean;
  closedAt?: string | null;
  entries: RunTurnEntry[];
  /** The file may have been made anew, or have lost a message: it proves nothing of what was said before the project was last switched on. */
  remade?: boolean;
  /** They are of another file of RUN's than the one the position is in: that stays the launch's it was. */
  beside?: boolean;
};
/** ADDED is there only when the append was made. */
export type AppendAnswer =
  { position: number; added?: number } | { refused: "conversation"; owner: Owner } | { refused: "off" };
/** RUN: the launch whose file POSITION is of; null: nothing is stored. */
export type LogPosition = {
  position: number;
  run: string | null;
  caughtUp: boolean;
  closed: boolean;
  owner: Owner;
};

async function needRunTurns(db: Tx) {
  const [schema, lowest] = [await schemaOf(db), runTurnsSchema()];
  if (schema < lowest) throw new HubOld(schema, lowest);
}

const isOffset = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
const isTime = (v: unknown) => typeof v === "string" && !Number.isNaN(Date.parse(v));

/** E, checked, as its row holds it. */
function rowOf(e: any, ord: number) {
  const op = "run_turns.append";
  need(op, e, "entry", "role");
  if (!isOffset(e.block)) throw new Error(`${op}: an entry needs a block from 0`);
  const bare = (BARE_ROLES as readonly string[]).includes(e.role);
  if (!bare && !(TEXT_ROLES as readonly string[]).includes(e.role))
    throw new Error(`${op}: no role ${e.role}`);
  if (!bare && typeof e.text !== "string") throw new Error(`${op}: an entry of ${e.role} needs its text`);
  if (e.at != null && !isTime(e.at)) throw new Error(`${op}: an entry's at is not a time`);
  const text: string = bare ? "" : e.text.replaceAll("\u0000", "");
  return {
    ord,
    entry: e.entry,
    block: e.block,
    role: e.role,
    text: bare ? null : storedText(text),
    // Of the whole text: two long ones may be alike as far as they are stored.
    text_hash: createHash("sha256").update(text).digest("hex"),
    at: e.at == null ? null : new Date(e.at).toISOString(),
  };
}

/** What is past its days, gone; a row another append holds is left to it. */
async function trim(t: Tx) {
  await t.query(
    `delete from run_turns where seq in (select seq from run_turns
       where coalesce(at, added_at) < now() - make_interval(days => $1) for update skip locked)`,
    [KEEP_DAYS],
  );
  await t.query(
    `delete from run_logs where conversation in (select conversation from run_logs
       where published_at < now() - make_interval(days => $1) for update skip locked)`,
    [LOG_DAYS],
  );
}

/**
 * Whether CONVERSATION of PROJECT's began before the project was last switched on: what was said until then may be in
 * session_turns alone.
 */
async function beganBefore(t: Tx, conversation: string, project: string): Promise<boolean> {
  const [r] = await t.query(
    `select exists (select 1 from console_conversations c where c.conversation = $1 and c.bound_at < p.switched_at)
       or exists (select 1 from session_turns s where s.project = $2 and s.run = $1 and s.at < p.switched_at)
       or exists (select 1 from run_turns r where r.conversation = $1 and r.at < p.switched_at) as yes
     from console_projects p where p.project = $2`,
    [conversation, project],
  );
  if (r.yes) await keepBefore(t, conversation, project);
  return r.yes;
}

async function append(db: Db, a: AppendAsk): Promise<AppendAnswer> {
  need("run_turns.append", a, "project", "name", "machine", "run", "conversation");
  if (!isOffset(a.from) || !isOffset(a.to)) throw new Error("run_turns.append: from and to are byte offsets");
  if (a.closedAt != null && !isTime(a.closedAt)) throw new Error("run_turns.append: closedAt is not a time");
  if (!Array.isArray(a.entries)) throw new Error("run_turns.append: entries is not a list");
  const { entries } = a;
  const rows = entries.map(rowOf);
  await needRunTurns(db);
  return db.tx(async (t) => {
    const [on] = await t.query("select 1 from console_projects where project = $1", [a.project]);
    if (!on) return { refused: "off" as const };
    const owner = await ownerOf(t, a, a.conversation);
    if (owner.project !== a.project || owner.name !== a.name)
      return { refused: "conversation" as const, owner };
    if (a.end && a.remade) await judgeConversation(t, a.conversation);
    await t.query(
      `insert into run_logs (conversation, project, session, machine, run) values ($1, $2, $3, $4, $5)
       on conflict (conversation) do nothing`,
      [a.conversation, a.project, a.name, a.machine, a.run],
    );
    // A second writer waits here, then finds the position moved.
    const [log] = await t.query("select position from run_logs where conversation = $1 for update", [
      a.conversation,
    ]);
    const position = Number(log.position);
    if (position !== a.from) return { position };
    const added = rows.length
      ? await t.query(
          `insert into run_turns (project, session, conversation, machine, run, entry, block, role, text, text_hash, at)
           select $2, $3, $4, $5, $6, e.entry, e.block, e.role, e.text, e.text_hash, e.at
           from jsonb_to_recordset($1::text::jsonb) as e(ord int, entry text, block int, role text, text text,
             text_hash text, at timestamptz)
           where e.at is null or e.at >= now() - make_interval(days => $7)
           order by e.ord
           on conflict (project, session, entry, block, text_hash) do nothing returning seq`,
          [JSON.stringify(rows), a.project, a.name, a.conversation, a.machine, a.run, KEEP_DAYS],
        )
      : [];
    for (const e of entries)
      if (e.role === "mail" && e.token) await markSeen(t, String(e.text).split(","), e.token);
    const before = !!a.end && !!a.remade && (await beganBefore(t, a.conversation, a.project));
    const [moved] = await t.query(
      `update run_logs l set position = $2, machine = $3, published_at = now(),
         run = case when $7::boolean then l.run else $4 end,
         caught_up_at = case when $8::boolean then null when $5::boolean then coalesce(l.caught_up_at, now()) else l.caught_up_at end,
         closed_at = case when $5::boolean then $6::timestamptz else l.closed_at end
       from (select caught_up_at, closed_at from run_logs where conversation = $1) was
       where l.conversation = $1
       returning (l.caught_up_at, l.closed_at) is distinct from (was.caught_up_at, was.closed_at) as turned`,
      [a.conversation, a.to, a.machine, a.run, !!a.end, a.closedAt ?? null, !!a.beside, before],
    );
    if (added.length || moved.turned) await t.query("select pg_notify('run_turns', $1)", [a.project]);
    await trim(t);
    return { position: a.to, added: added.length };
  });
}

async function positions(db: Db, a: any): Promise<Record<string, LogPosition>> {
  const asked = a?.conversations;
  if (!Array.isArray(asked)) throw new Error("run_turns.positions: conversations is not a list");
  await needRunTurns(db);
  const rows = await db.query(
    `select c.conversation, c.project, c.name, coalesce(l.position, 0) as position, l.run,
       l.caught_up_at is not null as caught_up, l.closed_at is not null as closed
     from console_conversations c left join run_logs l using (conversation)
     where c.conversation in (select jsonb_array_elements_text($1::text::jsonb))`,
    [JSON.stringify(asked)],
  );
  return Object.fromEntries(
    rows.map((r) => [
      r.conversation,
      {
        position: Number(r.position),
        run: r.run,
        caughtUp: r.caught_up,
        closed: r.closed,
        owner: { project: r.project, name: r.name },
      },
    ]),
  );
}

/** The published conversations' operations, by name (the store's OPS): async (db, args) → a JSON value. */
export const runTurnsOps = {
  "run_turns.append": append,
  "run_turns.positions": positions,
};
