// The dispatcher's login check (login-check.ts, RISA-4269): a logged-out account is passed over,
// its lanes leave it, and one question a machine asks for the login. Every account, session and
// topic is fictional; `claude` and `codex` are stubs.
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { answerAsk, createAsk, getAsk } from "../attention/door.ts";
import { headroomAccount, laneAccountStep, usableTarget } from "../scheduling/account-choice.ts";
import { adapterFor, noteLogin } from "../providers/door.ts";
import { runStopFailure } from "../usage/door.ts";
import { tenderFacts } from "../fleet/door.ts";
import { stubScanners } from "../test-support/stub-scanners.ts";
import { pick } from "../scheduling/pick.ts";
import { startAccountOf } from "../scheduling/door.ts";
import { openedOf } from "./step-limits.ts";
import { keepFleetMode } from "../providers/fleet-mode.ts";
import { laneAccountsTick } from "./step-calls-fixture.ts";
import { forgetLogins, loggedInEnv, loginsOf, startHeld } from "./login-check.ts";
import { expiryAsks } from "./login-expiry.ts";
import { LOGGED_IN, loginAsks } from "./step-login.ts";
import { childEnv } from "../test-support/test-env.mjs";
import { testTempDir } from "../test-support/test-temp.mjs";

const NOW = Date.parse("2026-03-04T12:00:00Z");
const ACCOUNTS = [
  { name: "harbor", dir: "/acct/harbor" },
  { name: "lantern", dir: "/acct/lantern" },
];

describe("the account choice with one logged out", () => {
  const loggedOut = new Set(["lantern"]);

  it("passes it over for a start, a lane and an automatic swap", () => {
    const start = headroomAccount({ accounts: ACCOUNTS, loggedOut, now: NOW });
    expect(start?.account.name).toBe("harbor");
    expect(start?.why).toContain("lantern logged out");
    expect(
      headroomAccount({ accounts: ACCOUNTS, loggedOut: new Set(["harbor", "lantern"]), now: NOW }),
    ).toBeNull();
    const swap = { accounts: ACCOUNTS, current: ACCOUNTS[0], drains: {}, state: null, now: NOW };
    expect(usableTarget(swap)?.name).toBe("lantern");
    expect(usableTarget({ ...swap, loggedOut })).toBeNull();
  });

  it("moves its lanes off, and leaves the others", () => {
    const lanes = [
      { name: "prd-dawn", account: "lantern" },
      { name: "prd-dusk", account: "harbor" },
    ];
    const r = laneAccountStep({ lanes, accounts: ACCOUNTS, loggedOut, swapLine: 99, now: NOW });
    expect(r.changes.map((c) => [c.name, c.account])).toEqual([["prd-dawn", "harbor"]]);
    expect(r.lines[0]).toContain("lantern logged out");
  });
});

/** A machine of the two accounts (LOGINS: each folder's answer, changed in place) and Codex for orchestrators. */
function world(/** @type {Record<string, any>} */ config = {}) {
  const root = testTempDir("login-check-");
  const main = join(root, "repo");
  const p = /** @type {any} */ ({
    main,
    usage: join(root, "usage"),
    sessions: join(root, "sessions"),
    asks: join(root, "asks"),
  });
  for (const d of [main, p.usage, p.sessions, p.asks, join(root, "home")]) mkdirSync(d, { recursive: true });
  const machine = join(root, "machine.json");
  writeFileSync(machine, JSON.stringify({ repos: [], accounts: ACCOUNTS, ...config }));
  const env = /** @type {any} */ (
    childEnv({
      PATH: process.env.PATH,
      HOME: join(root, "home"),
      RISA_CONFIG: process.env.RISA_CONFIG,
      RISA_MACHINE_CONFIG: machine,
      RISA_ACCOUNT_STATE: join(root, "account.json"),
      RISA_LOGIN_CHECK: "",
    })
  );
  const logins = /** @type {Record<string, boolean>} */ ({ "/acct/harbor": true, "/acct/lantern": true });
  const codex = { out: "Logged in using ChatGPT", status: 0 };
  const read = (/** @type {number} */ now = NOW, /** @type {string[]} */ used = []) => {
    forgetLogins();
    const r = loginsOf(main, {
      env,
      now,
      used,
      runs: {
        claude: ({ env: e }) => ({
          status: 0,
          out: JSON.stringify({ loggedIn: logins[e.CLAUDE_CONFIG_DIR ?? ""] }),
        }),
        codex: () => codex,
      },
    });
    if (!r) throw new Error("the check is off");
    return r;
  };
  const record = (/** @type {string} */ name, /** @type {Record<string, any>} */ extra) =>
    writeFileSync(join(p.sessions, `${name}.json`), JSON.stringify({ managed: true, ...extra }));
  const accountOf = (/** @type {string} */ name) =>
    JSON.parse(readFileSync(join(p.sessions, `${name}.json`), "utf8")).account;
  return { root, main, p, env, logins, codex, read, record, accountOf };
}

