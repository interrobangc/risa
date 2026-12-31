// The asks on the hub: the operations the store serves (hub-ops.ts), over the `asks` and `ask_seq` tables
// of db/migrations/NNN-asks.sql. asks-store.ts calls them.
//
// - asks.create({ project, machine, ask, key? }): in one transaction raises PROJECT's ask_seq row
//   (which locks it) and stores ASK (an ask's document) under the new id a<n>, its id set to
//   it, rev 1, MACHINE the filer, kind, asked_at and done_at from its kind, askedAt and
//   doneAt; returns { id }. With KEY (asks-queue.ts: a queued ask's key, kept as the
//   document's queueKey), once that row is locked and before a number is taken, a row of
//   PROJECT whose document's queueKey is KEY returns its id and nothing is created.
// - asks.get({ project, id }): { ask, rev, machine, archived }, or null.
// - asks.list({ project, archived?, sessions? }): PROJECT's asks by number, each as asks.get gives
//   it; archived ones only with ARCHIVED, and with SESSIONS (names) only those they filed.
// - asks.update({ project, id, rev, ask }): writes ASK and raises rev when the row's rev is
//   REV and it is not archived: { ok: true, rev }; { ok: false } otherwise.
// - asks.openCards(): every project's cards awaiting an answer, each as asks.get gives it with its `project`.
// - asks.archive({ project, ids, at? }): sets archived_at (AT, else the clock) on the
//   unarchived rows of IDS; returns how many.
// - asks.state({ project }): { home }: whether PROJECT's first import has happened.
// - asks.import({ project, machine, home, asks, highest, first? }): in one transaction, holding
//   PROJECT's ask_seq row. With HOME false before the first import: { wait: "home" },
//   nothing stored. With FIRST after the first import: { wait: "moved" }, nothing stored. Else each of ASKS (documents with their id; `archived: true` stores one
//   archived, the flag dropped) is stored under its id when that is free, skipped when it is
//   held by the same ask (same askedAt and session), and stored under the next number when
//   held by another ask, unless a row of the project already holds the same ask (an
//   earlier run renumbered it: skipped): never overwritten. ask_seq ends at least at HIGHEST and every
//   number stored; the first import sets its home_at. Returns { imported, skipped,
//   renumbered: [{ from, to }] }.
//   Each refuses a missing project and answers HubOld on a hub below the asks migration;
//   create, update, archive and import notify the channel `asks` with the project.
//
// And the claim a console takes on a question before it pushes it to the phone (RISA-5638), so that two consoles push
// it once, over `ask_pushes` (NNN-console-push.sql). The ask itself isn't changed: `pushedAt` is the sessions' own
// mark, and starts the clock of its default.
// - asks.claimPush({ project, id, machine }): { claimed: true, seconds }, how long the claim holds unsent; or
//   { claimed: false, reason }: `closed`, no open question of the project has that id; `sent`, a phone took it;
//   `waits`, the backlog session didn't judge it `now`: judged `later`, or by nobody (reach.ts holds the same rule);
//   `unsettled`, the digest and the lead's lease name two machines; `held`, another machine's claim still holds.
//   The machine that has it may claim again while unsent.
// - asks.pushSent({ project, id, machine }): { sent }, whether there was a claim to mark, whoever has it now: the
//   phone rang. The claims of the project's closed questions are deleted after it; `warning` says when that failed.
//   Each is one statement, by the hub's clock. Both answer HubOld on a hub below the migration.
import { HubOld, iso, migrationFiles, schemaOf } from "../store/hub-db.ts";
import type { Db, Tx } from "../store/hub-db.ts";

/** The asks migration's number, from the release's files (renumbered at landing). */
export const asksSchema = () => migrationFiles().find((f) => f.name === "asks")?.n ?? Infinity;

/** NAME's project, the hub checked to hold the asks tables first. */
async function asksProject(db: Db, name: string, a: any): Promise<string> {
  const project = a?.project;
  if (typeof project !== "string" || !project) throw new Error(`${name}: no project`);
  await hubHasAsks(db);
  return project;
}

/** Throws HubOld on a hub below the asks migration. */
async function hubHasAsks(db: Db) {
  const schema = await schemaOf(db);
  const needed = asksSchema();
  if (schema < needed) throw new HubOld(schema, needed);
}

const ASK_ID = /^a([1-9]\d*)$/;

