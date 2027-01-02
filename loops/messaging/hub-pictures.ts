// The pictures of phone chat's messages on the hub (message-pictures, RISA-6059): their limits, and the table
// console_pictures, which holds each one only while its message is queued. hub-console.ts calls these in its own
// transactions and serves the operations.
//
// - console.picture({ id, n, from }): the picture at place N of message ID from the byte FROM on, a piece of it, or null:
//   it isn't there. In pieces, so that no call on a slow line runs into its limit.
// - console.strays(): how many pictures have no waiting message.
// - console.sweep(): drops those, and answers how many.
//
// The table is unlogged, so a crash of the database empties it: a picture that isn't there is lost, never waited for.
import { createHash } from "node:crypto";
import { versionBelow } from "../store/hub-db.ts";
import type { Tx } from "../store/hub-db.ts";

export type Bytes = ReturnType<typeof Buffer.from>;

/** The most pictures a message has, the most bytes one has, and the most that wait on the hub in all. */
export const MAX_PICTURES = 4;
export const MAX_PICTURE_BYTES = 2 * 1024 * 1024;
export const MAX_WAITING_BYTES = 100 * 1024 * 1024;
/**
 * What an older release reads as the text of a message with pictures: longer than the 9,500 characters every one of them
 * asks a take with, so its courier never takes it (036-console-pictures.sql).
 */
export const STAND_IN = "This message has pictures, which the Risa here is too old to give. ".padEnd(
  20_000,
  ".",
);
/** The first release whose dump of the hub leaves the pictures out. */
export const PICTURES_SINCE = "0.65.0";
/** The most bytes of a picture one call gives. */
const PIECE_BYTES = 256 * 1024;
/**
 * The most characters the line of one picture may take, which the courier adds to its message's text. The largest
 * message, with four, must still fit the 9,500 of a hook's take: else it would hold up all behind it.
 */
export const PICTURE_ROOM = 250;

const startsWith = (bytes: Bytes, text: string, at = 0) =>
  bytes.toString("latin1", at, at + text.length) === text;
/** What each type's file starts with. */
const STARTS = {
  "image/png": (b: Bytes) => startsWith(b, "\x89PNG\r\n\x1a\n"),
  "image/jpeg": (b: Bytes) => startsWith(b, "\xff\xd8\xff"),
  "image/webp": (b: Bytes) => startsWith(b, "RIFF") && startsWith(b, "WEBP", 8),
  "image/gif": (b: Bytes) => startsWith(b, "GIF87a") || startsWith(b, "GIF89a"),
};
export type PictureType = keyof typeof STARTS;
/** A picture as its message's envelope names it: SHA256 is the hex hash of its bytes. */
export type Picture = { type: PictureType; sha256: string };

export const isPictureType = (v: unknown): v is PictureType =>
  typeof v === "string" && Object.hasOwn(STARTS, v);
/** The picture type BYTES start as, or null: none of these. */
export const pictureTypeOf = (bytes: Bytes): PictureType | null =>
  (Object.keys(STARTS) as PictureType[]).find((type) => STARTS[type](bytes)) ?? null;
export const hashOf = (bytes: Bytes | string) => createHash("sha256").update(bytes).digest("hex");

/** Whether A and B name the same pictures in the same order. */
export const samePictures = (a: Picture[] | null | undefined, b: Picture[] | null | undefined) =>
  (a ?? []).length === (b ?? []).length &&
  (a ?? []).every((p, n) => p.type === b?.[n]?.type && p.sha256 === b[n]?.sha256);

/** Why BYTES can't be sent as PICTURE, or null. */
export function pictureFault({ type, sha256 }: Picture, bytes: Bytes): string | null {
  if (bytes.length > MAX_PICTURE_BYTES)
    return `is too big: a picture takes at most ${MAX_PICTURE_BYTES / 1024 / 1024} MB`;
  if (!STARTS[type](bytes)) return `isn't the ${type} file it says it is`;
  return hashOf(bytes) === sha256 ? null : "isn't the one the message was signed with";
}

/**
 * Who could still dump the hub by a release that copies the pictures too, or null: a project by the release it pins
 * (its digest), a machine by its state tender's, and a checkout or a worktree there by its own pin, and the
 * machine's `risa` link by what it runs. The link counts beside the pins: a command outside every checkout runs it.
 */
