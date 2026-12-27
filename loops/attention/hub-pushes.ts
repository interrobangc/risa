// The claim a console takes on a question before it pushes it to the phone (RISA-5638), so that two consoles push it
// once: the operations over `ask_pushes` (db/migrations/033-console-push.sql) the store serves. The ask itself isn't
// changed: `pushedAt` is the sessions' own mark, and starts the clock of its default.
//
// - asks.claimPush({ project, id, machine }): { claimed: true, seconds }, how long the claim holds unsent; or
//   { claimed: false, reason }: `closed`, no open question of the project has that id; `sent`, a phone took it;
//   `unsettled`, the digest and the lead's lease name two machines; `held`, another machine's claim still holds.
//   The machine that has it may claim again while unsent.
// - asks.pushSent({ project, id, machine }): { sent }, whether there was a claim to mark, whoever has it now: the
//   phone rang. The claims of the project's closed questions are deleted after it; `warning` says when that failed.
//
// Each is one statement, by the hub's clock. Both answer HubOld on a hub below the migration.
import { HubOld, migrationFiles, schemaOf } from "../store/hub-db.ts";
import type { Db } from "../store/hub-db.ts";

/** How long an unsent claim keeps other machines off. */
export const CLAIM_SECONDS = 120;

/** An open question, by the one rule fleet_read.asks_ranked reads too (the migration's). */
const OPEN = "public.is_open_question(a)";
const UNSETTLED = "exists (select 1 from project_homes h where h.project = $1 and h.machine is null)";

/** What A names, the hub checked to hold the claims first. */
async function claimOf(
  db: Db,
  name: string,
  a: any,
): Promise<{ project: string; id: string; machine: string }> {
  for (const key of ["project", "id", "machine"])
    if (typeof a?.[key] !== "string" || !a[key]) throw new Error(`${name}: no ${key}`);
  const schema = await schemaOf(db);
  // By name: the number may change at a landing.
  const needed = migrationFiles().find((f) => f.name === "console-push")?.n ?? Infinity;
  if (schema < needed) throw new HubOld(schema, needed);
  return a;
}

async function claimPush(db: Db, a: any) {
  const { project, id, machine } = await claimOf(db, "asks.claimPush", a);
  // The ask is held while it is claimed: one closed meanwhile is seen closed, its sent row, dropped for that by
  // pushSent, never made anew.
  const [claim] = await db.query(
    `insert into ask_pushes (project, id, machine, claimed_at)
       select a.project, a.id, $3, now() from asks a
         where a.project = $1 and a.id = $2 and ${OPEN} and not ${UNSETTLED}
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
       exists (select 1 from ask_pushes p where p.project = $1 and p.id = $2 and p.sent_at is not null) as sent,
       ${UNSETTLED} as unsettled`,
    [project, id],
  );
  const reason = !now.open ? "closed" : now.sent ? "sent" : now.unsettled ? "unsettled" : "held";
  return { claimed: false, reason };
}

async function pushSent(db: Db, a: any) {
  const { project, id } = await claimOf(db, "asks.pushSent", a);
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

/** The claims' operations, each under its name on the hub. */
export const pushOps = { "asks.claimPush": claimPush, "asks.pushSent": pushSent };
