// The files agents sent the user, on the hub (files-in-chat, RISA-6387): the files.* operations, which the store serves
// from messaging's door over db/migrations/NNN-sent-files.sql, and their limits. The one writer of sent_files and
// sent_file_bytes.
//
// - files.put({ project, name, machine, conversation, entry, n, at, file, size, caption, state, data }): file N of the
//   send ENTRY at the time AT in NAME's CONVERSATION. DATA is its base64, given only with a null STATE, which asks for a
//   copy; else STATE is `too-big` or `unreadable`. One transaction. The answer:
//   - { state }, the row's, stored now or before: a second put changes nothing. A copy that finds no room is `no-room`.
//     Over BYTES_DAYS from AT no copy is stored: the row reads `expired`.
//   - { refused }, for good: `off`, the project isn't switched on to phone chat; `conversation`, it is another name's;
//     `before`, it was sent before this hub had the migration; `old`, over KEEP_DAYS ago.
//   - { wait }, why no copy may be stored yet: a release that would dump it is in use.
// - files.expire(): the copies past BYTES_DAYS or with no row, and the rows past KEEP_DAYS, gone: how many copies went.
// - files.stale(): how many copies that would be.
//
// A new row notifies the channel `run_turns` with its project. All answer HubOld below the migration.
import { HubOld, migrationFiles, schemaOf } from "../store/hub-db.ts";
import type { Db, Tx } from "../store/hub-db.ts";
import { need, ownerOf } from "./hub-console.ts";
import { PICTURES_SINCE, hashOf, olderRelease, pictureTypeOf } from "./hub-pictures.ts";
import type { Bytes } from "./hub-pictures.ts";
import { KEEP_DAYS, storedText } from "./hub-turns.ts";

/** The most bytes one file has, and all the copies on the hub together. */
export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_ALL_BYTES = 500 * 1024 * 1024;
/** Days a copy is kept after its file was sent (the views say so too). */
export const BYTES_DAYS = 14;
const NAME_CHARS = 255;

/** A file that has no copy to give, and why. */
export type NoCopy = "too-big" | "unreadable";
export type SentFileAsk = {
  project: string;
  name: string;
  machine: string;
  conversation: string;
  entry: string;
  n: number;
  at: string;
  file: string;
  size: number | null;
  caption: string | null;
  state: NoCopy | null;
  data?: string | null;
};
export type PutAnswer =
  | { state: "kept" | "too-big" | "no-room" | "unreadable" }
  | { refused: "off" | "conversation" | "before" | "old" }
  | { wait: string };

/** The id of file N of the send ENTRY of PROJECT's NAME: the same wherever and however often it is met. */
export const sentFileId = ({
  project,
  name,
  entry,
  n,
}: Pick<SentFileAsk, "project" | "name" | "entry" | "n">) =>
  hashOf(JSON.stringify([project, name, entry, n])).slice(0, 32);

const migration = () => migrationFiles().find((f) => f.name === "sent-files")?.n ?? Infinity;

async function needSentFiles(db: Tx) {
  const [schema, lowest] = [await schemaOf(db), migration()];
  if (schema < lowest) throw new HubOld(schema, lowest);
}

/** FILE's base name as it is stored. */
function nameOf(file: string): string {
  const base = (file.split("/").at(-1) ?? "").replace(/\p{Cc}/gu, "");
  return [...base].slice(0, NAME_CHARS).join("") || "file";
}

const isCount = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;

/** A, checked, and its bytes, null where none came. */
function checked(a: any): { ask: SentFileAsk; bytes: Bytes | null } {
  const op = "files.put";
  need(op, a, "project", "name", "machine", "conversation", "entry", "at", "file");
  if (!isCount(a.n)) throw new Error(`${op}: n is not a place from 0`);
  if (Number.isNaN(Date.parse(a.at))) throw new Error(`${op}: at is not a time`);
  if (a.size != null && !isCount(a.size)) throw new Error(`${op}: size is not a number of bytes`);
  if (a.state != null && !["too-big", "unreadable"].includes(a.state))
    throw new Error(`${op}: no state ${a.state}`);
  if (a.data != null && (a.state != null || typeof a.data !== "string"))
    throw new Error(`${op}: data is a base64 text, of a file with no state`);
  return { ask: a, bytes: a.data == null ? null : Buffer.from(a.data, "base64") };
}

