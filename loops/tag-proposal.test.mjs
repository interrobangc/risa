// The tag proposal (tag-proposal.mjs): the version, the breaking rule, when it is due, and the
// step against a throwaway git repo, a temp asks folder and fictional items.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { getAsk } from "./asks.mjs";
import { gitInit } from "./git-init.mjs";
import { breakingSince, nextVersion, proposalDue, tagStep } from "./tag-proposal.mjs";
import { testTempDir } from "./test-temp.mjs";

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

describe("tagStep", () => {
  /** A throwaway repo on `main` tagged v0.1.0, its commits dated at will. */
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
    const p = { main, asks: join(dir, "asks"), state: join(dir, "state.json") };
    const g = () => {
      let state = {};
      try {
        state = JSON.parse(readFileSync(p.state, "utf8"));
      } catch {
        /* none */
      }
      return { state, records: [], facts: { now: T0 } };
    };
    return { p, g, git, commit };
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
