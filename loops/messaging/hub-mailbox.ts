// A mailbox's state on the hub (direct-messaging-3, RISA-1525): the mailbox.* operations of
// the hub, which loops/store/hub-ops.ts serves from messaging's door, over the columns and the counter table of db/migrations/NNN-mailbox.sql.
//
// A mailbox is PROJECT, MACHINE (each machine has its own) and BOX: "" the project's,
// `backlog`, or a session's name. A row is filed once, in one box, under a number that box
// never gives twice; its record for a session is the mailbox file's (messages.ts),
// id `m<num>`. Open: not done (read_at) and not dropped. NOW is an ISO time, else the clock.
//
// - mailbox.file({ project, machine, entries: [{ id, box, verified }], now? }): in one
//   transaction files each row of PROJECT not yet filed (on any machine), dropped or read, in
//   ENTRIES' order, stamping taken_at if unset; { filed: [{ id, box, num }], elsewhere?: [id] }. An entry's `role`
//   is the seat (fleet's `seats` table) it was taken for: with another machine in it, or for the project's own box at
//   work in one that reads it first, read for share in that
//   transaction so no takeover crosses it, the row isn't filed and its id is in `elsewhere`.
// - mailbox.list({ project, machine, box, done?, now? }): the box's open records, oldest sent
//   first, then by number; with DONE those done under DONE_KEEP_MS ago too.
// - mailbox.shown({ project, machine, box, entries: [{ num, gen }], who, now? }): stamps each
//   row still at the stamp count GEN its caller listed (null: any) and not yet shown to WHO
//   ({ session, started }; null: not yet shown at all); returns the stamped records. One
//   statement, so of two readers that listed one count, one stamps.
// - mailbox.release({ project, machine, box, entries: [{ num, gen }] }): undoes a claim (a
//   shown stamp with no session): clears shown_at on each row still at the stamp count GEN
//   (null: any), stamped and shown to no session, counting the stamp up; returns the released
//   records. One statement, as mailbox.shown, so a reader that stamped since keeps its stamp.
// - mailbox.done({ project, machine, box, num, now? }): stamps read_at; { record }, or
//   { missing: true } for a number the box lacks or one already done.
// - mailbox.move({ project, machine, floors?: { [box]: num }, entries: [{ id, box, record }],
//   now? }): takes in mailbox files' open messages. Each box's counter is raised to its floor,
//   never lowered; then each row ID not yet filed (inserted, marked imported, when the hub
//   lacks it) gets RECORD's state, the file's winning over the row's, and its number unless
//   the box holds that one, else the next; { moved: [{ id, box, num }], untaken: [id] }, a
//   row already filed in neither, so moving again changes nothing; UNTAKEN those the hub holds
//   under another project, left alone. Every row it files is stamped taken_at NOW, as a project on
//   an older release prunes every project's rows 90 days after that, open or not (RISA-3497).
// - mailbox.summary({ project, machine }): { [box]: { open, last, unshown } }: the count of
//   open rows, the last number given, the numbers of the first 50 open rows never shown.
//
// returnMail(t, { project, role, machine }): in the transaction in which MACHINE takes ROLE's seat, or beats again in one that had lapsed (hub-ops.ts hands
// it to fleet's seatOps), that role's open mail on any other machine is unfiled, so MACHINE's next pickup files it.
//
// Each refuses a missing project or machine, and answers HubOld on a hub below the mailbox
// migration. A transaction locks its message rows first, then its counters, each in one order,
// so two never wait on each other.
import { DONE_KEEP_MS, stampGen } from "./messages.ts";
import { HubOld, migrationFiles, schemaOf } from "../store/hub-db.ts";
import { SEAT_LAPSE_MS } from "../store/seat-launch.ts";

/** The mailbox migration's number, from the release's files (renumbered at landing). */
export const mailboxSchema = () =>
  migrationFiles().find((f: { name: string; n: number }) => f.name === "mailbox")?.n ?? Infinity;

const UNSHOWN_MAX = 50;

const iso = (v: any) => (v instanceof Date ? v.toISOString() : new Date(v).toISOString());
const isoOrNull = (v: any) => (v == null ? null : iso(v));
const nowOf = (a: any) => (a?.now ? iso(a.now) : new Date().toISOString());
const json = (v: any) => (typeof v === "string" ? JSON.parse(v) : v);
const isText = (v: any) => typeof v === "string" && v !== "";
const isNum = (v: any) => Number.isSafeInteger(v) && v >= 0;

