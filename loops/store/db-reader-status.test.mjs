// The reader's reminder (hub-readonly) in `risa db status` and `risa db migrate`
// (loops/store/db-cli.ts dbMain): one PGlite folder for the file, reached through an injected
// connect under a fictional postgres:// hub URL (a pglite: URL has no reader, so no line),
// taken from below the views' migration to the end, then given the role.
import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { READER_MISSING, dbMain, readerLine } from "./db-cli.ts";
import { MIGRATIONS_DIR, connect, migrate, migrationFiles } from "./hub-db.mjs";
import { READER, readerStatements, schemaOwner } from "./hub-reader.ts";
import { removeTemp, tempDir } from "../test-support/test-temp.mjs";

const URL = "postgres://fleet:crumb-secret@hub.bakery.example:5432/fleet";
const FILES = migrationFiles();
const VIEWS = FILES.find((f) => f.name === "read-views");
const name = (f) => `${String(f.n).padStart(3, "0")}-${f.name}`;
// The views' file and every later one: what a hub below it has pending.
const LATER = FILES.filter((f) => f.n >= (VIEWS?.n ?? 0)).map(name);
const TOP = FILES.at(-1)?.n;

describe("the reader's line in risa db status and risa db migrate", () => {
  /** @type {any} */
  let db;
  /** @type {string} */
  let folder;
  /** @type {Record<string, string | undefined>} */
  let env;

  /** dbMain ARGS on the file's hub; its code and its out and err lines. */
  async function run(/** @type {string[]} */ args) {
    /** @type {string[]} */
    const out = [];
    /** @type {string[]} */
    const err = [];
    const code = await dbMain(args, {
      env,
      out: (l) => out.push(...l.split("\n")),
      err: (l) => err.push(...l.split("\n")),
      connect: async () => ({ ...db, end: async () => {} }),
      hubHost: async () => false,
    });
    return { code, out, err };
  }
  const readerLines = (/** @type {string[]} */ lines) => lines.filter((l) => l.startsWith("reader:"));

  beforeAll(async () => {
    folder = tempDir("db-reader-status-");
    db = await connect(`pglite:${join(folder, "hub")}`);
    env = {
      ...process.env,
      HOME: join(folder, "home"),
      RISA_HUB_URL: URL,
      RISA_MACHINE_CONFIG: "",
      RISA_MACHINE_NAME: "galley",
      RISA_INBOX_STORE: join(folder, "store"),
    };
    mkdirSync(join(folder, "home"));
    mkdirSync(join(folder, "store"));
    // Below the views' migration: a temp folder of the earlier files.
    const earlier = join(folder, "earlier");
    mkdirSync(earlier);
    for (const f of FILES.filter((f) => f.n < (VIEWS?.n ?? 0)))
      copyFileSync(join(MIGRATIONS_DIR, `${name(f)}.sql`), join(earlier, `${name(f)}.sql`));
    await migrate(db, { dir: earlier });
  });
  afterAll(async () => {
    await db?.end();
    removeTemp(folder);
  });

  it("the views' migration is in the release", () => {
    expect(VIEWS).toBeTruthy();
  });

  it("below the views' migration: status prints no reader line, nor does migrate --dry-run", async () => {
    const s = await run(["status"]);
    expect(s.code).toBe(0);
    expect(s.out).toContain(`pending: ${LATER.length} (${LATER.join(", ")})`);
    expect(readerLines(s.out)).toEqual([]);
    expect(await readerLine(URL, db)).toBeNull();
    const dry = await run(["migrate", "--dry-run"]);
    expect(dry.code).toBe(0);
    expect(dry.out).toEqual(LATER.map((f) => `would apply ${f}`));
  });

  it("migrated to the end with no role: migrate prints the missing line after applying, and on a run that applies nothing", async () => {
    const m = await run(["migrate"]);
    expect(m.err).toEqual([]);
    expect(m.code).toBe(0);
    expect(m.out).toEqual([...LATER.map((f) => `applied ${f}`), READER_MISSING]);
    const again = await run(["migrate"]);
    expect(again.code).toBe(0);
    expect(again.out).toEqual([`nothing pending: schema ${TOP}`, READER_MISSING]);
    expect(READER_MISSING).toBe("reader: missing (run risa db reader on the hub's machine)");
  });

  it("migrated to the end with no role: status prints the missing line last and exits 0; --dry-run prints none", async () => {
    const s = await run(["status"]);
    expect(s.code).toBe(0);
    expect(s.out.at(-1)).toBe(READER_MISSING);
    expect(s.out).toContain("pending: 0");
    expect(s.out.join("\n")).not.toContain("crumb-secret");
    const dry = await run(["migrate", "--dry-run"]);
    expect(readerLines(dry.out)).toEqual([]);
  });

  it("a PGlite hub has no reader: no line", async () => {
    expect(await readerLine(`pglite:${join(folder, "hub")}`, db)).toBeNull();
  });

  it("after readerStatements ran: status prints reader: ready, migrate prints no reader line", async () => {
    const owner = await schemaOwner(db);
    await db.exec(
      readerStatements({ owner, password: "pantry-key-1" })
        .map((s) => `${s};`)
        .join("\n"),
    );
    const s = await run(["status"]);
    expect(s.code).toBe(0);
    expect(s.out.at(-1)).toBe("reader: ready");
    const m = await run(["migrate"]);
    expect(m.code).toBe(0);
    expect(m.out).toEqual([`nothing pending: schema ${TOP}`]);
  });

  it("the role without its use of the schema is missing", async () => {
    await db.exec(`revoke usage on schema "${READER}" from "${READER}"`);
    expect(await readerLine(URL, db)).toBe(READER_MISSING);
    expect(readerLines((await run(["status"])).out)).toEqual([READER_MISSING]);
  });
});