/** Whether a program's own account is logged out. */
const ownOut = (/** @type {any} */ r) =>
  r.all.some((/** @type {any} */ l) => l.own === "codex" && l.loggedIn === false);

describe("the logins of a tick", () => {
  it("says which accounts are out, the one sessions open on, and Codex's only when a role runs on it", () => {
    const w = world();
    w.logins["/acct/harbor"] = false;
    const r = w.read();
    expect([[...r.loggedOut], r.of("prd").name, r.of("prd").out, r.of("prd").follows, ownOut(r)]).toEqual([
      ["harbor"],
      "harbor",
      true,
      true,
      false,
    ]);
    expect(r.all.map((l) => l.name)).toEqual(["harbor", "lantern"]);

    const c = world({ agents: { orchestrator: { cli: "codex", model: "gpt-test" } } });
    Object.assign(c.codex, { out: "Not logged in", status: 1 });
    expect([ownOut(c.read()), c.read().of("prd").out]).toEqual([true, false]);
    // One only a lander's setting names, by its model (RISA-5425).
    const l = world();
    Object.assign(l.codex, { out: "Not logged in", status: 1 });
    expect([ownOut(l.read(NOW, ["codex"])), ownOut(l.read())]).toEqual([true, false]);
  });

  it("checks the default account of a machine that names none, and nothing when off", () => {
    const w = world({ accounts: undefined });
    const run = () => ({ status: 0, out: JSON.stringify({ loggedIn: false }) });
    forgetLogins();
    const r = loginsOf(w.main, { env: w.env, now: NOW, runs: { claude: run } });
    expect(r?.of("prd")).toEqual({ name: "default", out: true, follows: false, record: false });
    expect(
      loginsOf(w.main, { env: { ...w.env, RISA_LOGIN_CHECK: "off" }, now: NOW, runs: { claude: run } }),
    ).toBeNull();
  });

  it("opens a start on the logged-in account, and holds it when there is none", () => {
    const w = world();
    w.logins["/acct/harbor"] = false;
    const start = () => {
      const logins = w.read();
      const acct = /** @type {any} */ ({ account: "/acct/harbor", logins });
      const opens = () => openedOf(startAccountOf(w.p, { fleet: null, env: w.env, now: NOW, acct }));
      return [opens()?.account.name, startHeld(logins, "prd", opens), loggedInEnv(w.env, logins)];
    };
    const [name, held, helper] = start();
    expect([name, held, helper.RISA_CLAUDE_CONFIG_DIR]).toEqual(["lantern", null, "/acct/lantern"]);
    w.logins["/acct/lantern"] = false;
    const [none, why] = start();
    expect(none).toBeUndefined();
    expect(why).toContain("CLAUDE_CONFIG_DIR=/acct/harbor claude auth login");
  });

  it("judges each role by the account the repo pins it to", () => {
    const w = world();
    const pins = { orchestrator: "/acct/harbor", planner: "/acct/lantern" };
    const repos = [{ path: w.main, claudeConfigDir: pins }];
    writeFileSync(w.env.RISA_MACHINE_CONFIG, JSON.stringify({ repos, accounts: ACCOUNTS }));
    w.logins["/acct/harbor"] = false;
    const logins = w.read();
    // A pinned role takes no other account.
    expect(startHeld(logins, "prd", () => ACCOUNTS[1])).toContain("harbor is logged out");
    expect(startHeld(logins, "plan")).toBeNull();
    const row = (/** @type {string} */ state) => ({
      topic: "dawn",
      state,
      flags: [],
      after: [],
      hot: [],
      waiting: 1,
    });
    const facts = { sessions: [], worktrees: [], asks: [], loginHeld: { prd: "harbor is logged out" } };
    expect(pick(/** @type {any} */ ({ ...facts, rows: [row("to-write")] })).action).toBe("plan");
    expect(pick(/** @type {any} */ ({ ...facts, rows: [row("planned")] })).action).toBe("none");
  });

  it("judges the tender and the coordinator by the backlog's pin, as they launch", () => {
    const w = world();
    const repos = [{ path: w.main, claudeConfigDir: { default: "/acct/harbor", backlog: "/acct/lantern" } }];
    writeFileSync(w.env.RISA_MACHINE_CONFIG, JSON.stringify({ repos, accounts: ACCOUNTS }));
    w.logins["/acct/harbor"] = false;
    const logins = w.read();
    const held = ["backlog", "tender", "coordinator", "prd"].map((k) => Boolean(startHeld(logins, k)));
    expect(held).toEqual([false, false, false, true]);
  });

  it("under a fleet lock no kind follows the current account, and the locked one logged out holds its starts (RISA-2660)", () => {
    const w = world();
    expect(w.read().of("plan")).toMatchObject({ name: "harbor", follows: true });
    w.env.RISA_HUB_URL = "postgres://fictional.invalid/login-check-lock";
    const row = { mode: "fleet-locked", account: "lantern", why: "drain it", at: "2026-12-01T09:00:00Z" };
    keepFleetMode(w.env, /** @type {any} */ (row));
    for (const kind of ["prd", "plan", "hotfix"])
      expect(w.read().of(kind), kind).toMatchObject({ name: "lantern", follows: false, out: false });
    w.logins["/acct/lantern"] = false;
    const logins = w.read();
    // Harbor is logged in and has room: nothing leaves the locked account for it.
    for (const kind of ["prd", "plan", "hotfix"])
      expect(
        startHeld(logins, kind, () => ({ account: ACCOUNTS[0] })),
        kind,
      ).toContain("lantern is logged out");
    // The push helper stays off harbor too.
    expect(loggedInEnv(w.env, logins).RISA_CLAUDE_CONFIG_DIR).toBeUndefined();
  });

  it("under a fleet lock a dead session's reopen is judged on its record's account, as it opens (RISA-2660)", () => {
    const w = world();
    w.env.RISA_HUB_URL = "postgres://fictional.invalid/login-check-record";
    const row = { mode: "fleet-locked", account: "lantern", why: "drain it", at: "2026-12-01T09:00:00Z" };
    keepFleetMode(w.env, /** @type {any} */ (row));
    expect(w.read().of("prd")).toMatchObject({ name: "lantern", follows: false, record: true });
    // Recorded on harbor, which is logged out: held, though the locked account is logged in.
    w.logins["/acct/harbor"] = false;
    expect(startHeld(w.read(), "prd", () => null, "harbor")).toContain("harbor is logged out");
    expect(startHeld(w.read(), "prd")).toBeNull();
    // The locked account logged out: one recorded on logged-in harbor still reopens there.
    Object.assign(w.logins, { "/acct/harbor": true, "/acct/lantern": false });
    expect(startHeld(w.read(), "prd", () => null, "harbor")).toBeNull();
    expect(startHeld(w.read(), "prd")).toContain("lantern is logged out");
  });

  it("machine-locked holds the start rather than leave the machine's account", () => {
    const w = world({ accountMode: "machine-locked" });
    w.logins["/acct/harbor"] = false;
    const logins = w.read();
    const acct = /** @type {any} */ ({ account: "/acct/harbor", logins });
    const opens = () => openedOf(startAccountOf(w.p, { fleet: null, env: w.env, now: NOW, acct }));
    expect(startHeld(logins, "prd", opens)).toContain("harbor is logged out");
    // A dead session reopens on its own account, whatever the machine's.
    expect(startHeld(logins, "prd", opens, "lantern")).toBeNull();
    expect(startHeld(logins, "prd", opens, "harbor")).toContain("harbor is logged out");
  });

  it("moves the dead lanes and planners on it too, one with no account of its own included", () => {
    const w = world();
    const dead = { pid: 999_999, started: "2026-01-01T00:00:00Z", ended: "2026-01-01T01:00:00Z" };
    w.record("prd-dawn", { ...dead, kind: "prd", topic: "dawn", account: "harbor" });
    w.record("plan-dusk", { ...dead, kind: "plan", topic: "dusk" });
    w.record("prd-noon", { ...dead, kind: "prd", topic: "noon", account: "lantern" });
    w.record("backlog", { ...dead, kind: "backlog" });
    const move = () =>
      laneAccountsTick(w.p, {
        fleet: null,
        env: w.env,
        now: NOW,
        acct: /** @type {any} */ ({ account: "/acct/harbor", logins: w.read() }),
        dryRun: false,
      });
    expect(move()).toEqual([]);
    w.logins["/acct/harbor"] = false;
    expect(move()).toHaveLength(2);
    expect(["prd-dawn", "plan-dusk", "prd-noon", "backlog"].map(w.accountOf)).toEqual([
      "lantern",
      "lantern",
      "lantern",
      undefined,
    ]);
    expect(move()).toEqual([]);
  });
});

