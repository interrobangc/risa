// The start watch (request-decision.ts watchDecision, applyWatch), `session wait` on
// its confirmation, and the dispatcher's step that runs it (dispatch/step-watch.ts
// watchStep), against temporary folders. All names are fictional.
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { listNotices } from "../attention/door.ts";
import { entries, outboxDir } from "../messaging/outbox.ts";
import { START_CONFIRM_MS } from "./liveness.ts";
import { applyWatch, settleRequest, watchDecision } from "./request-decision.ts";
import { createRequest, readRequests, stampRequest } from "./request-store.ts";
import { takeStep } from "../dispatch/step.ts";
import { watchStep } from "../dispatch/step-watch.ts";
import { HANDED } from "../commands/dispatch-front.ts";
import { alive, spawnGroup, tempDir } from "../test-support/test-temp.mjs";
import { scaledWait } from "../test-support/test-limits.mjs";

const HERE = new URL(".", import.meta.url).pathname;
const T = Date.parse("2026-11-22T12:00:00Z");
const iso = (/** @type {number} */ ms) => new Date(ms).toISOString();
/** A record's stamp, to the second as session.sh writes it. */
const sec = (/** @type {number} */ ms) => iso(ms).replace(/\.\d+Z$/, "Z");
const MIN = 60_000;

/** An opened request for backlog-<name>, stamped at OPENING (plus FIELDS). */
const opened = (name, opening = T, fields = {}) => ({
  id: `r${name.length}`,
  kind: "backlog",
  name,
  session: `backlog-${name}`,
  remote: `backlog - ${name}`,
  model: "opus",
  brief: null,
  from: "backlog",
  requestedAt: iso(opening - 1000),
  state: "opened",
  openingAt: iso(opening),
  doneAt: iso(opening + 5000),
  ...fields,
});
const rec = (name, started, fields = {}, live = false) => ({
  name: `backlog-${name}`,
  record: { pid: 4242, kind: "backlog", started: sec(started), ...fields },
  live,
});
const decide = (request, { sessions = [], claims = [], now }) =>
  watchDecision({ requests: [request], sessions, claims, now }).map((d) => d.action);

