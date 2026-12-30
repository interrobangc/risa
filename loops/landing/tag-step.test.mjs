// The tag proposal's step (tag-step.ts), against a throwaway git repo, a temp asks folder and fictional items.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { changeAsk, answerAsk, getAsk } from "../attention/door.ts";
import { testTempDir } from "../test-support/test-temp.mjs";
import { HOUR, T0, config, deadPid, handed, items, landed, repo } from "../test-support/tag-fixture.ts";
import { tagStep as step } from "./tag-step.ts";

/** The step, with what the dispatcher hands it. */
const tagStep = (/** @type {any} */ p, /** @type {any} */ g, /** @type {any} */ opts) =>
  step(p, g, { ...handed(p.state), ...opts });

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
    // A feature is named by its title, and is no fix the proposal is due for (RISA-5673).
    expect(ask.text).toContain("ACME-3 (A new report)");

    const filed = /** @type {string[]} */ ([]);
    tagStep(p, g(), { ...opts, createAsk: (_d, a) => (filed.push(a.text), { id: "a99" }) });
    expect(filed).toEqual([]);
    expect(g().state.tagProposal.ask).toBe(state.ask);
  });

  it("leaves out what a revert took back and what never landed, and names a landed feature (RISA-5673)", () => {
    const { p, g, git, commit } = repo();
    const side = (/** @type {string} */ landing, /** @type {string[]} */ commits) => {
      git(T0, ["checkout", "-q", "-b", "side"]);
      for (const c of commits) commit(T0 - 5 * HOUR, c);
      git(T0, ["checkout", "-q", "main"]);
      git(T0 - 4 * HOUR, ["merge", "-q", "--no-ff", "--no-verify", "-m", landing, "side"]);
      git(T0, ["branch", "-q", "-D", "side"]);
    };
    side("fix(doses): land (ACME-1)", [
      "fix(doses): the list fills (ACME-1)",
      "fix(phone): a push is sent (ACME-5)",
      "revert(phone): the push waits (ACME-5)",
      "fix(phone): half of a push (ACME-6)",
      "fix(phone): a push's sound (ACME-7)",
      "fix(phone): half of a late push (ACME-14)",
      "fix(phone): a push's volume (ACME-15)",
      "fix(phone): half of a slow push (ACME-17)",
      "feat(phone): a push's page",
    ]);
    const page = git(T0, ["rev-parse", "HEAD^2"]).trim();
    commit(T0 - 4 * HOUR, "feat(phone): a push's sheet");
    const sheet = git(T0, ["rev-parse", "HEAD"]).trim();
    commit(T0 - 4 * HOUR, `fix(phone): no sheet yet\n\nThis reverts commit ${sheet}.`);
    commit(T0 - 4 * HOUR, "revert(phone): the badge waits (ACME-13)");
    // Filed by CI on main itself: no landing, though its item is known.
    commit(T0 - 3 * HOUR, "test(phone): a flaky push is parked (ACME-10)");
    const all = () => [
      ...items(),
      { id: "ACME-5", type: "bug", title: "No push", status: "landed" },
      { id: "ACME-6", type: "bug", title: "Half a push", status: "triaged" },
      { id: "ACME-7", type: "bug", title: "No sound", status: "landed" },
      { id: "ACME-8", type: "feature", title: "The push's page", status: "landed", commit: page },
      { id: "ACME-9", type: "feature", title: "A page to come", status: "triaged", commit: page },
      { id: "ACME-10", type: "bug", title: "Flaky push", status: "triaged" },
      { id: "ACME-11", type: "feature", title: "The push's sheet", status: "landed", commit: sheet },
      { id: "ACME-13", type: "feature", title: "The push's badge", status: "landed", commit: page },
      { id: "ACME-14", type: "bug", title: "Late push", status: "ready", commit: "f".repeat(40) },
      { id: "ACME-15", type: "bug", title: "Loud push", status: "ready", commit: page },
      // Waited on by a project, and named by no subject: it landed all the same.
      {
        id: "ACME-16",
        type: "feature",
        title: "The push's log",
        notify: "acme-web",
        status: "landed",
        commit: page,
      },
      { id: "ACME-17", type: "bug", title: "Slow push", status: "ready" },
    ];
    tagStep(p, g(), { env: {}, out: () => {}, config, items: all, sessions: [] });
    const { ask, ids } = g().state.tagProposal;
    expect([...ids].sort()).toEqual(["ACME-1", "ACME-15", "ACME-16", "ACME-7"]);
    const { text } = getAsk(p.asks, ask);
    expect(text).toContain("ACME-8 (The push's page)");
    expect(text).toContain("ACME-16 (The push's log)");
    expect(text).not.toMatch(/ACME-([569]|1[01347])\b/);
  });

  it("offers a minor when a whole topic closed since the tag (RISA-5423)", () => {
    const { p, g, git } = landed();
    // Its landing's subject names no topic, as a topic's may.
    const commit = git(T0, ["rev-parse", "--short", "HEAD"]).trim();
    const withTopic = () => [...items(), { id: "ACME-4", type: "feature", prd: "clinic-hours", commit }];
    const opts = { env: {}, out: () => {}, config, items: withTopic, sessions: [] };
    tagStep(p, g(), { ...opts, done: () => ["clinic-hours", "older-topic"] });
    const { ask, version } = g().state.tagProposal;
    expect(version).toBe("0.2.0");
    expect(getAsk(p.asks, ask).options).toEqual(["Tag v0.2.0", "Not yet"]);
  });

  describe("with a proposal open (RISA-5896)", () => {
    const opts = (lines = /** @type {string[]} */ ([])) => ({
      ...{ env: {}, out: (/** @type {string} */ l) => void lines.push(l), config, items, sessions: [] },
    });

    it("changes it in place once a breaking change lands, to be relayed again, keeping what an earlier Not yet saw", () => {
      const { p, g, commit } = landed();
      writeFileSync(p.state, JSON.stringify({ tagProposal: { notYet: ["ACME-1"] } }));
      tagStep(p, g(), opts());
      const first = g().state.tagProposal;
      expect(first.version).toBe("0.1.1");
      changeAsk(p.asks, first.ask, (a) => ({ ...a, relayedAt: new Date(T0).toISOString() }));
      const { askedAt } = getAsk(p.asks, first.ask);
      commit(T0 - HOUR / 4, "fix(doses)!: the list's file moves (ACME-1)");
      const lines = /** @type {string[]} */ ([]);
      tagStep(p, g(), opts(lines));
      const ask = getAsk(p.asks, first.ask);
      expect(ask).toMatchObject({ askedAt, answeredAt: null, doneAt: null, relayedAt: null });
      expect(ask.options).toEqual(["Tag v0.2.0", "Not yet"]);
      expect(ask.text).toContain("v0.2.0");
      expect(g().state.tagProposal).toMatchObject({ ask: first.ask, version: "0.2.0", notYet: ["ACME-1"] });
      expect(lines.join("\n")).toContain("v0.2.0, not v0.1.1");
    });

    it("goes back to a patch once the breaking change is reverted and another fix stays", () => {
      const { p, g, git, commit } = landed();
      commit(T0 - 3 * HOUR, "fix(phone)!: the push's file moves (ACME-5)");
      const sha = git(T0, ["rev-parse", "HEAD"]).trim();
      const more = () => [...items(), { id: "ACME-5", type: "bug", title: "No push", status: "landed" }];
      tagStep(p, g(), { ...opts(), items: more });
      const { ask, version } = g().state.tagProposal;
      expect(version).toBe("0.2.0");
      commit(T0 - 2 * HOUR, `revert(phone): the file stays\n\nThis reverts commit ${sha}.`);
      tagStep(p, g(), { ...opts(), items: more });
      expect(getAsk(p.asks, ask)).toMatchObject({ options: ["Tag v0.1.1", "Not yet"], doneAt: null });
      expect(g().state.tagProposal).toMatchObject({ ask, version: "0.1.1" });
    });

    it("withdraws it once its every fix is reverted", () => {
      const { p, g, git, commit } = repo();
      commit(T0 - 3 * HOUR, "fix(doses)!: the list's file moves (ACME-1)");
      const sha = git(T0, ["rev-parse", "HEAD"]).trim();
      tagStep(p, g(), opts());
      const { ask, version } = g().state.tagProposal;
      expect(version).toBe("0.2.0");
      commit(T0 - 2 * HOUR, `revert(doses): the file stays\n\nThis reverts commit ${sha}.`);
      tagStep(p, g(), opts());
      expect(getAsk(p.asks, ask).doneAt).toBeTruthy();
      expect(g().state.tagProposal).toBeUndefined();
    });

    it("leaves one the user answered meanwhile, and one whose version still fits", () => {
      const { p, g, commit } = landed();
      tagStep(p, g(), opts());
      const { ask } = g().state.tagProposal;
      commit(T0 - 2 * HOUR, "fix(calendar): the export's name (ACME-2)");
      tagStep(p, g(), opts());
      expect(getAsk(p.asks, ask).doneAt).toBeNull();
      answerAsk(p.asks, ask, "1");
      commit(T0 - 2 * HOUR, "fix(doses)!: the list's file moves (ACME-1)");
      tagStep(p, g(), opts());
      expect(g().state.tagProposal).toMatchObject({ ask, version: "0.1.1" });
      expect(getAsk(p.asks, ask)).toMatchObject({ answer: "Tag v0.1.1", doneAt: null });
    });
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
