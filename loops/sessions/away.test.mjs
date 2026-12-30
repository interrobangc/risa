// Away mode's row, on one fresh hub for the file, and this machine's copy of it (away.ts, RISA-5788): what stands in
// for a hub that can't be read, and the guard's answer when the hub never gives one. All names are fictional.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createMessage, sessionMailbox } from "../messaging/messages.ts";
import { withHand } from "../providers/claude/settings.ts";
import { HubDown } from "../store/hub-db.ts";
import { hubCall } from "../store/hub.ts";
import { HUB_STATE, inQuietPeriod } from "../store/live-backend.ts";
import { toolChildEnv } from "../test-support/test-env.mjs";
import { freshHub } from "../test-support/test-hub.ts";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import { removeTemp, runShort, tempDir, testTempDir } from "../test-support/test-temp.mjs";
import {
  AWAY_COPY,
  awayNow,
  cardAnswer,
  denyDialog,
  dialogRefusal,
  mayFlip,
  nextAway,
  refreshAway,
  setAway,
} from "./away.ts";
import { takesPosts } from "./posts.ts";
import { writeRecord } from "./record.ts";

const T0 = Date.parse("2026-12-29T22:00:00.000Z");
const by = { machine: "galley", project: "bakery", session: "backlog" };
const root = tempDir("away-");
let url = "";
let dropHub = async () => {};
beforeAll(async () => {
  ({ url, drop: dropHub } = await freshHub(join(root, "hub")));
}, scaledWait(BASE.hookTimeout));
afterAll(() => dropHub());
afterAll(() => removeTemp(root));

const hub = (/** @type {string} */ op, /** @type {any} */ args) =>
  hubCall(op, args, { env: { ...process.env, RISA_HUB_URL: url } });
const down = () => {
  throw new HubDown("no answer");
};
const copyIn = (/** @type {string} */ dir) => JSON.parse(readFileSync(join(dir, AWAY_COPY), "utf8"));
const on = (/** @type {number} */ at, more = {}) =>
  nextAway(null, { on: true, by, why: "off to bed", ...more }, at);

describe("the row and its copy", () => {
  it("goes round by the hub, and one set elsewhere reaches this machine's copy at a read", () => {
    const here = testTempDir("away-here-");
    const there = testTempDir("away-there-");
    expect(awayNow({ hub, dir: here })).toEqual({ row: null, unread: null });
    const row = on(T0, { cards: { project: "bakery", session: "taster" } });
    setAway(row, null, { hub, dir: there });
    expect(copyIn(there)).toEqual(row);
    expect(refreshAway({ hub, dir: here })).toEqual(row);
    // The hub down: what was seen last stands, and it is said.
    expect(awayNow({ hub: down, dir: here })).toEqual({ row, unread: "no answer" });
    setAway(nextAway(row, { on: false, by }, T0 + 1000), row, { hub, dir: there });
    expect(awayNow({ hub, dir: here }).row?.on).toBe(false);
  });

  it("with the hub down and no copy is off, and a write that fails changes nothing here", () => {
    const dir = testTempDir("away-none-");
    expect(awayNow({ hub: down, dir }).row).toBeNull();
    expect(() => setAway(on(T0), null, { hub: down, dir })).toThrow(
      expect.objectContaining({ name: "HubDown" }),
    );
    expect(awayNow({ hub: down, dir }).row).toBeNull();
  });

  it("never lets an older read replace a newer copy", () => {
    const dir = testTempDir("away-older-");
    const newer = on(T0 + 5000);
    const rows = (/** @type {any} */ record) => () => [{ key: "fleet", record }];
    refreshAway({ hub: rows(newer), dir });
    refreshAway({ hub: rows(on(T0)), dir });
    expect(copyIn(dir)).toEqual(newer);
  });

  it("goes by the copy on a row it can't make sense of, and mends a broken copy at the next read", () => {
    const dir = testTempDir("away-bad-");
    writeFileSync(join(dir, AWAY_COPY), "{");
    expect(() => awayNow({ hub: down, dir })).toThrow();
    refreshAway({ hub: () => [{ key: "fleet", record: on(T0) }], dir });
    expect(awayNow({ hub: () => [{ key: "fleet", record: { on: "yes" } }], dir }).row).toEqual(on(T0));
  });

  it("turned on again keeps its start, and is later than the row before it on a machine whose clock is behind", () => {
    const first = on(T0);
    const again = nextAway(first, { on: true, by, why: "still out" }, T0 - 60_000);
    expect(again).toMatchObject({ since: first.since, why: "still out" });
    expect(Date.parse(again.at)).toBeGreaterThan(Date.parse(first.at));
  });
});

