// Every account's limits on the hub (provider-usage, RISA-6060; db/migrations/NNN-provider-usage.sql): one
// provider_limits row for each limit an account is expected to have, read or not, and one provider_usage row for each
// figure that changed. The burn rate is worked out in the view fleet_read.provider_usage and nowhere else.
//
// provider_usage.put({ machine, accounts, now? }), in one transaction, for each limit of each account named:
// - its row upserted (which makes a second writer wait), its problem as given. LOGIN null keeps the one stored; one
//   that differs from a stored one starts a series of its own, and a figure that changed before that is the former
//   login's, restated, and stores nothing: a limit left with no figure by that has a problem that says so. LOGINAT
//   (when its machine first saw the login) is that time, else now: a put that was late refuses no figure of the new one. Figures stored while the login was unknown take the first one known.
// - its figure against the newest under its login: one that changed before it stores nothing; the same figure (its
//   percent, and its reset within a minute) moves that row's read_at, never back; any other is a new row.
// Then what is past KEEP_DAYS goes: figures by when they were read, limits by when their machine last named them.
// An account of MACHINE not named is left alone. Everything is checked before anything is written. HubOld below the
// migration, found by its name. Answers { added }: the new rows.
import { HubOld, iso, migrationFiles, schemaOf } from "../store/hub-db.ts";
import type { LimitName } from "../providers/door.ts";
import { can, unknownProgram } from "../providers/door.ts";
import { finite } from "../shared/finite.ts";
import { sameReset } from "./limits.ts";

/** How long a figure is kept after it was last read, and a limit after its machine last named it. */
const KEEP_DAYS = 90;

/** The limits there are, and each one's window in minutes. */
export const LIMIT_MINUTES: Readonly<Record<LimitName, number>> = {
  five_hour: 300,
  weekly: 10_080,
  "weekly:fable": 10_080,
};

/** A limit's figure, its times as ISO strings. */
export type LimitFigure = {
  percent: number;
  resetsAt: string | null;
  changedAt: string;
  readAt: string;
};
/** A limit as its machine tells it; with neither a figure nor a problem it is refused. */
export type LimitTold = {
  name: LimitName;
  minutes: number;
  problem: string | null;
  figure: LimitFigure | null;
};
export type AccountLimits = {
  provider: string;
  account: string;
  /** The login's fingerprint; null when unknown. */
  login: string | null;
  /** When its machine first saw that login: a series of its own starts then, not at the put. */
  loginAt?: string | null;
  limits: LimitTold[];
};

/** The provider-usage migration's number, from the release's files (renumbered at landing). */
export const providerUsageSchema = () =>
  migrationFiles().find((f: { name: string; n: number }) => f.name === "provider-usage")?.n ?? Infinity;

const refuse = (what: string): never => {
  throw new Error(`provider_usage.put: ${what}`);
};
const named = (v: unknown, what: string) => (typeof v === "string" && v ? v : refuse(`no ${what}`));
const timed = (v: unknown, what: string) =>
  typeof v === "string" && !Number.isNaN(Date.parse(v)) ? iso(v) : refuse(`${what} is not a time: ${v}`);

/** FIGURE of the limit WHERE, checked. */
function checkedFigure(figure: any, where: string): LimitFigure {
  const percent = typeof figure.percent === "number" ? finite(figure.percent) : null;
  if (percent === null || percent < 0) return refuse(`${where}'s percent is not one: ${figure.percent}`);
  return {
    percent,
    resetsAt: figure.resetsAt == null ? null : timed(figure.resetsAt, `${where}'s reset`),
    changedAt: timed(figure.changedAt, `${where}'s changedAt`),
    readAt: timed(figure.readAt, `${where}'s readAt`),
  };
}

type Row = Omit<AccountLimits, "limits"> & LimitTold;

/** The problem of a limit whose only figure is a former login's. */
const FORMER = "not read yet since the login changed";