/** An ask id's number, null for one not a<n>. */
const askNumber = (id: unknown) => {
  const m = typeof id === "string" ? id.match(ASK_ID) : null;
  return m ? Number(m[1]) : null;
};

/** A time column's value from a document's field, null when it holds none. */
const timeOrNull = (v: unknown) => (typeof v === "string" && !Number.isNaN(Date.parse(v)) ? iso(v) : null);

/** An ask's document checked as one: a plain object. */
function askDoc(name: string, ask: any) {
  if (typeof ask !== "object" || ask === null || Array.isArray(ask))
    throw new Error(`${name}: an ask must be a JSON object`);
  return ask;
}

const ASK_COLUMNS = "id, machine, rev, archived_at, ask";

/** A row as asks.get gives it. */
const askRow = (r: any) => ({
  ask: typeof r.ask === "string" ? JSON.parse(r.ask) : r.ask,
  rev: Number(r.rev),
  machine: r.machine,
  archived: r.archived_at != null,
});

const INSERT_ASK = `insert into asks (project, id, machine, kind, asked_at, done_at, archived_at, rev, ask)
  values ($1, $2, $3, $4, $5, $6, $7, 1, $8::text::jsonb)`;

/** INSERT_ASK's values for DOC under ID (DOC's id set to it). */
const askValues = (
  project: string,
  id: string,
  machine: string,
  doc: any,
  archivedAt: string | null = null,
) => {
  const ask = { ...doc, id };
  return [
    project,
    id,
    machine,
    String(ask.kind ?? "question"),
    timeOrNull(ask.askedAt),
    timeOrNull(ask.doneAt),
    archivedAt,
    JSON.stringify(ask),
  ];
};

const notifyAsks = (t: Tx, project: string) => t.query("select pg_notify('asks', $1)", [project]);

async function createAsk(db: Db, a: any) {
  const project = await asksProject(db, "asks.create", a);
  if (typeof a?.machine !== "string" || !a.machine) throw new Error("asks.create: no machine");
  const doc = askDoc("asks.create", a.ask);
  const key = a.key ?? null;
  if (key !== null && (typeof key !== "string" || !key)) throw new Error("asks.create: a key is a string");
  return db.tx(async (t) => {
    if (key !== null) {
      await t.query("insert into ask_seq (project, n) values ($1, 0) on conflict (project) do nothing", [
        project,
      ]);
      await t.query("select n from ask_seq where project = $1 for update", [project]);
      const [had] = await t.query(
        "select id from asks where project = $1 and ask->>'queueKey' = $2 limit 1",
        [project, key],
      );
      if (had) return { id: had.id, had: true };
    }
    const [s] = await t.query(
      `insert into ask_seq (project, n) values ($1, 1)
         on conflict (project) do update set n = ask_seq.n + 1 returning n`,
      [project],
    );
    const id = `a${Number(s.n)}`;
    await t.query(INSERT_ASK, askValues(project, id, a.machine, doc));
    await notifyAsks(t, project);
    return { id };
  });
}

async function getAskRow(db: Db, a: any) {
  const project = await asksProject(db, "asks.get", a);
  const [r] = await db.query(`select ${ASK_COLUMNS} from asks where project = $1 and id = $2`, [
    project,
    String(a.id ?? ""),
  ]);
  return r ? askRow(r) : null;
}

async function listAskRows(db: Db, a: any) {
  const project = await asksProject(db, "asks.list", a);
  const rows = await db.query(
    `select ${ASK_COLUMNS} from asks where project = $1 and ($2 or archived_at is null)
       and ($3::text is null or ask->>'session' in (select jsonb_array_elements_text($3::text::jsonb)))
       order by length(id), id`,
    [project, Boolean(a.archived), Array.isArray(a.sessions) ? JSON.stringify(a.sessions.map(String)) : null],
  );
  return rows.map(askRow);
}

/** Every project's cards that await an answer, whether or not a digest of the project is out. */
async function openCards(db: Db) {
  await hubHasAsks(db);
  const rows = await db.query(
    `select project, ${ASK_COLUMNS} from asks where archived_at is null and done_at is null
       and kind = 'question' and ask->'card' = 'true'::jsonb and ask->>'answeredAt' is null
       order by project, length(id), id`,
  );
  return rows.map((r) => ({ project: r.project, ...askRow(r) }));
}