describe("who may do what", () => {
  it("lets a coordinator, a main backlog session, the inbox and no session turn it, and nobody else", () => {
    const session = (/** @type {string} */ name, /** @type {string} */ kind) => ({ name, kind });
    const may = [
      session("coordinator", "coordinator"),
      session("backlog", "backlog"),
      session("inbox-galley", "inbox"),
    ];
    for (const s of [null, ...may]) expect(mayFlip(s), s?.name).toBe(true);
    for (const s of [session("plan-tarts", "plan"), session("backlog-extra", "backlog"), { name: "stray" }])
      expect(mayFlip(s), s.name).toBe(false);
  });

  it("refuses a dialog to everyone while on, and by day to a subagent and a session nobody watches", () => {
    const backlog = { name: "backlog", kind: "backlog" };
    const planner = { name: "plan-tarts", kind: "plan" };
    const refused = (/** @type {any} */ session, /** @type {boolean} */ subagent, /** @type {any} */ away) =>
      dialogRefusal({ session, subagent, away }) !== null;
    for (const session of [backlog, planner, null])
      for (const subagent of [true, false]) expect(refused(session, subagent, on(T0))).toBe(true);
    const off = nextAway(on(T0), { on: false, by }, T0);
    expect([backlog, planner, null].map((s) => refused(s, false, off))).toEqual([false, true, false]);
    expect([backlog, null].map((s) => refused(s, true, null))).toEqual([true, true]);
  });

  it("takes a card's answer from the session named for it alone, and only to build it", () => {
    const builds = ["Build it", "Build it plain"];
    const taster = { project: "bakery", session: "taster" };
    const as = (/** @type {any} */ away, /** @type {any} */ caller, answer = "Build it plain") =>
      cardAnswer({ away, caller, answer, builds }).as;
    const named = on(T0, { cards: taster });
    expect(as(named, taster)).toBe("accepted");
    expect(as(named, taster, "Steer: smaller")).toBe("refused");
    expect(as(named, { project: "orchard", session: "taster" })).toBe("refused");
    expect(as(named, { project: "bakery", session: "backlog" })).toBe("refused");
    expect(as(on(T0), taster)).toBe("refused");
    expect(as(named, null, "Don't build it")).toBe("user");
    expect(as(null, taster, "Steer: smaller")).toBe("user");
  });
});

it("asks the hub though another call found it down a moment ago", async () => {
  let asked = 0;
  const there = createServer((socket) => {
    asked++;
    socket.destroy();
  });
  await new Promise((done) => there.listen(0, "127.0.0.1", () => done(null)));
  try {
    const home = testTempDir("away-quiet-");
    const port = /** @type {import("node:net").AddressInfo} */ (there.address()).port;
    const env = { ...process.env, HOME: home, RISA_HUB_URL: `postgres://u:p@127.0.0.1:${port}/none` };
    mkdirSync(join(home, ".risa"));
    writeFileSync(
      join(home, ".risa", HUB_STATE),
      JSON.stringify({ down: true, why: "HubDown", at: Date.now() }),
    );
    expect(inQuietPeriod({ dir: join(home, ".risa") })).toBe(true);
    expect(awayNow({ env }).unread).not.toBeNull();
    // The hub call is a child process this one waited for: its connection is taken now.
    await new Promise((done) => setTimeout(done, 50));
    expect(asked).toBeGreaterThan(0);
  } finally {
    there.close();
  }
});

it("the guard goes by the copy, inside its hook's own time limit, with a hub that never answers", async () => {
  const silent = createServer(() => {});
  await new Promise((done) => silent.listen(0, "127.0.0.1", () => done(null)));
  try {
    const home = testTempDir("away-silent-");
    const port = /** @type {import("node:net").AddressInfo} */ (silent.address()).port;
    const RISA_HUB_URL = `postgres://u:p@127.0.0.1:${port}/none`;
    const dir = join(home, ".risa");
    refreshAway({ hub: () => [{ key: "fleet", record: on(T0) }], dir });
    const sessions = join(home, ".sessions");
    mkdirSync(sessions);
    const RISA_SESSION_PID = String(process.pid);
    writeRecord(sessions, "backlog", { kind: "backlog", pid: process.pid });
    // The hook as a session's settings start it, ended at the limit they give it: a no that comes later is none.
    const { hooks } = withHand({}, takesPosts());
    const [{ command, timeout }] = hooks.PreToolUse[0].hooks;
    const r = runShort("sh", ["-c", command], {
      ...{ encoding: "utf8", limit: timeout },
      // No link to a release, whose own hand would run.
      env: toolChildEnv({
        ...{ HOME: home, RISA_HUB_URL, PATH: process.env.PATH, RISA_CONTEXT_LINK: "" },
        ...{ RISA_SESSION_NAME: "backlog", RISA_SESSIONS_DIR: sessions, RISA_SESSION_PID },
        // The wait a real hook has, not the tests' longer one.
        RISA_HUB_CONNECT_SECS: "",
      }),
      input: JSON.stringify({
        ...{ session_id: "c1", hook_event_name: "PreToolUse", tool_name: "AskUserQuestion" },
        ...{ tool_use_id: "t1", tool_input: {} },
      }),
    });
    expect([r.status, r.signal], String(r.stderr)).toEqual([0, null]);
    const said = JSON.parse(String(r.stdout)).hookSpecificOutput;
    expect(said.permissionDecision).toBe("deny");
    // The copy's own reason: a guard that couldn't check refuses too, and gives another.
    expect(said.permissionDecisionReason).toContain(on(T0).why);
  } finally {
    silent.close();
  }
});