/** NAME's project and machine, the hub checked to hold the mailbox columns first. */
async function ownerOf(db: any, name: string, a: any): Promise<{ project: string; machine: string }> {
  for (const k of ["project", "machine"]) if (!isText(a?.[k])) throw new Error(`${name}: no ${k}`);
  const schema = await schemaOf(db);
  const needed = mailboxSchema();
  if (schema < needed) throw new HubOld(schema, needed);
  return { project: a.project, machine: a.machine };
}

/** NAME's box: "" (the project's) is one, a missing one is refused. */
function boxOf(name: string, box: any): string {
  if (typeof box !== "string") throw new Error(`${name}: no box`);
  return box;
}

/** NAME's entries, each with an id and a box; of two with one id, the first. */
function entriesOf(name: string, a: any): any[] {
  const byId = new Map<string, any>();
  for (const e of Array.isArray(a?.entries) ? a.entries : []) {
    if (!isText(e?.id)) throw new Error(`${name}: an entry needs an id`);
    boxOf(name, e.box);
    if (!byId.has(e.id)) byId.set(e.id, e);
  }
  return [...byId.values()];
}

const COLUMNS = "m.id, m.record, m.num, m.verified, m.shown_at, m.shown_to, m.shown, m.read_at";

/** A filed row as its mailbox record. */
function mailOf(r: any) {
  const { from, to, text, sentAt, via, console: signed, session, inReplyTo, lead, storeId } = json(r.record);
  return {
    id: `m${r.num}`,
    hubId: r.id,
    // A wait's wake-up is known by its own store id (wait-message.ts waitMessage).
    storeId: via === "wait" && storeId ? storeId : r.id,
    from,
    to,
    text,
    sentAt,
    ...(via ? { via } : {}),
    ...(signed ? { console: signed } : {}),
    ...(session ? { session } : {}),
    ...(inReplyTo ? { inReplyTo } : {}),
    ...(lead ? { lead } : {}),
    ...(typeof r.verified === "boolean" ? { verified: r.verified } : {}),
    deliveredAt: isoOrNull(r.shown_at),
    shownTo: json(r.shown_to),
    shown: Number(r.shown),
    doneAt: isoOrNull(r.read_at),
  };
}

/** Lock the counters of FLOORS' boxes, each raised to its floor; their last numbers. */
async function lockCounters(t: any, project: string, machine: string, floors: Map<string, number>) {
  const last = new Map<string, number>();
  for (const box of [...floors.keys()].sort()) {
    const [r] = await t.query(
      `insert into message_boxes (project, machine, box, last_num) values ($1, $2, $3, $4)
       on conflict (project, machine, box)
       do update set last_num = greatest(message_boxes.last_num, excluded.last_num)
       returning last_num`,
      [project, machine, box, floors.get(box)],
    );
    last.set(box, Number(r.last_num));
  }
  return last;
}

/** Write the locked counters' last numbers. */
async function setCounters(t: any, project: string, machine: string, last: Map<string, number>) {
  for (const [box, n] of last)
    await t.query("update message_boxes set last_num = $4 where project = $1 and machine = $2 and box = $3", [
      project,
      machine,
      box,
      n,
    ]);
}

/** Lock those of IDS that are PROJECT's unfiled rows, with AND's condition; their ids. */
async function lockUnfiled(t: any, project: string, ids: string[], and = ""): Promise<Set<string>> {
  const rows = await t.query(
    `select id from messages
     where id in (select jsonb_array_elements_text($1::text::jsonb)) and to_project = $2 and box is null ${and}
     order by id for update`,
    [JSON.stringify(ids), project],
  );
  return new Set(rows.map((r: any) => r.id));
}

/** The seats' migration number: a hub below it has no `seats`. */
const seatsSchema = () =>
  migrationFiles().find((f: { name: string; n: number }) => f.name === "seats")?.n ?? Infinity;

/** The roles that read the project's box (`""`) before ROLE does, while they are at work (deliver-here.ts roleOf). */
const aboveOf = (role: string | null): string[] =>
  role === "coordinator" ? [] : role === "backlog" ? ["coordinator"] : ["coordinator", "backlog"];

/** Whether a seat's row beats, by the hub's clock. */
const BEATS = `machine is not null and beat_at > clock_timestamp() - make_interval(secs => ${SEAT_LAPSE_MS / 1000})`;

/**
 * Whether an entry to file, by its `role` (undefined: an older release's, which says none), is another machine's than
 * MACHINE: that one has the role's seat, or beats as a role that reads the project's box first. The seats this goes by
 * are held for share till T ends.
 */