async function updateAsk(db: Db, a: any) {
  const project = await asksProject(db, "asks.update", a);
  const id = String(a.id ?? "");
  const doc = askDoc("asks.update", a.ask);
  if (!Number.isSafeInteger(a.rev)) throw new Error("asks.update: no rev");
  return db.tx(async (t) => {
    const [, , , kind, askedAt, doneAt, , ask] = askValues(project, id, "", doc);
    const rows = await t.query(
      `update asks set ask = $4::text::jsonb, kind = $5, asked_at = $6, done_at = $7, rev = rev + 1
         where project = $1 and id = $2 and rev = $3 and archived_at is null returning rev`,
      [project, id, a.rev, ask, kind, askedAt, doneAt],
    );
    if (!rows.length) return { ok: false };
    await notifyAsks(t, project);
    return { ok: true, rev: Number(rows[0].rev) };
  });
}

async function archiveAsks(db: Db, a: any) {
  const project = await asksProject(db, "asks.archive", a);
  const ids = (Array.isArray(a?.ids) ? a.ids : []).map(String);
  if (!ids.length) return 0;
  const at = a.at === undefined ? new Date().toISOString() : timeOrNull(a.at);
  if (!at) throw new Error(`asks.archive: no time: ${a.at}`);
  return db.tx(async (t) => {
    const rows = await t.query(
      `update asks set archived_at = $3 where project = $1 and archived_at is null
         and id in (select jsonb_array_elements_text($2::text::jsonb)) returning id`,
      [project, JSON.stringify(ids), at],
    );
    await notifyAsks(t, project);
    return rows.length;
  });
}

async function askState(db: Db, a: any) {
  const project = await asksProject(db, "asks.state", a);
  const [r] = await db.query("select home_at from ask_seq where project = $1", [project]);
  return { home: r?.home_at != null };
}

async function importAsks(db: Db, a: any) {
  const project = await asksProject(db, "asks.import", a);
  if (typeof a?.machine !== "string" || !a.machine) throw new Error("asks.import: no machine");
  const asks: any[] = (Array.isArray(a.asks) ? a.asks : []).map((x: unknown) => askDoc("asks.import", x));
  for (const x of asks)
    if (askNumber(x.id) === null) throw new Error(`asks.import: an ask needs an id a<n>, not ${x.id}`);
  const highest = Number(a.highest) || 0;
  return db.tx(async (t) => {
    if (!a.home) {
      const [r] = await t.query("select home_at from ask_seq where project = $1 for update", [project]);
      if (r?.home_at == null) return { wait: "home" };
    }
    await t.query("insert into ask_seq (project, n) values ($1, 0) on conflict (project) do nothing", [
      project,
    ]);
    const [seq] = await t.query("select n, home_at from ask_seq where project = $1 for update", [project]);
    if (a.first && seq.home_at != null) return { wait: "moved" };
    let n = Math.max(Number(seq.n), highest, ...asks.map((x) => askNumber(x.id) ?? 0));
    let imported = 0;
    let skipped = 0;
    const renumbered: { from: string; to: string }[] = [];
    for (const x of asks) {
      const { archived, ...doc } = x;
      const archivedAt = archived
        ? (timeOrNull(doc.doneAt) ?? timeOrNull(doc.answeredAt) ?? iso(Date.now()))
        : null;
      const [held] = await t.query("select ask from asks where project = $1 and id = $2", [project, doc.id]);
      if (!held) {
        await t.query(INSERT_ASK, askValues(project, doc.id, a.machine, doc, archivedAt));
        imported++;
        continue;
      }
      const h = typeof held.ask === "string" ? JSON.parse(held.ask) : held.ask;
      if ((h.askedAt ?? null) === (doc.askedAt ?? null) && (h.session ?? null) === (doc.session ?? null)) {
        skipped++;
        continue;
      }
      // Renumbered by an earlier run: the same ask already under another id, its mapping
      // returned again (a retry after a lost answer must still mark it, RISA-1805).
      const [same] = await t.query(
        `select id from asks where project = $1 and id <> $4 and (ask->>'askedAt') is not distinct from $2
           and (ask->>'session') is not distinct from $3 order by length(id), id limit 1`,
        [project, doc.askedAt ?? null, doc.session ?? null, doc.id],
      );
      if (same) {
        renumbered.push({ from: doc.id, to: same.id });
        skipped++;
        continue;
      }
      const to = `a${++n}`;
      await t.query(INSERT_ASK, askValues(project, to, a.machine, doc, archivedAt));
      renumbered.push({ from: doc.id, to });
      imported++;
    }
    await t.query("update ask_seq set n = $2, home_at = coalesce(home_at, now()) where project = $1", [
      project,
      n,
    ]);
    await notifyAsks(t, project);
    return { imported, skipped, renumbered };
  });
}