/** One put or clean-up at a time, until T ends: each judges what all the copies take, or changes it. */
const lockCopies = (t: Tx) => t.query("select pg_advisory_xact_lock(6387)");

/** The copies that may go. */
const STALE = `from sent_file_bytes b where not exists (
  select 1 from sent_files f where f.id = b.id and f.at >= now() - make_interval(days => $1))`;

/** Drops what is past its days, under lockCopies: how many copies. */
async function dropStale(t: Tx): Promise<number> {
  const gone = await t.query(`delete ${STALE} returning b.id`, [BYTES_DAYS]);
  await t.query("delete from sent_files where at < now() - make_interval(days => $1)", [KEEP_DAYS]);
  return gone.length;
}

async function put(db: Db, a: unknown): Promise<PutAnswer> {
  const { ask, bytes } = checked(a);
  await needSentFiles(db);
  const id = sentFileId(ask);
  return db.tx(async (t): Promise<PutAnswer> => {
    const [on] = await t.query("select 1 from console_projects where project = $1", [ask.project]);
    if (!on) return { refused: "off" };
    const owner = await ownerOf(t, ask, ask.conversation);
    if (owner.project !== ask.project || owner.name !== ask.name) return { refused: "conversation" };
    const [there] = await t.query("select state from sent_files where id = $1", [id]);
    if (there) return { state: there.state };
    const [age] = await t.query(
      `select $1::timestamptz < (select applied_at from schema_migrations where n = $2) as before,
         $1::timestamptz < now() - make_interval(days => $3) as old,
         $1::timestamptz < now() - make_interval(days => $4) as past`,
      [ask.at, migration(), KEEP_DAYS, BYTES_DAYS],
    );
    if (age.before) return { refused: "before" };
    if (age.old) return { refused: "old" };
    let state: "kept" | "no-room" | NoCopy = ask.state ?? "kept";
    let copy: Bytes | null = null;
    if (state === "kept" && !age.past) {
      if (!bytes) throw new Error("files.put: a file to be copied came with no data");
      if (bytes.length > MAX_FILE_BYTES) state = "too-big";
      else {
        const old = await olderRelease(t);
        if (old) return { wait: `no copy may be stored before all run release ${PICTURES_SINCE}: ${old}` };
        await lockCopies(t);
        await dropStale(t);
        const [r] = await t.query(
          "select coalesce(sum(octet_length(data)), 0)::float8 as held from sent_file_bytes",
        );
        if (Number(r.held) + bytes.length > MAX_ALL_BYTES) state = "no-room";
        else copy = bytes;
      }
    }
    const added = await t.query(
      `insert into sent_files (id, project, session, conversation, entry, n, at, machine, name, type, size, caption, state)
       values ($1, $2, $3, $4, $5, $6, least($7::timestamptz, now()), $8, $9, $10, $11, $12, $13)
       on conflict (id) do nothing returning id`,
      [
        id,
        ask.project,
        ask.name,
        ask.conversation,
        ask.entry,
        ask.n,
        ask.at,
        ask.machine,
        nameOf(ask.file),
        bytes && pictureTypeOf(bytes),
        bytes ? bytes.length : (ask.size ?? null),
        ask.caption == null ? null : storedText(ask.caption),
        state,
      ],
    );
    if (!added.length) {
      // Another put of it was made since the look above.
      const [first] = await t.query("select state from sent_files where id = $1", [id]);
      return { state: first.state };
    }
    if (copy)
      await t.query("insert into sent_file_bytes (id, data) values ($1, decode($2, 'base64'))", [
        id,
        // As Postgres reads it: of one spelling only.
        copy.toString("base64"),
      ]);
    await t.query("select pg_notify('run_turns', $1)", [ask.project]);
    return { state };
  });
}

async function expire(db: Db): Promise<number> {
  await needSentFiles(db);
  return db.tx(async (t) => {
    await lockCopies(t);
    return dropStale(t);
  });
}

async function stale(db: Db): Promise<number> {
  await needSentFiles(db);
  return (await db.query(`select count(*)::int as n ${STALE}`, [BYTES_DAYS]))[0].n;
}

/** The sent files' operations, by name (the store's OPS): async (db, args) → a JSON value. */
export const sentFilesOps = {
  "files.put": put,
  "files.expire": expire,
  "files.stale": stale,
};