/** ACCOUNTS' limits, checked, one row each. */
function checkedRows(accounts: unknown): Row[] {
  if (!Array.isArray(accounts)) return refuse("no accounts");
  return accounts.flatMap((a) => {
    const provider = named(a?.provider, "provider");
    const unknown = unknownProgram(provider);
    if (unknown) return refuse(unknown);
    const account = named(a?.account, "account");
    const login = a.login == null ? null : named(a.login, "login");
    const loginAt = a.loginAt == null ? null : timed(a.loginAt, "loginAt");
    if (!Array.isArray(a.limits)) return refuse(`${account} has no limits`);
    return a.limits.map((l: any): Row => {
      const where = `${provider} ${account} ${l?.name}`;
      if (typeof l?.name !== "string" || !Object.hasOwn(LIMIT_MINUTES, l.name))
        return refuse(`${where} is no limit known here`);
      const name = l.name as LimitName;
      // A model's own limit is of the program the machine's accounts are of.
      if (name === "weekly:fable" && !can(provider, "accounts")) return refuse(`${where} is no limit of it`);
      if (l.minutes !== LIMIT_MINUTES[name]) return refuse(`${where}'s window is not ${l.minutes} minutes`);
      const problem = l.problem == null ? null : named(l.problem, `problem in words for ${where}`);
      const figure = l.figure == null ? null : checkedFigure(l.figure, where);
      if (!problem && !figure) return refuse(`${where} has neither a figure nor a problem`);
      return { provider, account, login, loginAt, name, minutes: l.minutes, problem, figure };
    });
  });
}

const FOUR = "machine = $1 and provider = $2 and account = $3 and name = $4";
const ms = (v: unknown) => new Date(v as string).getTime();
const msOrNull = (v: unknown) => (v == null ? null : ms(v));

/** Stores ROW's limit and its figure; whether that added a row. */
async function putLimit(t: any, machine: string, row: Row, now: string, old: string): Promise<boolean> {
  const key = [machine, row.provider, row.account, row.name];
  // The stored login as it was, read under the row's lock: the insert that does nothing takes none.
  await t.query(
    `insert into provider_limits (machine, provider, account, name, window_minutes, login, seen_at)
       values ($1, $2, $3, $4, $5, $6, $7) on conflict (machine, provider, account, name) do nothing`,
    [...key, row.minutes, row.login, now],
  );
  const [was] = await t.query(`select login, login_since from provider_limits where ${FOUR} for update`, key);
  const login = row.login ?? was.login;
  const another = was.login !== null && login !== was.login;
  // Never past now: a clock that ran ahead would refuse every figure until then.
  const since = !another ? was.login_since : row.loginAt && ms(row.loginAt) < ms(now) ? row.loginAt : now;
  const f = row.figure;
  const former = f !== null && since !== null && ms(f.changedAt) < ms(since);
  await t.query(
    `update provider_limits set window_minutes = $5, login = $6, login_since = $7, problem = $8, seen_at = $9
     where ${FOUR}`,
    [...key, row.minutes, login, since, row.problem ?? (former ? FORMER : null), now],
  );
  if (was.login === null && login !== null)
    await t.query(`update provider_usage set login = $5 where ${FOUR} and login is null`, [...key, login]);
  // One past its keeping would be stored and dropped again at every put.
  if (!f || former || ms(f.readAt) < ms(old)) return false;
  const [last] = await t.query(
    `select seq, percent, resets_at, changed_at from provider_usage
     where ${FOUR} and login is not distinct from $5 order by seq desc limit 1`,
    [...key, login],
  );
  if (last && ms(f.changedAt) < ms(last.changed_at)) return false;
  if (
    last &&
    Number(last.percent) === f.percent &&
    sameReset(msOrNull(last.resets_at), msOrNull(f.resetsAt))
  ) {
    await t.query("update provider_usage set read_at = greatest(read_at, $2::timestamptz) where seq = $1", [
      last.seq,
      f.readAt,
    ]);
    return false;
  }
  await t.query(
    `insert into provider_usage (machine, provider, account, name, login, percent, resets_at, changed_at, read_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [...key, login, f.percent, f.resetsAt, f.changedAt, f.readAt],
  );
  return true;
}

async function put(db: any, a: any): Promise<{ added: number }> {
  const machine = named(a?.machine, "machine");
  const rows = checkedRows(a?.accounts);
  const now = a.now == null ? new Date().toISOString() : timed(a.now, "now");
  const schema = await schemaOf(db);
  const needed = providerUsageSchema();
  if (schema < needed) throw new HubOld(schema, needed);
  const old = new Date(Date.parse(now) - KEEP_DAYS * 86_400_000).toISOString();
  return db.tx(async (t: any) => {
    let added = 0;
    for (const row of rows) if (await putLimit(t, machine, row, now, old)) added++;
    await t.query("delete from provider_usage where read_at < $1", [old]);
    await t.query("delete from provider_limits where seen_at < $1", [old]);
    return { added };
  });
}

/** The operation, which the store serves (hub-ops.ts OPS). */
export const providerUsageOps = { "provider_usage.put": put };
