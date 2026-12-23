// The tag proposal (tag-proposal.ts): the version, the breaking rule, when it is due, and the
// step against a throwaway git repo, a temp asks folder and fictional items.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { answerAsk, getAsk } from "../attention/door.ts";
import { gitInit } from "../test-support/git-init.mjs";
import { createMessage, listMessages, markDone } from "../messaging/messages.ts";
import { settleRequest } from "../sessions/request-decision.ts";
import { createRequest, readRequests } from "../sessions/request-store.ts";
import {
  answerStep,
  boundedGit,
  breakingSince,
  nextVersion,
  proposalDue,
  shipBriefFile,
  shipHeld,
  tagStep,
} from "./tag-proposal.ts";
import { testTempDir } from "../test-support/test-temp.mjs";

const HOUR = 3_600_000;
const T0 = 1_900_000_000_000; // a fictional "now", in ms

describe("nextVersion", () => {
  it("takes the next patch, or the next minor below 1.0 and the next major from 1.0 when breaking", () => {
    expect(nextVersion("v0.1.0", false)).toBe("0.1.1");
    expect(nextVersion("v0.4.2", true)).toBe("0.5.0");
    expect(nextVersion("v1.2.3", false)).toBe("1.2.4");
    expect(nextVersion("v1.2.3", true)).toBe("2.0.0");
  });
});

describe("breakingSince", () => {
  it("reads a `!` subject or a BREAKING CHANGE body line, nothing else", () => {
    expect(breakingSince(["feat(ship)!: a new flag"])).toBe(true);
    expect(breakingSince(["fix!: a change"])).toBe(true);
    expect(breakingSince(["fix(ship): a change\n\nBREAKING CHANGE: the flag is gone"])).toBe(true);
    expect(breakingSince(["fix(ship): a change\n\nno BREAKING CHANGE: here", "feat(x): y (ACME-1)"])).toBe(
      false,
    );
    expect(breakingSince([])).toBe(false);
  });
});

describe("proposalDue", () => {
  const fix = (/** @type {string} */ id, /** @type {number} */ ago) => ({ id, title: id, at: T0 - ago });
  const base = { lastTag: "v0.1.0", breaking: false, open: false, notYet: null, now: T0 };

  it("is null with no fixes", () => {
    expect(proposalDue({ ...base, fixes: [] })).toBeNull();
  });

  it("waits until the newest fix has settled an hour", () => {
    expect(proposalDue({ ...base, fixes: [fix("ACME-1", 3 * HOUR), fix("ACME-2", HOUR / 2)] })).toBeNull();
    expect(proposalDue({ ...base, fixes: [fix("ACME-1", 3 * HOUR), fix("ACME-2", HOUR)] })).toEqual({
      version: "0.1.1",
      ids: ["ACME-1", "ACME-2"],
      breaking: false,
    });
  });

  it("is null while a proposal is open", () => {
    expect(proposalDue({ ...base, open: true, fixes: [fix("ACME-1", 2 * HOUR)] })).toBeNull();
  });

  it("is null when a Not yet saw every fix, and due again for one new fix", () => {
    const seen = ["ACME-1", "ACME-2"];
    const old = [fix("ACME-1", 5 * HOUR), fix("ACME-2", 4 * HOUR)];
    expect(proposalDue({ ...base, notYet: seen, fixes: old })).toBeNull();
    expect(
      proposalDue({ ...base, breaking: true, notYet: seen, fixes: [...old, fix("ACME-3", 2 * HOUR)] }),
    ).toEqual({ version: "0.2.0", ids: ["ACME-1", "ACME-2", "ACME-3"], breaking: true });
  });
});

/** A throwaway repo on `main` tagged v0.1.0, pushed to a bare origin, its commits dated at will. */
function repo() {
  const dir = testTempDir("tag-proposal-");
  const main = join(dir, "repo");
  gitInit(["-q", "-b", "main", main]);
  const git = (/** @type {number} */ at, /** @type {string[]} */ args) =>
    execFileSync("git", args, {
      cwd: main,
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "Test",
        GIT_AUTHOR_EMAIL: "test@example.com",
        GIT_COMMITTER_NAME: "Test",
        GIT_COMMITTER_EMAIL: "test@example.com",
        GIT_AUTHOR_DATE: `@${Math.floor(at / 1000)} +0000`,
        GIT_COMMITTER_DATE: `@${Math.floor(at / 1000)} +0000`,
      },
    });
  const commit = (/** @type {number} */ at, /** @type {string} */ msg) =>
    git(at, ["commit", "-q", "--allow-empty", "--no-verify", "-m", msg]);
  commit(T0 - 10 * 24 * HOUR, "chore: start");
  git(T0, ["tag", "v0.1.0"]);
  const origin = join(dir, "origin.git");
  gitInit(["-q", "--bare", origin]);
  git(T0, ["remote", "add", "origin", origin]);
  git(T0, ["push", "-q", "--no-verify", "origin", "main", "v0.1.0"]);
  const p = {
    main,
    asks: join(dir, "asks"),
    state: join(dir, "state.json"),
    requests: join(dir, "requests"),
  };
  const g = (/** @type {number} */ now = T0) => {
    let state = {};
    try {
      state = JSON.parse(readFileSync(p.state, "utf8"));
    } catch {
      /* none */
    }
    return { state, records: [], facts: { now } };
  };
  return { p, g, git, commit, origin };
}