/** One dispatcher's step over W; its asks in the folder ASKS. */
const stepper = (/** @type {ReturnType<typeof world>} */ w, asks = w.p.asks) => {
  const told = /** @type {string[]} */ ([]);
  const filed = /** @type {string[]} */ ([]);
  let fails = false;
  mkdirSync(asks, { recursive: true });
  const step = (/** @type {number} */ now = NOW) =>
    loginAsks(w.read(now), {
      asks,
      env: w.env,
      now,
      machine: "quay",
      sessions: (l) => (l.name === "harbor" ? ["prd-dawn"] : []),
      file: (text, options) => {
        if (fails) return null;
        const { id } = createAsk(asks, { kind: "question", topic: "login", text, options, waits: true });
        filed.push(id);
        return id;
      },
      tell: (t) => told.push(t),
      out: () => {},
    });
  return { step, told, filed, asks, fail: (/** @type {boolean} */ v) => (fails = v) };
};

describe("the login question", () => {
  it("is asked once a machine, names the login line and the stuck sessions, and closes itself", () => {
    const w = world();
    w.logins["/acct/harbor"] = false;
    const one = stepper(w);
    const two = stepper(w, join(w.root, "asks-two"));
    one.step();
    one.step();
    two.step();
    expect([one.filed.length, one.told.length, two.filed.length]).toEqual([1, 1, 0]);
    const ask = getAsk(one.asks, one.filed[0]);
    expect(ask?.text).toContain("CLAUDE_CONFIG_DIR=/acct/harbor claude auth login");
    expect(ask?.text).toContain("prd-dawn");
    // The other project's dispatcher finds it logged in first: it closes the first one's question.
    w.logins["/acct/harbor"] = true;
    two.step(NOW + 60_000);
    expect(getAsk(one.asks, one.filed[0])?.doneAt).toBeTruthy();
    // A new incident is a new question.
    w.logins["/acct/harbor"] = false;
    one.step();
    expect(one.filed).toHaveLength(2);
  });

  it("isn't closed by another dispatcher's login read before the logout", () => {
    const w = world();
    const stale = w.read(NOW - 60_000);
    w.logins["/acct/harbor"] = false;
    const s = stepper(w);
    s.step();
    loginAsks(stale, {
      asks: s.asks,
      env: w.env,
      now: NOW + 1000,
      machine: "quay",
      sessions: () => [],
      file: () => null,
      tell: () => {},
      out: () => {},
    });
    expect(getAsk(s.asks, s.filed[0])?.doneAt).toBeFalsy();
    s.step(NOW + 2000);
    expect(s.filed).toHaveLength(1);
  });

  it("is asked again when the answer says logged in and the account still isn't", () => {
    const w = world();
    w.logins["/acct/harbor"] = false;
    const s = stepper(w);
    s.step();
    answerAsk(s.asks, s.filed[0], LOGGED_IN);
    for (let i = 0; i < 3; i++) s.step();
    expect(s.filed).toHaveLength(2);
  });

  it("that couldn't be filed is tried again at the next tick", () => {
    const w = world();
    w.logins["/acct/harbor"] = false;
    const s = stepper(w);
    s.fail(true);
    s.step();
    expect([s.filed, s.told]).toEqual([[], []]);
    s.fail(false);
    s.step();
    expect(s.filed).toHaveLength(1);
  });
});

