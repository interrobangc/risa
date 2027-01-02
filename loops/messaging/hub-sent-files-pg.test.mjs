// The largest file read from the hub as risa-console reads it, on a real Postgres: skipped with no RISA_TEST_PG_URL, as
// hub-run-turns-pg.test.mjs is.
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connect } from "../store/hub-db.ts";
import { OPS } from "../store/hub-ops.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { sentFile, switchedProject } from "./console-fixture.ts";
import { MAX_FILE_BYTES, sentFileId } from "./hub-sent-files.ts";

const SERVER = process.env.RISA_TEST_PG_URL ?? "";
const PIECE = 1024 * 1024;

describe.skipIf(!SERVER)("a file of 10 MB", () => {
  /** @type {any} */
  let db;
  /** @type {() => Promise<void>} */
  let drop = async () => {};
  beforeAll(async () => {
    const hub = await freshHub("", SERVER);
    drop = hub.drop;
    db = await connect(hub.url);
  });
  afterAll(async () => {
    await db?.end();
    await drop();
  });

  it("is read whole in pieces, each within the reader role's 5 seconds", async () => {
    const bytes = randomBytes(MAX_FILE_BYTES);
    const file = sentFile(await switchedProject(db), bytes);
    expect(await OPS["files.put"](db, file)).toEqual({ state: "kept" });
    await db.exec("set statement_timeout = '5s'");
    const id = sentFileId(file);
    const [{ size }] = await db.query("select size::int as size from fleet_read.sent_files where id = $1", [
      id,
    ]);
    const pieces = [];
    for (let from = 1; from <= size; from += PIECE) {
      const sql = `select encode(substring(bytes from $2::int for ${PIECE}), 'base64') as piece
        from fleet_read.sent_file_bytes where id = $1`;
      pieces.push(Buffer.from((await db.query(sql, [id, from]))[0].piece, "base64"));
    }
    const read = Buffer.concat(pieces);
    expect(read.length).toBe(size);
    expect(read.equals(bytes)).toBe(true);
  });
});