const items = () => [
  { id: "ACME-1", type: "bug", title: "Doses list empty" },
  { id: "ACME-2", type: "feature", title: "Calendar export", notify: "acme-web" },
  { id: "ACME-3", type: "feature", title: "A new report" },
];
const config = { backlog: { idPrefix: "ACME" } };

/** Two fixes and a feat, landed hours ago. */
function landed() {
  const r = repo();
  r.commit(T0 - 5 * HOUR, "fix(doses): the list fills (ACME-1)");
  r.commit(T0 - 4 * HOUR, "fix(calendar): the export runs (ACME-2)");
  r.commit(T0 - 3 * HOUR, "feat(reports): a new report (ACME-3)");
  return r;
}

/** A pid no process holds: a child that ran and exited. */
const deadPid = () =>
  Number(execFileSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"])); // raw-child: it exits before the call returns, its pid the dead one under test

describe("shipHeld", () => {
  it("is none with no lock or a dead pid's; names the version for a live pid's or an unparsable lock", () => {
    const dir = testTempDir("ship-held-");
    expect(shipHeld(dir)).toBeNull();
    writeFileSync(join(dir, ".lock"), `${deadPid()} 0.1.1\n`);
    expect(shipHeld(dir)).toBeNull();
    writeFileSync(join(dir, ".lock"), `${process.pid} 0.1.1 hook=0\n`);
    expect(shipHeld(dir)).toEqual({ version: "0.1.1", pid: process.pid });
    writeFileSync(join(dir, ".lock"), "garbled 0.1.2\n");
    expect(shipHeld(dir)?.version).toBe("0.1.2");
    writeFileSync(join(dir, ".lock"), "");
    expect(shipHeld(dir)).not.toBeNull();
  });

  // RISA-3861: takeLock refuses while a dead ship's hook lives, so that lock is held too.
  it("holds a dead ship's lock while its hook lives; none once the hook is dead or absent", () => {
    const dir = testTempDir("ship-held-hook-");
    const dead = deadPid();
    writeFileSync(join(dir, ".lock"), `${dead} 0.1.1 hook=${process.pid}\n`);
    expect(shipHeld(dir)).toEqual({ version: "0.1.1", pid: process.pid });
    writeFileSync(join(dir, ".lock"), `${dead} 0.1.1 hook=${deadPid()}\n`);
    expect(shipHeld(dir)).toBeNull();
    writeFileSync(join(dir, ".lock"), `${dead} 0.1.1 hook=0\n`);
    expect(shipHeld(dir)).toBeNull();
    writeFileSync(join(dir, ".lock"), `${dead} 0.1.1\n`);
    expect(shipHeld(dir)).toBeNull();
    writeFileSync(join(dir, ".lock"), `${process.pid} 0.1.1 hook=${deadPid()}\n`);
    expect(shipHeld(dir)).toEqual({ version: "0.1.1", pid: process.pid });
  });
});

describe("tagStep", () => {
  // RISA-2035: a ship run by hand, outside the dispatcher's state, holds the lock.
  it("files nothing while a ship holds the lock, and files once it is released", () => {
    const { p, g } = landed();
    const ships = testTempDir("ships-");
    mkdirSync(ships, { recursive: true });
    writeFileSync(join(ships, ".lock"), `${process.pid} 0.1.1\n`);
    const lines = /** @type {string[]} */ ([]);
    const opts = { env: { RISA_SHIPS_DIR: ships }, out: (l) => lines.push(l), config, items, sessions: [] };
    tagStep(p, g(), opts);
    expect(g().state.tagProposal).toBeUndefined();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("0.1.1");
    rmSync(join(ships, ".lock"));
    tagStep(p, g(), opts);
    expect(g().state.tagProposal).toMatchObject({ version: "0.1.1", ids: ["ACME-1", "ACME-2"] });
  });

  // RISA-3861: a dead ship's live hook still holds the lock (takeLock refuses).
  it("files nothing while a dead ship's hook lives, and files once the hook is dead", () => {
    const { p, g } = landed();
    const ships = testTempDir("ships-hook-");
    mkdirSync(ships, { recursive: true });
    const dead = deadPid();
    writeFileSync(join(ships, ".lock"), `${dead} 0.1.1 hook=${process.pid}\n`);
    const lines = /** @type {string[]} */ ([]);
    const opts = { env: { RISA_SHIPS_DIR: ships }, out: (l) => lines.push(l), config, items, sessions: [] };
    tagStep(p, g(), opts);
    expect(g().state.tagProposal).toBeUndefined();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("0.1.1");
    writeFileSync(join(ships, ".lock"), `${dead} 0.1.1 hook=${deadPid()}\n`);
    tagStep(p, g(), opts);
    expect(g().state.tagProposal).toMatchObject({ version: "0.1.1", ids: ["ACME-1", "ACME-2"] });
  });

  it("an origin that can't be read doesn't stop a due proposal", () => {
    const { p, g, git, origin } = landed();
    git(T0, ["remote", "set-url", "origin", join(origin, "..", "missing.git")]);
    tagStep(p, g(), { env: {}, out: () => {}, config, items, sessions: [] });
    expect(g().state.tagProposal).toMatchObject({ version: "0.1.1", ids: ["ACME-1", "ACME-2"] });
  });

  it("files one question listing the fixes, then nothing while it is open", () => {
    const { p, g } = landed();
    const lines = /** @type {string[]} */ ([]);
    const opts = { env: {}, out: (/** @type {string} */ l) => lines.push(l), config, items, sessions: [] };
    tagStep(p, g(), opts);
    const state = g().state.tagProposal;
    expect(state).toMatchObject({ version: "0.1.1", ids: ["ACME-1", "ACME-2"] });
    const ask = getAsk(p.asks, state.ask);
    expect(ask).toMatchObject({
      kind: "question",
      topic: "risa-tag",
      session: "dispatch",
      options: ["Tag v0.1.1", "Not yet"],
      defaults: false,
      blocks: "no",
      push: "dispatcher",
    });
    expect(ask.text).toContain("ACME-1");
    expect(ask.text).toContain("ACME-2");
    expect(ask.text).not.toContain("ACME-3");

    const filed = /** @type {string[]} */ ([]);
    tagStep(p, g(), { ...opts, createAsk: (_d, a) => (filed.push(a.text), { id: "a99" }) });
    expect(filed).toEqual([]);
    expect(g().state.tagProposal.ask).toBe(state.ask);
  });

  it("files it for the go-between while one is live", () => {
    const { p, g } = landed();
    const sessions = [{ name: "backlog", kind: "backlog", live: true }];
    tagStep(p, g(), { env: {}, out: () => {}, config, items, sessions });
    expect(getAsk(p.asks, g().state.tagProposal.ask).push).toBe("go-between");
  });

  it("isn't due for a fix merged under an hour ago whose slice commit is days older", () => {
    const { p, g, git, commit } = repo();
    git(T0, ["checkout", "-q", "-b", "slice"]);
    commit(T0 - 3 * 24 * HOUR, "fix(doses): the list fills (ACME-1)");
    git(T0, ["checkout", "-q", "main"]);
    git(T0 - HOUR / 4, ["merge", "-q", "--no-ff", "--no-verify", "-m", "fix(doses): land (ACME-1)", "slice"]);
    const lines = /** @type {string[]} */ ([]);
    tagStep(p, g(), { env: {}, out: (l) => lines.push(l), config, items, sessions: [] });
    expect(g().state.tagProposal).toBeUndefined();
    expect(lines).toEqual([]);
    tagStep(
      p,
      { ...g(), facts: { now: T0 + HOUR } },
      { env: {}, out: () => {}, config, items, sessions: [] },
    );
    expect(g().state.tagProposal).toMatchObject({ version: "0.1.1", ids: ["ACME-1"] });
  });

  it("a down hub logs one line, changes no state, and the next tick files it", () => {
    const { p, g } = landed();
    writeFileSync(p.state, `${JSON.stringify({ lastTidy: 1 })}\n`);
    const before = readFileSync(p.state, "utf8");
    const lines = /** @type {string[]} */ ([]);
    const down = () => {
      throw Object.assign(new Error("the hub didn't answer"), { name: "HubDown" });
    };
    const opts = { env: {}, out: (/** @type {string} */ l) => lines.push(l), config, items, sessions: [] };
    tagStep(p, g(), { ...opts, createAsk: down });
    expect(lines).toHaveLength(1);
    expect(readFileSync(p.state, "utf8")).toBe(before);
    tagStep(p, g(), opts);
    expect(g().state.tagProposal).toMatchObject({ version: "0.1.1", ids: ["ACME-1", "ACME-2"] });
  });
});

describe("answerStep", () => {
  /** Two fixes landed, the proposal filed for them; OUT collects the lines. */
  function proposed() {
    const r = landed();
    const lines = /** @type {string[]} */ ([]);
    const out = (/** @type {string} */ l) => lines.push(l);
    tagStep(r.p, r.g(), { env: {}, out: () => {}, config, items, sessions: [] });
    const id = r.g().state.tagProposal.ask;
    return { ...r, id, lines, out };
  }
  const tick = (
    /** @type {ReturnType<typeof proposed>} */ r,
    /** @type {number} */ now,
    /** @type {Record<string, any>} */ more = {},
  ) => answerStep(r.p, r.g(now), { env: {}, out: r.out, sessions: [], now, ...more });

  it("a yes files one ship request, refiles hourly while settled with no tag, then reports and clears", () => {
    const r = proposed();
    answerAsk(r.p.asks, r.id, "Tag v0.1.1");
    tick(r, T0);
    const [req] = readRequests(r.p.requests);
    expect(readRequests(r.p.requests)).toHaveLength(1);
    expect(req).toMatchObject({ name: "ship-v0-1-1", role: "task", model: "sonnet" });
    const brief = readFileSync(/** @type {string} */ (req.brief), "utf8");
    expect(brief).toContain("risa ship 0.1.1 --by user");
    expect(brief).toContain("Unreleased");
    // A task brief: off-path questions to the coordinator, no backlog session's duty.
    expect(brief).toContain("coordinator");
    expect(brief).not.toMatch(/backlog/i);
    // The backlog prompt takes only a `## From the user` heading's lines as the user's word.
    const word = brief.split(/^## From the user\s*$/m)[1] ?? "";
    expect(word).toContain("risa ship 0.1.1 --by user");
    expect(word).toContain("Tag v0.1.1");
    expect(r.g().state.tagProposal.ship).toMatchObject({ version: "0.1.1", via: "request", request: req.id });
    const kept = shipBriefFile(r.p.state, "0.1.1");
    expect(existsSync(kept)).toBe(true);
    expect(r.g().state.tagProposal.ask).toBeUndefined();

    tick(r, T0 + 2 * HOUR); // still pending: nothing filed
    expect(readRequests(r.p.requests)).toHaveLength(1);

    settleRequest(r.p.requests, req.id, { state: "opened", now: T0 });
    tick(r, T0 + HOUR / 2); // under an hour since the filing
    const live = [{ name: "backlog-ship-v0-1-1", live: true }];
    tick(r, T0 + 2 * HOUR, { sessions: live }); // its session still runs
    expect(readRequests(r.p.requests)).toHaveLength(1);

    const signals = /** @type {any[]} */ ([]);
    const signal = (/** @type {any} */ s) => (signals.push(s), { outcome: "sent", lines: [] });
    let at = T0;
    for (const n of [2, 3]) {
      at += HOUR;
      tick(r, at, { signal });
      const reqs = readRequests(r.p.requests);
      expect(reqs).toHaveLength(n);
      settleRequest(r.p.requests, /** @type {any} */ (reqs.at(-1)).id, { state: "opened", now: at });
    }
    expect(signals).toEqual([]);
    const refiled = /** @type {any} */ (readRequests(r.p.requests).at(-1));
    expect(readFileSync(refiled.brief, "utf8")).toMatch(/^## From the user\s*$/m);
    tick(r, at + HOUR / 2, { signal });
    expect(signals).toEqual([]);
    tick(r, at + HOUR, { signal });
    expect(signals).toHaveLength(1);
    expect(signals[0].key).toBe("ship-v0.1.1");
    expect(r.g().state.tagProposal).toBeUndefined();
    expect(existsSync(kept)).toBe(false);
    tick(r, at + 3 * HOUR, { signal });
    expect(signals).toHaveLength(1);
    expect(readRequests(r.p.requests)).toHaveLength(3);
  });

  it("the tag's existence clears the ship, and no proposal comes while the ship runs", () => {
    const r = proposed();
    answerAsk(r.p.asks, r.id, "Tag v0.1.1");
    tick(r, T0);
    const filed = /** @type {string[]} */ ([]);
    const createAsk = (/** @type {any} */ _d, /** @type {any} */ a) => (filed.push(a.text), { id: "a99" });
    tagStep(r.p, r.g(), { env: {}, out: () => {}, config, items, sessions: [], createAsk });
    expect(filed).toEqual([]);
    expect(existsSync(shipBriefFile(r.p.state, "0.1.1"))).toBe(true);
    r.git(T0, ["tag", "v0.1.1"]);
    r.git(T0, ["push", "-q", "--no-verify", "origin", "v0.1.1"]);
    tick(r, T0 + 2 * HOUR);
    expect(r.g().state.tagProposal).toBeUndefined();
    expect(readRequests(r.p.requests)).toHaveLength(1);
    expect(existsSync(shipBriefFile(r.p.state, "0.1.1"))).toBe(false);
  });

  /** A live coordinator, its posts dropped. */
  const coord = { coordinatorLive: () => true, message: () => {} };
  /** A yes a live coordinator held: the tick at the returned time (under `coord`) signals. */
  const spent = (/** @type {ReturnType<typeof proposed>} */ r) => {
    answerAsk(r.p.asks, r.id, "Tag v0.1.1");
    for (let n = 0; n < 3; n++) tick(r, T0 + n * HOUR, coord);
    return T0 + 3 * HOUR;
  };

  // RISA-1878: a lost report must not clear the ship.
  it("a report that errs keeps the ship and says so; a later sent report clears it", () => {
    const r = proposed();
    const at = spent(r);
    const ship = r.g().state.tagProposal.ship;
    r.lines.length = 0;
    tick(r, at, { ...coord, signal: () => ({ outcome: "error", lines: [] }) });
    expect(r.g().state.tagProposal.ship).toEqual(ship);
    expect(r.lines).toEqual(["tag v0.1.1: the report didn't go (error); trying again next tick"]);
    tick(r, at + 60_000, { ...coord, signal: () => ({ outcome: "sent", lines: [] }) });
    expect(r.g().state.tagProposal).toBeUndefined();
  });

  it("an off or duplicate report clears the ship as a sent one does", () => {
    for (const outcome of ["off", "duplicate"]) {
      const r = proposed();
      const at = spent(r);
      tick(r, at, { ...coord, signal: () => ({ outcome, lines: [] }) });
      expect(r.g().state.tagProposal).toBeUndefined();
    }
  });

  // RISA-1879: ship tags before it pushes, so a failed push leaves a local tag only.
  it("a local tag not on origin keeps the ship; once pushed it clears", () => {
    const r = proposed();
    answerAsk(r.p.asks, r.id, "Tag v0.1.1");
    tick(r, T0);
    r.git(T0, ["tag", "v0.1.1"]);
    tick(r, T0 + HOUR / 2);
    expect(r.g().state.tagProposal.ship).toMatchObject({ version: "0.1.1" });
    r.git(T0, ["push", "-q", "--no-verify", "origin", "v0.1.1"]);
    r.lines.length = 0;
    tick(r, T0 + HOUR / 2);
    expect(r.g().state.tagProposal).toBeUndefined();
    expect(r.lines).toEqual(["tag v0.1.1: tagged; the ship is done"]);
  });

  it("an origin that can't be read keeps the ship and says so", () => {
    const r = proposed();
    answerAsk(r.p.asks, r.id, "Tag v0.1.1");
    tick(r, T0);
    const ship = r.g().state.tagProposal.ship;
    r.git(T0, ["remote", "set-url", "origin", join(r.origin, "..", "missing.git")]);
    r.lines.length = 0;
    tick(r, T0 + 2 * HOUR);
    expect(r.g().state.tagProposal.ship).toEqual(ship);
    expect(r.lines).toHaveLength(1);
  });

  // RISA-1878: a hung origin (here a transport that sleeps past the bound) can't hold the tick.
  it("an origin lookup past the bound reads as unknown and keeps the ship", () => {
    const r = proposed();
    answerAsk(r.p.asks, r.id, "Tag v0.1.1");
    tick(r, T0);
    const ship = r.g().state.tagProposal.ship;
    r.git(T0, ["config", "protocol.ext.allow", "always"]);
    r.git(T0, ["remote", "set-url", "origin", "ext::sh -c sleep% 3"]);
    r.lines.length = 0;
    const hung = boundedGit(r.p.main, 300);
    let error = /** @type {any} */ (null);
    const git = (/** @type {string[]} */ args) => {
      try {
        return hung(args);
      } catch (e) {
        error = e;
        throw e;
      }
    };
    const started = Date.now();
    tick(r, T0 + 2 * HOUR, { git });
    expect(Date.now() - started).toBeLessThan(2500);
    expect(error?.code).toBe("ETIMEDOUT");
    expect(r.g().state.tagProposal.ship).toEqual(ship);
    expect(r.lines).toEqual(["tag v0.1.1: origin's tags couldn't be read; the ship stays"]);
  });

  /** A mailbox seam over a real mailbox folder in R's temp dir; the posts it saw. */
  const mailbox = (/** @type {ReturnType<typeof proposed>} */ r) => {
    const dir = join(r.p.main, "..", "mailbox");
    const from = { project: "acme", machine: "m1", session: "dispatch" };
    const message = (/** @type {any} */ m) => createMessage(dir, { from, to: "acme", ...m });
    return { message, posts: () => listMessages(dir) };
  };

  it("a yes with the coordinator live posts it one message and files no request, once on a repeat", () => {
    const r = proposed();
    answerAsk(r.p.asks, r.id, "Tag v0.1.1");
    const box = mailbox(r);
    const live = { coordinatorLive: () => true, message: box.message };
    // A crash between the post and the state write: the step runs again.
    const crash = () => {
      throw new Error("the state wasn't written");
    };
    tick(r, T0, { ...live, update: crash });
    tick(r, T0, live);
    expect(readRequests(r.p.requests)).toEqual([]);
    const posts = box.posts();
    expect(posts).toHaveLength(1);
    const brief = shipBriefFile(r.p.state, "0.1.1");
    expect(posts[0].text).toContain('"Tag v0.1.1"');
    expect(posts[0].text).toContain(`risa session request task ship-v0-1-1 --brief ${brief} --model sonnet`);
    expect(readFileSync(brief, "utf8")).toContain("risa ship 0.1.1 --by user");
    expect(r.g().state.tagProposal.ship).toMatchObject({ via: "coordinator", brief, refiles: 0 });
  });

  // RISA-2105: the mailbox dedups a store id against its done messages too.
  it("a later proposal's yes for the same version, after three spent routes, posts afresh", () => {
    const r = proposed();
    answerAsk(r.p.asks, r.id, "Tag v0.1.1");
    const box = mailbox(r);
    const dir = join(r.p.main, "..", "mailbox");
    const signal = () => ({ outcome: "sent", lines: [] });
    const live = { coordinatorLive: () => true, message: box.message, signal };
    for (let n = 0; n < 3; n++) tick(r, T0 + n * HOUR, live);
    for (const m of box.posts()) markDone(dir, m.id, T0 + 3 * HOUR);
    tick(r, T0 + 3 * HOUR, live); // no tag: reported and cleared
    expect(r.g().state.tagProposal).toBeUndefined();
    tagStep(r.p, r.g(T0 + 4 * HOUR), { env: {}, out: () => {}, config, items, sessions: [] });
    const again = r.g().state.tagProposal.ask;
    expect(again).toBeTruthy();
    expect(again).not.toBe(r.id);
    answerAsk(r.p.asks, again, "Tag v0.1.1");
    tick(r, T0 + 4 * HOUR, live);
    expect(r.g().state.tagProposal.ship).toMatchObject({ via: "coordinator", refiles: 0 });
    expect(box.posts()).toHaveLength(1);
  });

  it("a refile routes by liveness then, and a task in hand (just opened) is never routed twice", () => {
    const r = proposed();
    answerAsk(r.p.asks, r.id, "Tag v0.1.1");
    const box = mailbox(r);
    tick(r, T0, { coordinatorLive: () => false, message: box.message });
    const [req] = readRequests(r.p.requests);
    settleRequest(r.p.requests, req.id, { state: "opened", now: T0 });
    // An hour on, no tag and no task: the coordinator is live now, so it is asked.
    const live = { coordinatorLive: () => true, message: box.message };
    tick(r, T0 + HOUR, live);
    expect(readRequests(r.p.requests)).toHaveLength(1);
    expect(box.posts()).toHaveLength(1);
    expect(r.g().state.tagProposal.ship).toMatchObject({ via: "coordinator", request: null, refiles: 1 });
    // The coordinator files the task; opened a minute ago, it is in hand.
    const theirs = createRequest(r.p.requests, {
      name: "ship-v0-1-1",
      role: "task",
      brief: shipBriefFile(r.p.state, "0.1.1"),
      now: T0 + 2 * HOUR,
    });
    settleRequest(r.p.requests, theirs.id, { state: "opened", now: T0 + 2 * HOUR });
    tick(r, T0 + 2 * HOUR + 60_000, live);
    expect(box.posts()).toHaveLength(1);
    // Past the start grace with no session up: the coordinator gone, the request route.
    tick(r, T0 + 2 * HOUR + 5 * 60_000, { coordinatorLive: () => false, message: box.message });
    expect(readRequests(r.p.requests)).toHaveLength(3);
    expect(r.g().state.tagProposal.ship).toMatchObject({ via: "request", refiles: 2 });
  });

  // RISA-2193: a coordinator holding the ship on purpose got the same message hourly.
  it("a live coordinator's ship isn't routed again; its death files the task", () => {
    for (const alive of [true, false]) {
      const r = proposed();
      answerAsk(r.p.asks, r.id, "Tag v0.1.1");
      const box = mailbox(r);
      tick(r, T0, { coordinatorLive: () => true, message: box.message });
      const ship = r.g().state.tagProposal.ship;
      tick(r, T0 + (3 * HOUR) / 2, { coordinatorLive: () => alive, message: box.message });
      expect(box.posts()).toHaveLength(1);
      if (alive) {
        expect(readRequests(r.p.requests)).toEqual([]);
        expect(r.g().state.tagProposal.ship).toEqual(ship);
      } else {
        expect(readRequests(r.p.requests)).toHaveLength(1);
        expect(r.g().state.tagProposal.ship).toMatchObject({ via: "request", refiles: 1 });
      }
    }
  });

  it("a request-routed ship re-routes after an hour while the coordinator is live", () => {
    const r = proposed();
    answerAsk(r.p.asks, r.id, "Tag v0.1.1");
    const box = mailbox(r);
    tick(r, T0, { coordinatorLive: () => false, message: box.message });
    const [req] = readRequests(r.p.requests);
    settleRequest(r.p.requests, req.id, { state: "opened", now: T0 });
    tick(r, T0 + HOUR, { coordinatorLive: () => true, message: box.message });
    expect(box.posts()).toHaveLength(1);
    expect(r.g().state.tagProposal.ship).toMatchObject({ via: "coordinator", refiles: 1 });
  });

  it("a ship a live coordinator holds past the refile span signals once and clears; a refused signal keeps it", () => {
    const r = proposed();
    answerAsk(r.p.asks, r.id, "Tag v0.1.1");
    const box = mailbox(r);
    const signals = /** @type {any[]} */ ([]);
    let outcome = "error";
    const signal = (/** @type {any} */ s) => (signals.push(s), { outcome, lines: [] });
    const live = { coordinatorLive: () => true, message: box.message, signal };
    tick(r, T0, live);
    const ship = r.g().state.tagProposal.ship;
    tick(r, T0 + 3 * HOUR - 60_000, live);
    expect(signals).toEqual([]);
    tick(r, T0 + 3 * HOUR, live);
    expect(signals).toHaveLength(1);
    expect(r.g().state.tagProposal.ship).toEqual(ship);
    outcome = "sent";
    tick(r, T0 + 3 * HOUR + 60_000, live);
    expect(signals).toHaveLength(2);
    expect(signals[1].key).toBe("ship-v0.1.1");
    expect(r.g().state.tagProposal).toBeUndefined();
    tick(r, T0 + 5 * HOUR, live);
    expect(signals).toHaveLength(2);
    expect(box.posts()).toHaveLength(1);
  });

  // RISA-2089: a ship the backlog session or the coordinator started on the same yes.
  it("a yes while the ship's session is live routes nothing; the tag clears it, or its death re-routes", () => {
    for (const end of ["tag", "dies"]) {
      const r = proposed();
      answerAsk(r.p.asks, r.id, "Tag v0.1.1");
      const box = mailbox(r);
      const live = { coordinatorLive: () => true, message: box.message };
      tick(r, T0, { ...live, sessions: [{ name: "backlog-ship-v0-1-1", live: true }] });
      expect(box.posts()).toEqual([]);
      expect(readRequests(r.p.requests)).toEqual([]);
      expect(r.g().state.tagProposal.ship).toMatchObject({ version: "0.1.1", request: null, refiles: 0 });
      expect(r.g().state.tagProposal.ask).toBeUndefined();
      if (end === "tag") {
        r.git(T0, ["tag", "v0.1.1"]);
        r.git(T0, ["push", "-q", "--no-verify", "origin", "v0.1.1"]);
        tick(r, T0 + HOUR / 2, live);
        expect(r.g().state.tagProposal).toBeUndefined();
        expect(box.posts()).toEqual([]);
      } else {
        tick(r, T0 + HOUR / 2, live); // dead, but under the refile wait
        expect(box.posts()).toEqual([]);
        tick(r, T0 + HOUR, live);
        expect(box.posts()).toHaveLength(1);
        expect(r.g().state.tagProposal.ship).toMatchObject({ via: "coordinator", refiles: 1 });
      }
    }
  });

  it("a yes while a ship's lock names this version routes nothing; another version's lock routes", () => {
    for (const [locked, routes] of /** @type {const} */ ([
      ["0.1.1", false],
      ["v0.1.1", false],
      ["0.1.0", true],
    ])) {
      const r = proposed();
      answerAsk(r.p.asks, r.id, "Tag v0.1.1");
      const ships = testTempDir("ships-yes-");
      writeFileSync(join(ships, ".lock"), `${process.pid} ${locked}\n`);
      answerStep(r.p, r.g(T0), { env: { RISA_SHIPS_DIR: ships }, out: r.out, sessions: [], now: T0 });
      expect(readRequests(r.p.requests)).toHaveLength(routes ? 1 : 0);
      expect(r.g().state.tagProposal.ship).toMatchObject({ version: "0.1.1", refiles: 0 });
    }
  });

  it("a down hub logs one line, changes no state, and the next tick acts on the answer", () => {
    const r = proposed();
    answerAsk(r.p.asks, r.id, "Tag v0.1.1");
    const before = readFileSync(r.p.state, "utf8");
    const getAsk = () => {
      throw Object.assign(new Error("the hub didn't answer"), { name: "HubDown" });
    };
    tick(r, T0, { getAsk });
    expect(r.lines).toHaveLength(1);
    expect(readFileSync(r.p.state, "utf8")).toBe(before);
    expect(readRequests(r.p.requests)).toEqual([]);
    tick(r, T0);
    expect(readRequests(r.p.requests)).toHaveLength(1);
  });

  it("a refused request changes no state and is filed the next tick", () => {
    const r = proposed();
    answerAsk(r.p.asks, r.id, "Tag v0.1.1");
    const createRequest = () => {
      throw new Error("refused");
    };
    tick(r, T0, { createRequest });
    expect(r.lines).toHaveLength(1);
    expect(r.g().state.tagProposal.ask).toBe(r.id);
    tick(r, T0);
    expect(readRequests(r.p.requests)).toHaveLength(1);
  });

  // RISA-2035: ship tags and pushes from its release branch, which reaches main later.
  it("after a tagged ship main doesn't hold yet, no proposal; once main holds it, the next fix proposes", () => {
    const r = proposed();
    answerAsk(r.p.asks, r.id, "Tag v0.1.1");
    tick(r, T0);
    r.git(T0, ["checkout", "-q", "-b", "release/v0.1.1"]);
    r.commit(T0, "chore(release): v0.1.1");
    r.git(T0, ["tag", "v0.1.1"]);
    r.git(T0, ["push", "-q", "--no-verify", "origin", "v0.1.1"]);
    r.git(T0, ["checkout", "-q", "main"]);
    tick(r, T0 + HOUR);
    expect(r.g().state.tagProposal).toBeUndefined();
    const lines = /** @type {string[]} */ ([]);
    const opts = { env: {}, out: (/** @type {string} */ l) => lines.push(l), config, items, sessions: [] };
    tagStep(r.p, r.g(T0 + 2 * HOUR), opts);
    expect(r.g().state.tagProposal).toBeUndefined();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("v0.1.1");
    r.git(T0 + HOUR, [
      "merge",
      "-q",
      "--no-ff",
      "--no-verify",
      "-m",
      "chore: merge release v0.1.1",
      "release/v0.1.1",
    ]);
    r.commit(T0 + 2 * HOUR, "fix(doses): the times hold (ACME-1)");
    tagStep(r.p, r.g(T0 + 4 * HOUR), opts);
    expect(r.g().state.tagProposal).toMatchObject({ version: "0.1.2", ids: ["ACME-1"] });
  });

  it("an open proposal a hand-cut tag passed is dismissed and cleared", () => {
    const r = proposed();
    r.git(T0, ["tag", "v0.1.1"]);
    r.git(T0, ["push", "-q", "--no-verify", "origin", "v0.1.1"]);
    tick(r, T0);
    expect(getAsk(r.p.asks, r.id).doneAt).toBeTruthy();
    expect(r.g().state.tagProposal).toBeUndefined();
    expect(readRequests(r.p.requests)).toEqual([]);
  });

  it('"Not yet" records the ids, and only a new fix brings the proposal back', () => {
    const r = proposed();
    answerAsk(r.p.asks, r.id, "Not yet");
    tick(r, T0);
    expect(r.g().state.tagProposal).toEqual({ notYet: ["ACME-1", "ACME-2"] });
    expect(readRequests(r.p.requests)).toEqual([]);
    const opts = { env: {}, out: () => {}, config, items, sessions: [] };
    tagStep(r.p, r.g(T0 + 5 * HOUR), opts);
    expect(r.g().state.tagProposal.ask).toBeUndefined();
    r.commit(T0 + HOUR, "fix(doses): the list sorts (ACME-1)");
    const more = () => [...items(), { id: "ACME-4", type: "bug", title: "Dose times shift" }];
    r.commit(T0 + 2 * HOUR, "fix(doses): the times hold (ACME-4)");
    tagStep(r.p, r.g(T0 + 5 * HOUR), { ...opts, items: more });
    expect(r.g().state.tagProposal).toMatchObject({ version: "0.1.1", ids: ["ACME-1", "ACME-2", "ACME-4"] });
  });
});