describe("watchDecision", () => {
  it("confirms a record started after openingAt and live 60 seconds, and one that ended with exit 0", () => {
    const r = opened("tides");
    expect(decide(r, { sessions: [rec("tides", T + 10_000, {}, true)], now: T + 75_000 })).toEqual([
      "confirm",
    ]);
    const quick = rec("tides", T + 10_000, { ended: sec(T + 20_000), exit: 0 });
    expect(decide(r, { sessions: [quick], now: T + 30_000 })).toEqual(["confirm"]);
  });

  it("counts a record started in the same second as openingAt", () => {
    const r = opened("tides", T + 400);
    expect(decide(r, { sessions: [rec("tides", T, {}, true)], now: T + 2 * MIN })).toEqual(["confirm"]);
  });

  // RISA-4453: a live session whose record's pid started before the open (a `claude --bg`
  // session's can) failed 'no session confirmed within 3 minutes, twice' while it ran.
  it("confirms a live record started before openingAt once 60 seconds past the open; still fails with none", () => {
    const early = [rec("tides", T - 5 * MIN, {}, true)];
    expect(decide(opened("tides"), { sessions: early, now: T + 30_000 })).toEqual(["wait"]);
    expect(decide(opened("tides", T, { retried: 1 }), { sessions: early, now: T + 4 * MIN })).toEqual([
      "confirm",
    ]);
    const gone = [rec("tides", T - 5 * MIN, { ended: sec(T - MIN), exit: 0 })];
    expect(decide(opened("tides", T, { retried: 1 }), { sessions: gone, now: T + 4 * MIN })).toEqual([
      "fail",
    ]);
  });

  it("retries a record that ended at once non-zero; confirms one that lived 40 minutes and ended 143", () => {
    const r = opened("tides");
    const dud = rec("tides", T + 5000, { ended: sec(T + 6000), exit: 1 });
    expect(decide(r, { sessions: [dud], now: T + 10_000 })).toEqual(["retry"]);
    const long = rec("tides", T + 5000, { ended: sec(T + 40 * MIN), exit: 143 });
    expect(decide(r, { sessions: [long], now: T + 41 * MIN })).toEqual(["confirm"]);
  });

  it("waits on a live record younger than 60 seconds, even 2m50s after openingAt", () => {
    const young = rec("tides", T + 2 * MIN + 10_000, {}, true);
    expect(decide(opened("tides"), { sessions: [young], now: T + 2 * MIN + 50_000 })).toEqual(["wait"]);
  });

  it("waits inside 3 minutes with nothing, retries past them, fails one already retried", () => {
    expect(decide(opened("tides"), { now: T + 2 * MIN })).toEqual(["wait"]);
    expect(decide(opened("tides"), { now: T + START_CONFIRM_MS + 1000 })).toEqual(["retry"]);
    const again = watchDecision({ requests: [opened("tides", T, { retried: 1 })], now: T + 4 * MIN });
    expect(again.map((d) => d.action)).toEqual(["fail"]);
    expect(again[0].why).toContain("twice");
  });

  it("fails, never reopens, a stamped request hours old with no record", () => {
    const d = watchDecision({ requests: [opened("tides")], now: T + 5 * 60 * MIN });
    expect(d.map((x) => [x.action, x.why])).toEqual([["fail", "no record found; the watch ran late"]]);
  });

  it("waits on a live claim, fails one held past 3 minutes or one whose wrapper died with no record", () => {
    const claim = (live) => ({ name: "backlog-tides", pid: 777, started: sec(T + 2000), live });
    expect(decide(opened("tides"), { claims: [claim(true)], now: T + 2 * MIN })).toEqual(["wait"]);
    const held = watchDecision({ requests: [opened("tides")], claims: [claim(true)], now: T + 4 * MIN });
    expect(held.map((d) => d.action)).toEqual(["fail"]);
    expect(held[0].why).toContain("pid 777");
    // r4812726797: a dead claim with no record is a failure, not a wait to the window's end.
    expect(decide(opened("tides"), { claims: [claim(false)], now: T + 30_000 })).toEqual(["fail"]);
  });

  it("leaves alone an old file without openingAt, and pending, refused, failed and confirmed ones", () => {
    const { openingAt: _o, ...old } = opened("tides");
    const others = [
      old,
      opened("ebb", T, { state: "pending" }),
      opened("flow", T, { state: "refused" }),
      opened("neap", T, { state: "failed" }),
      opened("spring", T, { confirmedAt: iso(T + MIN) }),
    ];
    expect(watchDecision({ requests: others, now: T + 5 * 60 * MIN })).toEqual([]);
  });
});

