// Two writers of one conversation at once, on a real Postgres: skipped with no RISA_TEST_PG_URL, as
// hub-console-pg.test.mjs is.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connect } from "../store/hub-db.ts";
import { OPS } from "../store/hub-ops.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { appendAsk, said, switchedProject } from "./console-fixture.ts";

const SERVER = process.env.RISA_TEST_PG_URL ?? "";
const ROUNDS = 10;

describe.skipIf(!SERVER)("two writers of one conversation", () => {
  /** @type {any} */
  let a;
  /** @type {any} */
  let b;
  /** @type {() => Promise<void>} */
  let drop = async () => {};
  beforeAll(async () => {
    const hub = await freshHub("", SERVER);
    drop = hub.drop;
    [a, b] = await Promise.all([connect(hub.url), connect(hub.url)]);
  });
  afterAll(async () => {
    await Promise.all([a?.end(), b?.end()]);
    await drop();
  });

  it("from the same place: one stores, the other learns the place", async () => {
    for (let i = 0; i < ROUNDS; i++) {
      const project = await switchedProject(a);
      const ask = appendAsk(project);
      const got = await Promise.all([
        OPS["run_turns.append"](a, { ...ask, to: 40, entries: [said("e1", "by a")] }),
        OPS["run_turns.append"](b, { ...ask, to: 50, entries: [said("e1", "by b")] }),
      ]);
      const [won, lost] = got[0].added ? got : [got[1], got[0]];
      expect(won).toMatchObject({ added: 1 });
      expect(lost).toEqual({ position: won.position });
      const rows = await a.query("select text from run_turns where project = $1", [project]);
      expect(rows).toEqual([{ text: won.position === 40 ? "by a" : "by b" }]);
    }
  });
});