describe("a login that runs out (RISA-5320)", () => {
  const DAY = 24 * 3_600_000;
  /** Each step's questions in W, harbor's login running out at EXPIRES. */
  const warner = (/** @type {ReturnType<typeof world>} */ w) => {
    const filed = /** @type {string[]} */ ([]);
    const asks = w.p.asks;
    const step = (/** @type {number | undefined} */ expiresAt, now = NOW, /** @type {object} */ more = {}) =>
      expiryAsks(
        /** @type {any} */ ({
          all: [{ name: "harbor", loggedIn: true, at: now, line: "log in to harbor", expiresAt, ...more }],
        }),
        {
          asks,
          env: w.env,
          now,
          machine: "quay",
          file: (text, options) => {
            const { id } = createAsk(asks, { kind: "question", topic: "login", text, options, waits: true });
            filed.push(id);
            return id;
          },
          tell: () => {},
          out: () => {},
        },
      );
    return { step, filed, ask: (/** @type {number} */ i) => getAsk(asks, /** @type {string} */ (filed[i])) };
  };

  it("is asked about days before and once more near its end, and closes when the date moves", () => {
    const { step, filed, ask } = warner(world());
    const end = NOW + 5 * DAY;
    step(end);
    expect(filed).toEqual([]);
    step(end, NOW + 2 * DAY);
    step(end, NOW + 2 * DAY + 60_000);
    expect(filed).toHaveLength(1);
    for (const said of ["harbor", "quay", "log in to harbor"]) expect(ask(0)?.text).toContain(said);
    step(end, NOW + 4 * DAY);
    step(end, NOW + 4 * DAY + 60_000);
    expect(filed).toHaveLength(2);
    expect(ask(0)?.doneAt).toBeTruthy();
    expect(ask(1)?.doneAt).toBeFalsy();
    step(end + 30 * DAY, NOW + 4 * DAY + 120_000);
    expect(ask(1)?.doneAt).toBeTruthy();
    // Another dispatcher still keeps the old answer: nothing is asked again.
    step(end, NOW + 4 * DAY + 180_000, { at: NOW + 4 * DAY });
    expect(filed).toHaveLength(2);
    // The new login's own end is asked about in its turn.
    step(end + 30 * DAY, NOW + 33 * DAY);
    expect(filed).toHaveLength(3);
  });

  it("warns of nothing with no date or an unread login, and leaves a logged-out one to its own question", () => {
    const { step, filed, ask } = warner(world());
    step(undefined);
    step(NOW + DAY, NOW, { loggedIn: null });
    expect(filed).toEqual([]);
    step(NOW + DAY);
    step(NOW + DAY, NOW + 60_000, { loggedIn: null });
    expect(ask(0)?.doneAt).toBeFalsy();
    step(undefined, NOW + 120_000, { loggedIn: false });
    expect(ask(0)?.doneAt).toBeTruthy();
    expect(filed).toHaveLength(1);
  });

  it("takes the date from the status, one that is no date as none", () => {
    const w = world();
    const read = (/** @type {unknown} */ loginExpiresAt) => {
      forgetLogins();
      const status = { status: 0, out: JSON.stringify({ loggedIn: true, loginExpiresAt }) };
      return loginsOf(w.p.main, { env: w.env, now: NOW, runs: { claude: () => status } })?.all[0]?.expiresAt;
    };
    expect(read("2026-03-06T12:00:00.000Z")).toBe(NOW + 2 * DAY);
    expect([read(null), read("soon"), read(undefined)]).toEqual([undefined, undefined, undefined]);
  });
});

