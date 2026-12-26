// hubCallHere's deadline (RISA-4486): past it the operation is stopped as hubCall's child is
// killed, its query cancelled and its connection closed, not left waiting on the server until
// the query timeout. Needs a real Postgres (RISA_TEST_PG_URL); skipped where it is unset.
import { describe, expect, it, onTestFinished } from "vitest";
import { CONNECT_SECONDS, callLimit, connect } from "./hub-db.ts";
import { hubCallHere } from "./hub.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { testTempDir } from "../test-support/test-temp.mjs";

const SERVER = process.env.RISA_TEST_PG_URL ?? "";

describe("callLimit", () => {
  it("adds what the connect wait is past the usual one, and takes nothing off for a shorter one (RISA-5401)", () => {
    expect(callLimit(30_000, {})).toBe(30_000);
    expect(callLimit(30_000, { RISA_HUB_CONNECT_SECS: String(CONNECT_SECONDS + 20) })).toBe(50_000);
    expect(callLimit(30_000, { RISA_HUB_CONNECT_SECS: "1" })).toBe(30_000);
  });
});

describe.skipIf(!SERVER)("hubCallHere's deadline", () => {
  it("rejects as HubDown and leaves no connection on the server within a second", async () => {
    const { url, drop } = await freshHub(testTempDir("hub-call-here"), SERVER);
    onTestFinished(drop);
    const name = new URL(url).pathname.slice(1);
    const admin = await connect(SERVER);
    onTestFinished(() => admin.end());
    const holder = await connect(url);
    onTestFinished(() => holder.end());
    // A lock the operation's read waits on, held until the test lets it go.
    let release;
    const released = new Promise((done) => (release = done));
    const held = new Promise((locked) =>
      holder.tx(async (t) => {
        await t.exec("lock table claims in access exclusive mode");
        locked();
        await released;
      }),
    );
    onTestFinished(() => release());
    await held;

    const call = hubCallHere("claims.export", null, { env: { RISA_HUB_URL: url }, timeoutMs: 300 });
    await expect(call).rejects.toMatchObject({ name: "HubDown" });

    // The holder's own backend is the one left; the stopped call's is gone.
    const others = async () =>
      (await admin.query("select count(*)::int as n from pg_stat_activity where datname = $1", [name]))[0].n;
    const until = Date.now() + 1000;
    let n = await others();
    while (n > 1 && Date.now() < until) {
      await new Promise((r) => setTimeout(r, 50));
      n = await others();
    }
    expect(n).toBe(1);
  });
});
