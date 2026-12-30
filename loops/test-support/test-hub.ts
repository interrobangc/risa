// A migrated hub for a test file: a fresh database on the test Postgres (test-db.mjs) when
// RISA_TEST_PG_URL names one, else a `pglite:` folder. A hub call is a child process; on the
// test Postgres it costs about a tenth of opening a PGlite folder. The database is named
// risa_hub_test_p<pid>_…, outside test-db.mjs's worktree prefix (risa_test_), carrying the
// pid of the process that made it: `risa tidy` drops it once that process is gone, never
// while it is alive.
import { cpSync, mkdirSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { connect, migrate } from "../store/hub-db.ts";
import { hubDbName } from "./test-db.mjs";

/**
 * Whether E is the hub's connect or query timing out (the driver's code, HubDown's cause), never a refused or
 * dropped connection. A migration's failure wraps its HubDown (hub-db.ts applyOne): E's causes are read too (RISA-5417).
 */
const unanswered = (e: unknown): boolean => {
  if (!(e instanceof Error)) return false;
  if (e.name !== "HubDown") return unanswered(e.cause);
  const code = (e.cause as { code?: string } | undefined)?.code ?? "";
  return ["CONNECT_TIMEOUT", "QUERY_TIMEOUT"].includes(code);
};

/** How often a set-up step the server didn't answer is tried in all. */
const TRIES = 3;

/**
 * STEP's answer, a step the loaded server doesn't answer tried again (RISA-4997): a worker the machine
 * holds up past the wait finds its timer due before it reads the answer that came. LOG is told of each.
 */
async function answered<T>(step: () => Promise<T>, log: (line: string) => void): Promise<T> {
  for (let left = TRIES - 1; ; left--)
    try {
      return await step();
    } catch (e) {
      if (!left || !unanswered(e)) throw e;
      log(`the test hub is asked again: ${(e as Error).message}`);
    }
}

/**
 * A migrated hub (empty with `{ migrate: false }`): its URL, and `drop`, which removes its database (nothing for a PGlite
 * FOLDER, which goes with the test's temp folder). SERVER: the test Postgres's URL. TEMPLATE: an earlier hub's URL
 * (on the same SERVER, closed), copied as it stands instead of migrated: `create database … template` on the server,
 * its folder copied to FOLDER (replacing it) for PGlite. A `drop` the server doesn't answer (a connect or the
 * query timing out under load) says so through LOG and returns: `risa tidy` drops the database later. A set-up step it
 * doesn't answer is tried again, a create under a new name (`risa tidy` drops one made after all). OPEN (tests' seam) is the connect.
 */
export async function freshHub(
  folder: string,
  server: string = process.env.RISA_TEST_PG_URL ?? "",
  {
    migrate: doMigrate = true,
    template = "",
    log = (line) => console.error(line),
    open = connect,
  }: { migrate?: boolean; template?: string; log?: (line: string) => void; open?: typeof connect } = {},
): Promise<{ url: string; drop: () => Promise<void> }> {
  let url = `pglite:${folder}`;
  let drop = async () => {};
  if (server) {
    const from = template ? ` template ${new URL(template).pathname.slice(1)}` : "";
    const name = await answered(async () => {
      const made = hubDbName(process.pid);
      const admin = await open(server);
      try {
        await admin.query(`create database ${made}${from}`);
      } finally {
        await admin.end();
      }
      return made;
    }, log);
    drop = async () => {
      try {
        const db = await open(server);
        try {
          await db.query(`drop database if exists ${name} with (force)`);
        } finally {
          await db.end();
        }
      } catch (e) {
        // fallback: a clean-up the loaded server didn't answer fails no test whose assertions
        // passed (RISA-4997); the database carries this process's pid, and `risa tidy` drops it.
        if (!unanswered(e)) throw e;
        log(`${name} is left for risa tidy: ${(e as Error).message}`);
      }
    };
    const u = new URL(server);
    u.pathname = `/${name}`;
    url = u.toString();
  } else if (template) {
    rmSync(folder, { recursive: true, force: true });
    cpSync(template.slice("pglite:".length), folder, { recursive: true });
  }
  if (doMigrate && !template) {
    // A PGlite folder loads the run's migrated dump instead of a fresh boot (RISA-4398).
    // Migrating again goes on from the migrations already applied.
    await answered(async () => {
      const db = await open(url, { cache: true });
      try {
        await migrate(db);
      } finally {
        await db.end();
      }
    }, log).catch(async (e) => {
      // The caller gets no `drop`, so the database made for it goes here; the migration's error is the one thrown.
      await drop().catch((late) =>
        log(`${new URL(url).pathname.slice(1)} is left for risa tidy: ${(late as Error).message}`),
      );
      throw e;
    });
  }
  return { url, drop };
}

/** The hub at URL holds CLAIMS and no other, each as given but for its fence, which is new. */
export async function setClaims(url: string, claims: Record<string, any>[]): Promise<void> {
  const db = await connect(url);
  try {
    await db.query("delete from claims");
    for (const c of claims)
      await db.query(
        `insert into claims (project, topic, machine, account, at, renewed_at, state, fence)
         values ($1, $2, $3, $4, $5, $6, $7, nextval('claims_fence'))`,
        [c.project, c.topic, c.machine, c.account ?? null, c.at, c.renewedAt, c.state],
      );
  } finally {
    await db.end();
  }
}

/** The hub at URL holds DIGEST as its project's, in place of an earlier one. */
export async function setDigest(
  url: string,
  digest: { project: string } & Record<string, any>,
): Promise<void> {
  const db = await connect(url);
  try {
    await db.query("delete from records where kind = 'digest' and key = $1", [digest.project]);
    await db.query(
      "insert into records (kind, key, record, at) values ('digest', $1, $2::text::jsonb, now())",
      [digest.project, JSON.stringify(digest)],
    );
  } finally {
    await db.end();
  }
}

/** The hub client packages at their real folders (pnpm's versioned copies), which an install beside the run never relinks. */
const HUB_CLIENTS = ["postgres", "@electric-sql/pglite"];
const NODE_MODULES = fileURLToPath(new URL("../../node_modules", import.meta.url));

/** Puts the hub client packages where a copy of loops/ under DIR resolves them: DIR's own node_modules. */
export function linkHubClients(dir: string): void {
  for (const name of HUB_CLIENTS) {
    const link = join(dir, "node_modules", name);
    mkdirSync(dirname(link), { recursive: true });
    symlinkSync(realpathSync(join(NODE_MODULES, name)), link);
  }
}

/**
 * A stand-in for the hub's `records` (records.put, records.list, records.delete) in memory, for a test's injected
 * `hub`: its call, its rows as records.list gives them, and SET, a row whatever its text says. A put given `ifAt`
 * compares it with the time inside the row it would replace.
 */
export function recordsHub() {
  const rows = new Map<string, { kind: string; key: string; record: any }>();
  const id = (kind: string, key: string) => `${kind}\0${key}`;
  const list = (kind: string) =>
    [...rows.values()].filter((r) => r.kind === kind).map(({ key, record }) => ({ key, record }));
  const set = (kind: string, key: string, record: any) => void rows.set(id(kind, key), { kind, key, record });
  const hub = (op: string, a: any) => {
    if (op === "records.put") {
      const was = rows.get(id(a.kind, a.key))?.record.at ?? null;
      if (a.ifAt !== undefined && a.ifAt !== was) return { written: false };
      return (set(a.kind, a.key, a.record), { written: true });
    }
    if (op === "records.list") return list(a.kind);
    if (op === "records.delete") {
      const at = rows.get(id(a.kind, a.key))?.record.at;
      if (a.ifAt !== undefined && a.ifAt !== at) return { deleted: null };
      return { deleted: rows.delete(id(a.kind, a.key)) ? "deleted" : null };
    }
    throw new Error(`the stand-in hub has no ${op}`);
  };
  return { hub, list, set };
}