async function satElsewhere(
  t: any,
  { project, machine, entries }: { project: string; machine: string; entries: any[] },
): Promise<(e: any) => boolean> {
  const above = (e: any) => (e.box === "" && e.role !== undefined ? aboveOf(e.role) : []);
  const roles = [...new Set(entries.flatMap((e) => [...(isText(e.role) ? [e.role] : []), ...above(e)]))];
  if (!roles.length || (await schemaOf(t)) < seatsSchema()) return () => false;
  const rows = await t.query(
    `select role, machine, ${BEATS} as beats from seats
     where project = $1 and role in (select jsonb_array_elements_text($2::text::jsonb)) order by role for share`,
    [project, JSON.stringify(roles)],
  );
  const away = rows.filter((r: any) => r.machine !== null && r.machine !== machine);
  return (e) => away.some((r: any) => r.role === e.role || (r.beats && above(e).includes(r.role)));
}

async function fileMail(db: any, a: any) {
  const { project, machine } = await ownerOf(db, "mailbox.file", a);
  const asked = entriesOf("mailbox.file", a);
  if (!asked.length) return { filed: [] };
  return db.tx(async (t: any) => {
    // The seats first, then the messages, as a takeover locks them.
    const away = await satElsewhere(t, { project, machine, entries: asked });
    const entries = asked.filter((e) => !away(e));
    const elsewhere = asked.filter(away).map((e) => e.id);
    const ids = entries.map((e) => e.id);
    const free = await lockUnfiled(t, project, ids, "and dropped_at is null and read_at is null");
    const own = entries.filter((e) => free.has(e.id));
    const last = await lockCounters(t, project, machine, new Map(own.map((e) => [e.box, 0])));
    const rows = own.map((e) => {
      const num = last.get(e.box)! + 1;
      last.set(e.box, num);
      return { id: e.id, box: e.box, num, verified: typeof e.verified === "boolean" ? e.verified : null };
    });
    await t.query(
      `update messages m
       set box = e.box, box_machine = $2, num = e.num, verified = e.verified, taken_at = coalesce(m.taken_at, $3)
       from jsonb_to_recordset($1::text::jsonb) as e(id text, box text, num int, verified boolean)
       where m.id = e.id`,
      [JSON.stringify(rows), machine, nowOf(a)],
    );
    await setCounters(t, project, machine, last);
    return {
      filed: rows.map(({ id, box, num }) => ({ id, box, num })),
      ...(elsewhere.length && { elsewhere }),
    };
  });
}

/**
 * The boxes ROLE reads in PROJECT, as it sits down: its own, and the project's (`""`, the coordinator's) for the one who
 * reads that while nobody above it is at work: the backlog chat, then the dispatcher's machine.
 */
async function boxesRead(t: any, project: string, role: string): Promise<string[]> {
  if (role === "coordinator") return [""];
  const own = role === "dispatcher" ? [] : [role];
  if (role === "tender") return own;
  const atWork = await t.query(`select role from seats where project = $1 and ${BEATS}`, [project]);
  return atWork.some((r: any) => aboveOf(role).includes(r.role)) ? own : [...own, ""];
}

/**
 * ROLE's open mail on any machine but MACHINE, which just took its seat or beats in it again, unfiled: its next pickup
 * files it there. What lies with a reader above ROLE who only went quiet, its seat still its own, stays there.
 */
export async function returnMail(
  t: any,
  { project, role, machine }: { project: string; role: string; machine: string },
): Promise<void> {
  const rows = await t.query(
    `update messages set box = null, box_machine = null, num = null, verified = null,
       shown_at = null, shown_to = '[]', shown = 0, taken_at = null
     where to_project = $1 and box in (select jsonb_array_elements_text($2::text::jsonb)) and box_machine <> $3
       and read_at is null and dropped_at is null
       and not (box = '' and box_machine in (select s.machine from seats s where s.project = $1 and s.machine is not null
         and s.role in (select jsonb_array_elements_text($4::text::jsonb))))
     returning id`,
    [project, JSON.stringify(await boxesRead(t, project, role)), machine, JSON.stringify(aboveOf(role))],
  );
  // As new mail is told of (hub-messages.ts), to the machine that has the seat once this commits.
  if (rows.length) await t.query("select pg_notify('messages', $1)", [project]);
}

async function listMail(db: any, a: any) {
  const { project, machine } = await ownerOf(db, "mailbox.list", a);
  const box = boxOf("mailbox.list", a.box);
  const since = new Date(Date.parse(nowOf(a)) - DONE_KEEP_MS).toISOString();
  const rows = await db.query(
    `select ${COLUMNS} from messages m
     where m.to_project = $1 and m.box_machine = $2 and m.box = $3 and m.dropped_at is null
       and (m.read_at is null or ($4::boolean and m.read_at >= $5::timestamptz))
     order by m.sent_at, m.num`,
    [project, machine, box, a.done === true, since],
  );
  return rows.map(mailOf);
}

