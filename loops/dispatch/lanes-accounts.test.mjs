// The accounts read for a start (scheduling's startAccountOf) and for the machine step's record
// (machineTick): each listed account's merged reading over this repo's folder and every configured
// one's, or with none listed the current account's. The fleet's step is a stand-in that builds the record and keeps it. Fictional accounts,
// repos and sessions.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { testTempDir } from "../test-support/test-temp.mjs";
import { startAccountOf } from "../scheduling/door.ts";
import { machineTick } from "./step-calls-fixture.ts";

const NOW = Date.parse("2026-03-04T12:00:00Z");
const iso = (/** @type {number} */ ms) => new Date(ms).toISOString();

/** A machine of two repos and ACCOUNTS; its record's accounts from readings PUT in either repo. */
function world(/** @type {{ name: string, dir: string }[]} */ accounts) {
  const root = testTempDir("lanes-accounts-");
  const repos = ["harbor", "lantern"].map((r) => join(root, r));
  const folder = (/** @type {string} */ repo) => join(repo, ".loops", ".usage");
  for (const r of repos) mkdirSync(folder(r), { recursive: true });
  const machine = join(root, "machine.json");
  writeFileSync(machine, JSON.stringify({ repos: repos.map((path) => ({ path })), ...(accounts.length ? { accounts } : {}) })); // prettier-ignore
  const env = {
    HOME: root,
    RISA_CONFIG: FIXTURE_CONFIG,
    RISA_MACHINE_CONFIG: machine,
    RISA_ACCOUNT_STATE: "",
  };
  const put = (
    /** @type {number} */ repo,
    /** @type {string} */ session,
    /** @type {number} */ percent,
    /** @type {string} */ account = "",
  ) =>
    // prettier-ignore
    writeFileSync(
      join(folder(repos[repo]), `${session}.json`),
      JSON.stringify({
        session,
        ...(account ? { account } : {}),
        windows: { fiveHour: { percent, at: iso(NOW - 60_000), resetsAt: iso(NOW + 3_600_000) } },
      }),
    );
  const p = /** @type {any} */ ({
    main: repos[0],
    usage: folder(repos[0]),
    sessions: join(repos[0], ".loops", ".sessions"),
    state: join(root, "state.json"),
  });
  /** The account a start opens on, with none logged in or out. */
  const start = () =>
    startAccountOf(p, { fleet: null, env, now: NOW, acct: /** @type {any} */ ({ account: null }) });
  const record = () => {
    /** @type {any} */
    let built;
    const fleet = /** @type {any} */ ({
      targetOf: () => ({ store: {}, project: "fixture" }),
      machineRecordOf: (/** @type {any} */ r) => r,
      readyAll: () => [],
      machineStep: (/** @type {any} */ o) => {
        built = o.build();
        return { lines: [], state: o.state };
      },
    });
    const g = /** @type {any} */ ({ gate: null, state: { machine: null } });
    machineTick(p, g, { fleet, env, now: NOW, dryRun: true, machine: "mac-a" });
    return built.accounts;
  };
  return { put, record, start };
}

describe("the account a start opens on", () => {
  it("weighs each account over both repos' folders, a program's own readings no account's", () => {
    const w = world([
      { name: "harbor", dir: "/acct/harbor" },
      { name: "lantern", dir: "/acct/lantern" },
    ]);
    w.put(0, "s1", 60, "/acct/harbor");
    w.put(0, "s2", 10, "/acct/lantern");
    expect(w.start()?.account.name).toBe("lantern");
    w.put(0, "s3", 99, "codex:/acct/lantern");
    expect(w.start()?.account.name).toBe("lantern");
    // The other repo has a session on lantern far fuller.
    w.put(1, "s4", 85, "/acct/lantern");
    expect(w.start()?.account.name).toBe("harbor");
  });
});

describe("machineTick's accounts", () => {
  it("gives each listed account its own reading over both repos, a program's own left out", () => {
    const w = world([
      { name: "ember", dir: "/acct/ember" },
      { name: "quiet", dir: "/acct/quiet" },
    ]);
    w.put(0, "s1", 20, "/acct/ember");
    w.put(1, "s2", 45, "/acct/ember");
    w.put(1, "s3", 95, "codex:/acct/codex");
    w.put(1, "s4", 80);
    const [ember, quiet] = w.record();
    expect(ember).toMatchObject({
      name: "ember",
      usage: { known: true, sessions: 2, fiveHour: { percent: 45 } },
    });
    expect(quiet).toMatchObject({ name: "quiet", usage: { known: false, fiveHour: null } });
    expect(ember.usage).not.toHaveProperty("readAt");
  });

  it("gives the current account's with none listed", () => {
    const w = world([]);
    w.put(1, "s1", 33);
    w.put(1, "s2", 95, "codex:/acct/codex");
    expect(w.record()).toEqual([
      { name: "default", usage: expect.objectContaining({ known: true, sessions: 1, fiveHour: expect.objectContaining({ percent: 33 }) }), last: { windows: [expect.objectContaining({ percent: 33 })], limitedUntil: null } }, // prettier-ignore
    ]);
  });
});