describe("applyWatch and session wait", () => {
  let root, dir, sessions;
  beforeAll(() => {
    root = realpathSync(tempDir("session-watch-"));
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  beforeEach(() => {
    dir = join(root, "requests");
    sessions = join(root, "sessions");
    rmSync(dir, { recursive: true, force: true });
    rmSync(sessions, { recursive: true, force: true });
    mkdirSync(sessions, { recursive: true });
  });
  const stored = (id) => JSON.parse(readFileSync(join(dir, `${id}.json`), "utf8"));
  const openNow = (name, now) => {
    const r = createRequest(dir, { name, now });
    stampRequest(dir, r.id, now);
    settleRequest(dir, r.id, { state: "opened", now });
    return readRequests(dir).find((x) => x.id === r.id);
  };

  it("writes each: confirmed, reopened as pending with retried 1, failed with its why", () => {
    const now = Date.now();
    const a = openNow("ebb", now);
    const b = openNow("flow", now);
    const c = openNow("neap", now);
    const done = applyWatch(
      dir,
      [
        { action: "confirm", request: a, why: "live 60 seconds" },
        { action: "retry", request: b, why: "no session confirmed within 3 minutes" },
        { action: "fail", request: c, why: "no record found; the watch ran late" },
      ],
      now + MIN,
    );
    expect(done).toHaveLength(3);
    expect(stored(a.id)).toMatchObject({ state: "opened", confirmedAt: iso(now + MIN) });
    expect(stored(b.id)).toMatchObject({ state: "pending", retried: 1 });
    expect(stored(c.id)).toMatchObject({ state: "failed", why: "no record found; the watch ran late" });
    // A decision on a file that has moved on since writes nothing.
    expect(applyWatch(dir, [{ action: "fail", request: a, why: "late" }], now + MIN)).toEqual([]);
    expect(stored(a.id).state).toBe("opened");
  });

  it(
    "session wait waits through a retry and exits on the retried session's confirmation",
    async () => {
      const now = Date.now();
      const r = openNow("tides", now);
      const w = spawnGroup(
        "node",
        [join(HERE, "../commands/session-front.ts"), "wait", r.id, "--timeout", "30"],
        {
          env: { ...process.env, RISA_REQUESTS_DIR: dir, RISA_SESSIONS_DIR: sessions },
          limit: 40,
        },
      );
      let stdout = "";
      w.stdout.on("data", (b) => (stdout += b));
      const exit = new Promise((res) => w.on("exit", (code) => res(code)));
      const pause = () => new Promise((res) => setTimeout(res, 1500));
      // Its session died at 30 seconds, non-zero: a miss, retried.
      writeFileSync(
        join(sessions, "backlog-tides.json"),
        JSON.stringify({ pid: 1, started: sec(now), ended: sec(now + 30_000), exit: 1 }),
      );
      await pause();
      const died = rec("tides", now, { ended: sec(now + 30_000), exit: 1 });
      applyWatch(
        dir,
        watchDecision({ requests: readRequests(dir), sessions: [died], now: now + 31_000 }),
        now,
      );
      expect(stored(r.id)).toMatchObject({ state: "pending", retried: 1 });
      await pause();
      stampRequest(dir, r.id, now + 60_000);
      settleRequest(dir, r.id, { state: "opened", now: now + 60_000 });
      await pause();
      const reopened = stored(r.id);
      const live = rec("tides", now + 61_000, {}, true);
      applyWatch(
        dir,
        watchDecision({ requests: [reopened], sessions: [live], now: now + 3 * MIN }),
        now + 3 * MIN,
      );
      expect(await exit).toBe(0);
      expect(stdout.trim()).toBe("confirmed");
    },
    scaledWait(30_000),
  );
});

describe("the tick's watch step", () => {
  let root;
  beforeAll(() => {
    root = realpathSync(tempDir("session-watch-step-"));
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  const setup = (name) => {
    const at = join(root, name);
    const p = {
      requests: join(at, "requests"),
      sessions: join(at, "sessions"),
      notices: join(at, "notices"),
    };
    for (const d of Object.values(p)) mkdirSync(d, { recursive: true });
    return p;
  };
  const opener = (p, name, now) => {
    const r = createRequest(p.requests, { name, from: "backlog", now });
    stampRequest(p.requests, r.id, now);
    settleRequest(p.requests, r.id, { state: "opened", now });
    return r.id;
  };
  const step = (p, { now, records = [], retry = true, dryRun = false }) => {
    const g = /** @type {any} */ ({ facts: { now }, records });
    const mode = { dryRun, paused: false, limited: !retry, notLead: null, workOff: null, hubDown: false };
    const facts = { p: /** @type {any} */ (p), g, env: process.env, every: 60, mode, handed: HANDED };
    const { result, lines } = takeStep(watchStep, facts, {});
    return { acted: result, lines };
  };
  const state = (p, id) => JSON.parse(readFileSync(join(p.requests, `${id}.json`), "utf8"));
  const notices = (p) => listNotices(p.notices, { now: Date.now() }).map((n) => n.text);

  it("files one notice for a failure and none for a retry", () => {
    const p = setup("fail-retry");
    const now = Date.now();
    const failing = opener(p, "ebb", now - 4 * MIN);
    writeFileSync(join(p.requests, `${failing}.json`), JSON.stringify({ ...state(p, failing), retried: 1 }));
    const retrying = opener(p, "flow", now - 4 * MIN);
    expect(step(p, { now }).acted).toBe(true);
    expect(state(p, failing).state).toBe("failed");
    expect(state(p, retrying)).toMatchObject({ state: "pending", retried: 1 });
    const n = notices(p);
    expect(n).toHaveLength(1);
    expect(n[0]).toContain(failing);
  });

  it("with retry false still confirms and fails, and leaves a due retry opened", () => {
    const p = setup("limited");
    const now = Date.now();
    const ok = opener(p, "ebb", now - 2 * MIN);
    const late = opener(p, "flow", now - 5 * 60 * MIN);
    const due = opener(p, "neap", now - 4 * MIN);
    const records = [rec("ebb", now - 2 * MIN + 1000, {}, true)];
    step(p, { now, records, retry: false });
    expect(state(p, ok).confirmedAt).toBeTruthy();
    expect(state(p, late).state).toBe("failed");
    expect(state(p, due)).toMatchObject({ state: "opened" });
    expect(state(p, due).retried).toBeUndefined();
    expect(notices(p)).toHaveLength(1);
  });

  it("fails a claim held by a live wrapper past 3 minutes, and leaves its wrapper running", () => {
    const p = setup("claim");
    const now = Date.now();
    const id = opener(p, "tides", now - 1000);
    const wrapper = spawnGroup("sleep", ["30"], { stdio: "ignore", limit: 60 });
    writeFileSync(
      join(p.sessions, "backlog-tides.pending"),
      JSON.stringify({ pid: wrapper.pid, started: new Date(now).toISOString() }),
    );
    step(p, { now: now + 4 * MIN });
    expect(state(p, id).state).toBe("failed");
    expect(state(p, id).why).toContain(`pid ${wrapper.pid}`);
    expect(alive(wrapper.pid)).toBe(true);
  });

  it("samples a claim's wrapper with the clock of its ps read, not the tick's older now (RISA-2208)", () => {
    const p = setup("stale-now");
    const real = Date.now();
    const id = opener(p, "tides", real - 150_000);
    const wrapper = spawnGroup("sleep", ["30"], { stdio: "ignore", limit: 60 });
    writeFileSync(
      join(p.sessions, "backlog-tides.pending"),
      JSON.stringify({ pid: wrapper.pid, started: new Date(real).toISOString() }),
    );
    // The tick read its facts two minutes before this step ran: the wrapper is still live.
    step(p, { now: real - 2 * MIN });
    expect(state(p, id).state).toBe("opened");
  });

  it("with no readable process table only confirms: no retry, no fail (RISA-2208)", () => {
    const p = setup("no-ps");
    const now = Date.now();
    const due = opener(p, "flow", now - 4 * MIN);
    const claimed = opener(p, "neap", now - 1000);
    writeFileSync(
      join(p.sessions, "backlog-neap.pending"),
      JSON.stringify({ pid: process.pid, started: new Date(now).toISOString() }),
    );
    const ok = opener(p, "ebb", now - 2 * MIN);
    const records = [rec("ebb", now - 2 * MIN + 1000, { ended: sec(now - 10_000), exit: 0 })];
    const fakeBin = join(root, "no-ps-bin");
    mkdirSync(fakeBin, { recursive: true });
    writeFileSync(join(fakeBin, "ps"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    const path = process.env.PATH;
    process.env.PATH = `${fakeBin}:${path}`;
    try {
      step(p, { now: now + 4 * MIN, records });
    } finally {
      process.env.PATH = path;
    }
    expect(state(p, ok).confirmedAt).toBeTruthy();
    expect(state(p, due)).toMatchObject({ state: "opened" });
    expect(state(p, due).retried).toBeUndefined();
    expect(state(p, claimed).state).toBe("opened");
    expect(notices(p)).toHaveLength(0);
  });

  it("a dry run writes nothing", () => {
    const p = setup("dry");
    const now = Date.now();
    const id = opener(p, "tides", now - 4 * MIN);
    const { lines } = step(p, { now, dryRun: true });
    expect(lines.join("\n")).toContain("would retry");
    expect(state(p, id).state).toBe("opened");
  });
});

describe("the coordinator's mailbox (RISA-2230)", () => {
  let root;
  beforeAll(() => {
    root = realpathSync(tempDir("session-watch-tell-"));
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  /** A main checkout with the fixture's config and a backlog record (the own route is local), its folders, and an env for send. */
  const project = (name) => {
    const main = join(root, name);
    const p = {
      main,
      sessions: join(main, ".loops", ".sessions"),
      requests: join(main, ".loops", ".requests"),
      notices: join(main, ".loops", ".notices"),
    };
    mkdirSync(join(main, ".git"), { recursive: true });
    for (const d of [p.sessions, p.requests, p.notices]) mkdirSync(d, { recursive: true });
    const config = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    writeFileSync(join(main, "risa.json"), JSON.stringify({ ...config, name: "sample" }));
    writeFileSync(
      join(p.sessions, "backlog.json"),
      JSON.stringify({ pid: 1, kind: "backlog", ended: "2026-11-22T09:00:00Z", exit: 0 }),
    );
    writeFileSync(join(root, `${name}.machine.json`), JSON.stringify({ repos: [{ path: main }] }));
    const env = {
      ...process.env,
      HOME: join(root, `${name}-home`),
      RISA_CONFIG: join(main, "risa.json"),
      RISA_MACHINE_CONFIG: join(root, `${name}.machine.json`),
      RISA_MACHINE_NAME: "mac-a",
      RISA_INBOX_STORE: join(root, `${name}-clones`),
      RISA_MESSAGES_DIR: join(root, `${name}-box`),
      RISA_SESSION_NAME: "",
      // Nothing listens on port 1: every send queues in HOME's outbox.
      RISA_HUB_URL: "postgres://fleet:secret@127.0.0.1:1/fleet",
      RISA_MACHINE_KEY: join(root, `${name}.key`),
    };
    // The texts of the signed envelopes the sends queued in HOME's outbox (the hub is dead), oldest first.
    const box = () =>
      entries({ dir: outboxDir(env) })
        .sort((a, b) => a.sentAt.localeCompare(b.sentAt))
        .map((m) => m.text);
    return { p, env, box };
  };
  const step = (p, env, { now, records = [] }) => {
    const g = /** @type {any} */ ({ facts: { now }, records });
    const mode = {
      dryRun: false,
      paused: false,
      limited: false,
      notLead: null,
      workOff: null,
      hubDown: false,
    };
    const facts = { p: /** @type {any} */ (p), g, env, every: 60, mode, handed: HANDED };
    return takeStep(watchStep, facts, {}).result;
  };

  it("tells what an earlier tick was cut off from telling, and once", () => {
    const { p, env, box } = project("cutoff");
    const now = Date.now();
    const r = createRequest(p.requests, { name: "tides", from: "coordinator", now: now - 4 * MIN });
    settleRequest(p.requests, r.id, { state: "failed", why: "twice", untold: "failed", now });
    // The send refused: kept as untold.
    step(p, { ...env, RISA_CONFIG: join(root, "none.json") }, { now });
    expect(box()).toEqual([]);
    step(p, env, { now: now + MIN });
    step(p, env, { now: now + 2 * MIN });
    expect(box()).toHaveLength(1);
    const stored = JSON.parse(readFileSync(join(p.requests, `${r.id}.json`), "utf8"));
    expect([stored.untold, stored.tellFailed]).toEqual([undefined, undefined]);
  });

  it("tells a failed request of the coordinator's once, with its why and the retry", () => {
    const { p, env, box } = project("failed");
    const now = Date.now();
    const r = createRequest(p.requests, { name: "tides", from: "coordinator", now: now - 4 * MIN });
    stampRequest(p.requests, r.id, now - 4 * MIN);
    settleRequest(p.requests, r.id, { state: "opened", now: now - 4 * MIN });
    const file = join(p.requests, `${r.id}.json`);
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), retried: 1 }));
    step(p, env, { now });
    step(p, env, { now: now + MIN });
    const sent = box();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain(r.id);
    expect(sent[0]).toContain("never started");
    expect(sent[0]).toContain("twice");
    expect(sent[0]).toContain("session request backlog tides");
  });

  it("tells a refused request of the coordinator's that later shows live once that it came up; another's never", () => {
    const { p, env, box } = project("came-up");
    const now = Date.now();
    const refusedAt = (name, from) => {
      const r = createRequest(p.requests, { name, from, now: now - 2 * MIN });
      stampRequest(p.requests, r.id, now - 2 * MIN);
      settleRequest(p.requests, r.id, { state: "refused", why: "no start in 20s", now: now - 2 * MIN });
      return r.id;
    };
    const id = refusedAt("tides", "coordinator");
    refusedAt("ebb", "backlog");
    const unmarked = { interactive: false };
    // Live, but started before the opener ran: not this request's session.
    expect(step(p, env, { now, records: [rec("tides", now - 3 * MIN, unmarked, true)] })).toBe(false);
    // Nor one with no mark: from before there were any, so it talks to the user, as this request doesn't.
    expect(step(p, env, { now, records: [rec("tides", now - MIN, {}, true)] })).toBe(false);
    const records = [rec("tides", now - MIN, unmarked, true), rec("ebb", now - MIN, unmarked, true)];
    expect(step(p, env, { now, records })).toBe(true);
    step(p, env, { now: now + MIN, records });
    const sent = box();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain(`${id} came up after all`);
    expect(sent[0]).toContain("backlog-tides is live");
    expect(sent[0]).toContain("don't open it again");
  });
});