/** NAME's stamp entries, each a message number and the stamp count its caller listed (null: any). */
function stampEntries(name: string, a: any): { num: number; gen: number | null }[] {
  return (Array.isArray(a.entries) ? a.entries : []).map((e: any) => {
    if (!isNum(e?.num)) throw new Error(`${name}: not a message number: ${e?.num}`);
    if (e.gen != null && !isNum(e.gen)) throw new Error(`${name}: not a stamp count: ${e.gen}`);
    return { num: e.num, gen: e.gen ?? null };
  });
}

async function showMail(db: any, a: any) {
  const { project, machine } = await ownerOf(db, "mailbox.shown", a);
  const box = boxOf("mailbox.shown", a.box);
  const entries = stampEntries("mailbox.shown", a);
  if (a.who && !(isText(a.who.session) && isText(a.who.started)))
    throw new Error("mailbox.shown: who needs its session and started");
  if (!entries.length) return [];
  const who = a.who ? [{ session: a.who.session, started: a.who.started }] : [];
  const rows = await db.query(
    `update messages m
     set shown_at = coalesce(m.shown_at, $5), shown_to = m.shown_to || $6::text::jsonb, shown = m.shown + 1
     from jsonb_to_recordset($4::text::jsonb) as e(num int, gen int)
     where m.to_project = $1 and m.box_machine = $2 and m.box = $3 and m.num = e.num
       and m.dropped_at is null and (e.gen is null or m.shown = e.gen)
       and case when $7::boolean then not m.shown_to @> $6::text::jsonb else m.shown_at is null end
     returning ${COLUMNS}`,
    [project, machine, box, JSON.stringify(entries), nowOf(a), JSON.stringify(who), who.length > 0],
  );
  return rows.sort((x: any, y: any) => x.num - y.num).map(mailOf);
}

async function releaseMail(db: any, a: any) {
  const { project, machine } = await ownerOf(db, "mailbox.release", a);
  const box = boxOf("mailbox.release", a.box);
  const entries = stampEntries("mailbox.release", a);
  if (!entries.length) return [];
  const rows = await db.query(
    `update messages m
     set shown_at = null, shown = m.shown + 1
     from jsonb_to_recordset($4::text::jsonb) as e(num int, gen int)
     where m.to_project = $1 and m.box_machine = $2 and m.box = $3 and m.num = e.num
       and m.dropped_at is null and (e.gen is null or m.shown = e.gen)
       and m.shown_at is not null and coalesce(jsonb_array_length(m.shown_to), 0) = 0
     returning ${COLUMNS}`,
    [project, machine, box, JSON.stringify(entries)],
  );
  return rows.sort((x: any, y: any) => x.num - y.num).map(mailOf);
}

async function doneMail(db: any, a: any) {
  const { project, machine } = await ownerOf(db, "mailbox.done", a);
  const box = boxOf("mailbox.done", a.box);
  if (!isNum(a.num)) throw new Error(`mailbox.done: not a message number: ${a.num}`);
  const rows = await db.query(
    `update messages m set read_at = $5
     where m.to_project = $1 and m.box_machine = $2 and m.box = $3 and m.num = $4
       and m.read_at is null and m.dropped_at is null
     returning ${COLUMNS}`,
    [project, machine, box, a.num, nowOf(a)],
  );
  return rows.length ? { record: mailOf(rows[0]) } : { missing: true };
}

/** A mailbox file's contents as the hub's record under ID. */
function hubRecord(id: string, r: any) {
  return {
    id,
    from: r.from,
    to: r.to,
    text: r.text,
    sentAt: r.sentAt,
    ...(r.via ? { via: r.via } : {}),
    ...(r.console ? { console: r.console } : {}),
    ...(r.session ? { session: r.session } : {}),
    ...(r.inReplyTo ? { inReplyTo: r.inReplyTo } : {}),
    ...(r.via === "wait" && r.storeId ? { storeId: r.storeId } : {}),
  };
}