describe("an account refused while its status reads logged in (RISA-4275, RISA-4276)", () => {
  /** harbor's session PRD-DAWN stops on ERROR at NOW. */
  const stops = (/** @type {ReturnType<typeof world>} */ w, /** @type {string} */ error, now = NOW) =>
    runStopFailure(JSON.stringify({ hook_event_name: "StopFailure", session_id: "fictional", error }), {
      env: {
        ...w.env,
        CLAUDE_CONFIG_DIR: "/acct/harbor",
        RISA_SESSIONS_DIR: w.p.sessions,
        RISA_SESSION_NAME: "prd-dawn",
      },
      pidOf: () => 99_999_999,
      now,
    });
  const out = (/** @type {ReturnType<typeof world>} */ w) => [...w.read().loggedOut];

  it.each(["authentication_failed", "billing_error"])("%s holds it and asks once", (error) => {
    const w = world();
    const s = stepper(w);
    stops(w, error);
    stops(w, error, NOW + 1000);
    expect(out(w)).toEqual(["harbor"]);
    for (let i = 1; i < 4; i++) s.step(NOW + i * 600_000);
    expect(s.filed).toHaveLength(1);
    expect(getAsk(s.asks, s.filed[0])?.doneAt).toBeFalsy();
  });

  it("a rate limit only stalls the session", () => {
    const w = world();
    expect(stops(w, "rate_limit")).toBe(true);
    expect(out(w)).toEqual([]);
  });

  it("the answer clears it, and a refusal after the answer is asked about again", () => {
    const w = world();
    const s = stepper(w);
    stops(w, "authentication_failed", Date.now() - 60_000);
    s.step();
    answerAsk(s.asks, s.filed[0], LOGGED_IN);
    s.step();
    expect(out(w)).toEqual([]);
    for (let i = 0; i < 2; i++) s.step(Date.now() + 60_000);
    expect(s.filed).toHaveLength(1);

    stops(w, "authentication_failed", Date.now() + 120_000);
    s.step(Date.now() + 130_000);
    expect(s.filed).toHaveLength(2);
    // Refused once more after this answer, before a tick read it.
    answerAsk(s.asks, s.filed[1], LOGGED_IN);
    stops(w, "authentication_failed", Date.now() + 180_000);
    for (let i = 0; i < 2; i++) s.step(Date.now() + 190_000);
    expect(out(w)).toEqual(["harbor"]);
    expect(s.filed).toHaveLength(3);
  });

  it("holds a program with its own account too, until the answer or a good turn (RISA-4289)", () => {
    const w = world({ agents: { orchestrator: { cli: "codex", model: "gpt-test" } } });
    const s = stepper(w);
    const key = adapterFor("codex").account.key(w.env);
    const refuse = (/** @type {number} */ at) =>
      noteLogin(w.env, key, { refusedAt: at, error: "authentication_failed" });
    refuse(Date.now() - 60_000);
    expect(ownOut(w.read())).toBe(true);
    expect(adapterFor("codex").account.refusal(null, { env: w.env })).toContain("codex login");
    s.step();
    expect(getAsk(s.asks, s.filed[0])?.text).toContain("had its login refused");
    answerAsk(s.asks, s.filed[0], LOGGED_IN);
    s.step();
    expect(ownOut(w.read())).toBe(false);

    refuse(Date.now() + 60_000);
    expect(ownOut(w.read())).toBe(true);
    noteLogin(w.env, key, { goodAt: Date.now() + 61_000 });
    expect(ownOut(w.read())).toBe(false);

    // With nothing left here that runs on it, a refusal is still asked about: it holds a start by hand.
    const idle = world();
    noteLogin(idle.env, adapterFor("codex").account.key(idle.env), { refusedAt: Date.now(), error: "x" });
    expect(ownOut(idle.read())).toBe(true);
    // Once a good turn clears it, its question closes by itself (RISA-6267), and it is listed no more.
    const asked = stepper(idle);
    asked.step();
    expect(asked.filed).toHaveLength(1);
    noteLogin(idle.env, adapterFor("codex").account.key(idle.env), { goodAt: Date.now() + 1000 });
    asked.step(NOW + 60_000);
    expect(getAsk(asked.asks, asked.filed[0])?.doneAt).toBeTruthy();
    expect(idle.read(NOW + 120_000)?.all.some((l) => l.own === "codex")).toBe(false);
  });

  /** The tender's scan over one session, its transcript in the home's own account folder. */
  const tended = () => {
    const w = world({ accounts: undefined });
    const dir = join(w.env.HOME, ".claude", "projects", "-fictional");
    mkdirSync(dir, { recursive: true });
    const transcript = join(dir, "dawn.jsonl");
    const iso = (/** @type {number} */ at) => new Date(at).toISOString();
    const add = (/** @type {Record<string, any>[]} */ ...lines) =>
      appendFileSync(transcript, lines.map((l) => `${JSON.stringify(l)}\n`).join(""));
    const user = (/** @type {number} */ at) =>
      add({ type: "user", timestamp: iso(at), message: { content: "set sail" } });
    const text = [{ type: "text", text: "a line" }];
    const refused = (/** @type {number} */ at) =>
      add({
        type: "assistant",
        timestamp: iso(at),
        isApiErrorMessage: true,
        error: "authentication_failed",
        message: { id: `e${at}`, model: "<synthetic>", content: text },
      });
    const good = (/** @type {number} */ at) =>
      add({
        type: "assistant",
        timestamp: iso(at),
        message: { id: `m${at}`, model: "model-test", content: text },
      });
    // A fresh cache each scan: a tender just restarted.
    const scan = () =>
      tenderFacts(stubScanners({ activity: () => [{ name: "prd-dawn", transcript }] }), {
        env: w.env,
        machine: /** @type {any} */ ({ repos: [{ path: w.main }] }),
        accounts: () => [],
        log: () => {},
      });
    const held = () => {
      forgetLogins();
      const run = () => JSON.stringify({ loggedIn: true });
      return loginsOf(w.main, { env: w.env, now: NOW, run })?.of("prd").out;
    };
    const clear = (/** @type {number} */ at) => noteLogin(w.env, null, { goodAt: at });
    return { user, refused, good, scan, held, clear };
  };

  it("the transcript's line alone holds it until a later prompt is answered, and never raises it again", () => {
    const t = tended();
    t.user(NOW - 5000);
    t.refused(NOW);
    t.scan();
    expect(t.held()).toBe(true);
    // An answer to a prompt sent before the refusal proves nothing.
    t.good(NOW + 1000);
    t.scan();
    expect(t.held()).toBe(true);
    t.user(NOW + 2000);
    t.scan();
    expect(t.held()).toBe(true);
    t.good(NOW + 3000);
    t.scan();
    expect(t.held()).toBe(false);
    t.scan();
    expect(t.held()).toBe(false);
    t.refused(NOW + 4000);
    t.scan();
    expect(t.held()).toBe(true);
  });

  it("the same line after the answer's clear doesn't raise it again", () => {
    const t = tended();
    t.refused(NOW);
    t.scan();
    t.clear(NOW + 1000);
    t.scan();
    expect(t.held()).toBe(false);
  });
});