it("the guard refuses a dialog when neither the hub nor the copy can say whether it is on", () => {
  const dir = testTempDir("away-broken-");
  const down = () => {
    throw new Error("the oven is out");
  };
  const asked = () => denyDialog({ subagent: false, env: {} }, { hub: down, dir });
  // No copy: this machine may have missed the switch.
  expect(JSON.parse(asked()).hookSpecificOutput.permissionDecision).toBe("deny");
  writeFileSync(join(dir, AWAY_COPY), "{");
  expect(JSON.parse(asked()).hookSpecificOutput.permissionDecision).toBe("deny");
  expect(denyDialog({ subagent: false, env: {} }, { hub: () => [], dir: testTempDir("away-never-") })).toBe(
    "",
  );
});

describe("while the user writes from the console", () => {
  const pid = process.pid;
  const ago = (/** @type {number} */ minutes) => new Date(Date.now() - minutes * 60_000).toISOString();
  /** A checkout whose backlog session typed in its tab at TYPEDAT, and whether a dialog of it is refused. */
  const bakery = (/** @type {string | null} */ typedAt) => {
    const main = testTempDir("console-");
    const sessions = join(main, ".loops", ".sessions");
    const beats = join(main, ".loops", ".heartbeat", "backlog");
    for (const dir of [sessions, beats]) mkdirSync(dir, { recursive: true });
    writeRecord(sessions, "backlog", { kind: "backlog", pid });
    writeFileSync(
      join(beats, "session.json"),
      JSON.stringify({ pid, agent: null, promptAt: ago(0), typedAt }),
    );
    const { RISA_MACHINE_CONFIG: _machine, ...bare } = process.env;
    const env = { ...bare, HOME: main, RISA_SESSIONS_DIR: sessions, RISA_SESSION_NAME: "backlog" };
    const refused = (lastSent = () => /** @type {any} */ (null)) => {
      const hub = (/** @type {string} */ op) => (op === "console.lastSent" ? lastSent() : []);
      return denyDialog({ subagent: false, env }, { hub, dir: main }) !== "";
    };
    return { main, refused };
  };

  it("refuses a dialog until they type in the session's own tab, never typed in included", () => {
    const sent = () => ago(30);
    expect([null, ago(40), ago(20)].map((typed) => bakery(typed).refused(sent))).toEqual([true, true, false]);
  });

  it("opens it with nothing sent from the console, and not when a slow hub can't say so", () => {
    const { refused } = bakery(null);
    expect(refused()).toBe(false);
    expect(refused(down)).toBe(true);
  });

  it("knows of a message a checkout keeps as a file, for 2 hours", () => {
    const { main, refused } = bakery(null);
    const file = (/** @type {string} */ text, /** @type {number} */ now, via = "console") =>
      createMessage(sessionMailbox(main, "scout", {}), { ...{ from: by, to: "bakery", text, via, now } });
    file("is the oven hot?", Date.now() - 3 * 60 * 60_000);
    file("from a peer", Date.now(), "");
    expect(refused()).toBe(false);
    file("and now?", Date.now() - 60 * 60_000);
    expect(refused()).toBe(true);
  });
});

it("the guard refuses where a config can't be read: the machine's, or the project's, which names the commands", () => {
  const home = testTempDir("away-config-");
  mkdirSync(join(home, ".risa"));
  const { RISA_HUB_URL: _hub, RISA_MACHINE_CONFIG: _machine, ...bare } = process.env;
  const denied = (/** @type {boolean} */ subagent, /** @type {any} */ opts = {}) =>
    JSON.parse(denyDialog({ subagent, env: { ...bare, HOME: home } }, opts) || "null")?.hookSpecificOutput
      .permissionDecision === "deny";
  expect(denied(false)).toBe(false); // no machine config: no hub, so no away mode
  writeFileSync(join(home, ".risa", "machine.json"), "{");
  expect(denied(false)).toBe(true);
  const project = process.env.RISA_CONFIG;
  process.env.RISA_CONFIG = join(home, "gone.json");
  try {
    const hub = () => [{ key: "fleet", record: on(T0) }];
    expect([true, false].map((subagent) => denied(subagent, { hub, dir: home }))).toEqual([true, true]);
  } finally {
    if (project === undefined) delete process.env.RISA_CONFIG;
    else process.env.RISA_CONFIG = project;
  }
});