async function moveMail(db: any, a: any) {
  const { project, machine } = await ownerOf(db, "mailbox.move", a);
  const entries = entriesOf("mailbox.move", a);
  for (const { id, record: r } of entries)
    if (!r?.from || !isText(r.to) || !isText(r.text) || Number.isNaN(Date.parse(r.sentAt)))
      throw new Error(`mailbox.move: ${id} is not a message record (from, to, text, sentAt)`);
  const floors = new Map<string, number>(Object.entries(a.floors ?? {}));
  for (const [box, n] of floors)
    if (!isNum(n)) throw new Error(`mailbox.move: not a floor for box ${JSON.stringify(box)}: ${n}`);
  return db.tx(async (t: any) => {
    const ids = entries.map((e) => e.id);
    await t.query(
      `insert into messages (id, to_project, record, sent_at, imported)
       select e.id, $2, e.record, e.sent_at, true
       from jsonb_to_recordset($1::text::jsonb) as e(id text, record jsonb, sent_at timestamptz)
       order by e.id
       on conflict (id) do nothing`,
      [
        JSON.stringify(
          entries.map((e) => ({ id: e.id, record: hubRecord(e.id, e.record), sent_at: e.record.sentAt })),
        ),
        project,
      ],
    );
    const free = await lockUnfiled(t, project, ids);
    const others = await t.query(
      `select id from messages where id in (select jsonb_array_elements_text($1::text::jsonb)) and to_project <> $2`,
      [JSON.stringify(ids), project],
    );
    const own = entries.filter((e) => free.has(e.id));
    for (const e of own) if (!floors.has(e.box)) floors.set(e.box, 0);
    const last = await lockCounters(t, project, machine, floors);
    const held = await t.query(
      "select box, num from messages where to_project = $1 and box_machine = $2 and box is not null",
      [project, machine],
    );
    const key = (box: string, num: number) => `${num} ${box}`;
    const taken = new Set<string>(held.map((r: any) => key(r.box, r.num)));
    // The files' own numbers first, so a clash's next number is never another file's.
    const nums = new Map<string, number>();
    for (const { id, box, record } of own) {
      const num = Number(/^m([1-9]\d*)$/.exec(record.id)?.[1] ?? 0);
      if (!num || taken.has(key(box, num))) continue;
      taken.add(key(box, num));
      nums.set(id, num);
      last.set(box, Math.max(last.get(box)!, num));
    }
    for (const { id, box } of own) {
      if (nums.has(id)) continue;
      const num = last.get(box)! + 1;
      last.set(box, num);
      nums.set(id, num);
    }
    const rows = own.map(({ id, box, record: r }) => ({
      id,
      box,
      num: nums.get(id)!,
      verified: typeof r.verified === "boolean" ? r.verified : null,
      shown_at: r.deliveredAt ?? null,
      shown_to: r.shownTo ?? [],
      shown: stampGen(r),
      read_at: r.doneAt ?? null,
    }));
    await t.query(
      `update messages m
       set box = e.box, box_machine = $2, num = e.num, verified = e.verified, shown_at = e.shown_at,
         shown_to = e.shown_to, shown = e.shown, read_at = e.read_at, dropped_at = null, drop_reason = null,
         taken_at = $3
       from jsonb_to_recordset($1::text::jsonb) as e(id text, box text, num int, verified boolean,
         shown_at timestamptz, shown_to jsonb, shown int, read_at timestamptz)
       where m.id = e.id`,
      [JSON.stringify(rows), machine, nowOf(a)],
    );
    await setCounters(t, project, machine, last);
    return {
      moved: rows.map(({ id, box, num }) => ({ id, box, num })),
      untaken: others.map((r: any) => r.id),
    };
  });
}

async function mailSummary(db: any, a: any) {
  const { project, machine } = await ownerOf(db, "mailbox.summary", a);
  const rows = await db.query(
    `select b.box, b.last_num, count(m.id)::int as open,
       to_jsonb((array_agg(m.num order by m.num) filter (where m.id is not null and m.shown_at is null))[1:${UNSHOWN_MAX}])
         as unshown
     from message_boxes b
     left join messages m on m.to_project = b.project and m.box_machine = b.machine and m.box = b.box
       and m.read_at is null and m.dropped_at is null
     where b.project = $1 and b.machine = $2
     group by b.box, b.last_num order by b.box`,
    [project, machine],
  );
  return Object.fromEntries(
    rows.map((r: any) => [
      r.box,
      { open: Number(r.open), last: Number(r.last_num), unshown: json(r.unshown) ?? [] },
    ]),
  );
}

/** The mailbox operations, by name (hub-ops.ts OPS): async (db, args) → a JSON value. */
export const mailboxOps = {
  "mailbox.file": fileMail,
  "mailbox.list": listMail,
  "mailbox.shown": showMail,
  "mailbox.release": releaseMail,
  "mailbox.done": doneMail,
  "mailbox.move": moveMail,
  "mailbox.summary": mailSummary,
};