export async function olderRelease(t: Tx): Promise<string | null> {
  const rows = await t.query(
    `select 'project ' || key as who, record->>'release' as release from records where kind = 'digest'
     union all
     select 'machine ' || machine, fact->>'release' from machine_facts where kind = 'tender' and expires_at > now()
     union all
     select 'checkout ' || key || ' of ' || machine, fact->>'pin'
       from machine_facts where kind = 'dispatcher' and expires_at > now()
     union all
     select 'worktree ' || (w->>'name') || ' of ' || machine, w->>'pin'
       from machine_facts, jsonb_array_elements(
         case when jsonb_typeof(fact->'worktrees') = 'array' then fact->'worktrees' else '[]' end) w
       where kind = 'dispatcher' and expires_at > now()
     union all
     select 'the risa link of ' || machine, fact->>'linked'
       from machine_facts where kind = 'dispatcher' and expires_at > now()
     order by who`,
  );
  const old = rows.find((r) => r.release && versionBelow(r.release, PICTURES_SINCE));
  return old ? `${old.who} is on release ${old.release}` : null;
}

/**
 * Why a message with PICTURES can't be taken with DATA, the base64 of each in their order, or null. Within the limit on
 * all that waits, the sends with pictures are judged one after another until T ends.
 */
export async function picturesRefusal(t: Tx, pictures: Picture[], data: unknown): Promise<string | null> {
  const given: unknown[] = Array.isArray(data) ? data : [];
  if (!given.every((d) => typeof d === "string")) return "its pictures aren't base64 texts";
  if (given.length !== pictures.length)
    return `${given.length} pictures came with a message signed with ${pictures.length}`;
  if (!pictures.length) return null;
  const old = await olderRelease(t);
  if (old) return `no pictures can be sent before all run release ${PICTURES_SINCE}: ${old}`;
  let size = 0;
  for (const [n, picture] of pictures.entries()) {
    const bytes = Buffer.from(given[n] as string, "base64");
    const fault = pictureFault(picture, bytes);
    if (fault) return `picture ${n + 1} ${fault}`;
    size += bytes.length;
  }
  await t.query("select pg_advisory_xact_lock(6059)");
  const [r] = await t.query(
    "select coalesce(sum(octet_length(data)), 0)::float8 as held from console_pictures",
  );
  return Number(r.held) + size > MAX_WAITING_BYTES
    ? "too many pictures wait to be picked up: send it again once some have been"
    : null;
}

/** MESSAGE's pictures DATA (picturesRefusal found nothing wrong with them), kept until it is no longer queued. */
export async function putPictures(t: Tx, message: string, data: string[]): Promise<void> {
  for (const [n, text] of data.entries())
    await t.query("insert into console_pictures (message, n, data) values ($1, $2, decode($3, 'base64'))", [
      message,
      n,
      // As Postgres reads it: of one spelling only.
      Buffer.from(text, "base64").toString("base64"),
    ]);
  // Its place is of now: what was sent and taken while these came in, unseen by all, is before it.
  await t.query("update console_mail set queued_at = clock_timestamp() where id = $1", [message]);
}

/** The pictures whose message isn't queued, or isn't there. */
const STRAY = `from console_pictures p
  where not exists (select 1 from console_mail m where m.id = p.message and m.state = 'queued')`;

/** Drops them, and answers how many. Every act that ends a message's wait calls it in its own transaction. */
export const dropPictures = async (t: Tx): Promise<number> =>
  (await t.query(`delete ${STRAY} returning n`)).length;

export const countStrays = async (t: Tx): Promise<number> =>
  (await t.query(`select count(*)::int as n ${STRAY}`))[0].n;

/** A piece of a picture: its base64, and the SIZE of the whole in bytes. */
export type Piece = { data: string; size: number };

export async function readPicture(t: Tx, a: any): Promise<Piece | null> {
  const [r] = await t.query(
    `select encode(substring(data from $3::int + 1 for $4::int), 'base64') as data, octet_length(data) as size
     from console_pictures where message = $1 and n = $2`,
    [a.id, a.n, a.from ?? 0, PIECE_BYTES],
  );
  return r ? { data: r.data.replaceAll("\n", ""), size: r.size } : null;
}