/** How long an unsent claim keeps other machines off. */
export const CLAIM_SECONDS = 120;

/** An open question, by the one rule fleet_read.asks_ranked reads too (the migration's). */
const OPEN = "public.is_open_question(a)";
/** One that may ring: the SQL twin of the verdict reach.ts asks for. What a console shows is another rule (ask_shows). */
const RINGS = "coalesce(public.ask_verdict(a) = 'now', false)";
const UNSETTLED = "exists (select 1 from project_homes h where h.project = $1 and h.machine is null)";

/** What A names, the hub checked to hold what MIGRATION, by its name, made. */
async function claimOf(
  db: Db,
  name: string,
  a: any,
  migration: string,
): Promise<{ project: string; id: string; machine: string }> {
  for (const key of ["project", "id", "machine"])
    if (typeof a?.[key] !== "string" || !a[key]) throw new Error(`${name}: no ${key}`);
  const schema = await schemaOf(db);
  // By name: the number may change at a landing.
  const needed = migrationFiles().find((f) => f.name === migration)?.n ?? Infinity;
  if (schema < needed) throw new HubOld(schema, needed);
  return a;
}

async function claimPush(db: Db, a: any) {
  const { project, id, machine } = await claimOf(db, "asks.claimPush", a, "ask-verdicts");
  // The ask is held while it is claimed: one closed meanwhile is seen closed, its sent row, dropped for that by
  // pushSent, never made anew.
  const [claim] = await db.query(
    `insert into ask_pushes (project, id, machine, claimed_at)
       select a.project, a.id, $3, now() from asks a
         where a.project = $1 and a.id = $2 and ${OPEN} and ${RINGS} and not ${UNSETTLED}
         for share of a
     on conflict (project, id) do update set machine = excluded.machine, claimed_at = excluded.claimed_at
       where ask_pushes.sent_at is null
         and (ask_pushes.machine = excluded.machine
           or ask_pushes.claimed_at <= now() - make_interval(secs => ${CLAIM_SECONDS}))
     returning id`,
    [project, id, machine],
  );
  if (claim) return { claimed: true, seconds: CLAIM_SECONDS };
  // Why not, for the caller to read: it decides nothing.
  const [now] = await db.query(
    `select exists (select 1 from asks a where a.project = $1 and a.id = $2 and ${OPEN}) as open,
       exists (select 1 from asks a where a.project = $1 and a.id = $2 and ${RINGS}) as rings,
       exists (select 1 from ask_pushes p where p.project = $1 and p.id = $2 and p.sent_at is not null) as sent,
       ${UNSETTLED} as unsettled`,
    [project, id],
  );
  const reason = !now.open
    ? "closed"
    : now.sent
      ? "sent"
      : !now.rings
        ? "waits"
        : now.unsettled
          ? "unsettled"
          : "held";
  return { claimed: false, reason };
}

async function pushSent(db: Db, a: any) {
  const { project, id } = await claimOf(db, "asks.pushSent", a, "console-push");
  const [marked] = await db.query(
    "update ask_pushes set sent_at = coalesce(sent_at, now()) where project = $1 and id = $2 returning id",
    [project, id],
  );
  let warning: string | undefined;
  try {
    await db.query(
      `delete from ask_pushes p where p.project = $1
         and not exists (select 1 from asks a where a.project = p.project and a.id = p.id and ${OPEN})`,
      [project],
    );
  } catch (e) {
    // fallback: the mark is made; the next one's delete takes these rows too. Told in the answer: a hub child's
    // stderr is dropped when it succeeds.
    warning = `the closed questions' push claims weren't deleted: ${(e as Error)?.message ?? e}`;
  }
  return { sent: Boolean(marked), ...(warning ? { warning } : {}) };
}

/** The asks' operations, by name: async (db, args) → a JSON value. */
export const asksOps = {
  "asks.create": createAsk,
  "asks.get": getAskRow,
  "asks.list": listAskRows,
  "asks.openCards": openCards,
  "asks.update": updateAsk,
  "asks.archive": archiveAsks,
  "asks.state": askState,
  "asks.import": importAsks,
  "asks.claimPush": claimPush,
  "asks.pushSent": pushSent,
};
