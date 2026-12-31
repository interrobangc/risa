// What a session's own end reads of its topic (rest-facts.ts, RISA-5225, RISA-5570), on a real repository with an
// origin, a worktree, a mailbox, asks and job records. Every name is made up; no session, hub or network.
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createAsk, dismissAsk } from "../attention/door.ts";
import { gitWithin, holdsCode, landedTopics, unlandedWork } from "../landing/door.ts";
import { DEFAULT_CAPS, pick, writeGo, waveFiles } from "../scheduling/door.ts";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import { removeTemp, runShort, tempDir } from "../test-support/test-temp.mjs";
import { waitRecord } from "../test-support/wait-record.ts";
import { restHere } from "./rest-facts.ts";

vi.setConfig({ hookTimeout: scaledWait(BASE.hookTimeout), testTimeout: scaledWait(BASE.testTimeout) });

const STARTED = "2027-01-15T01:00:00Z";
const NOW = Date.parse("2027-01-15T03:00:00Z");
const ENDING = { topic: "garden", session: "prd-garden", started: STARTED };
const PLANS = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8")).paths.plans;
const NAMES = ["--blocked", "the landing", "--meanwhile", "the other part"];

/** @type {string} */ let root;
/** @type {string} */ let main;
/** @type {string} */ let tree;
/** @type {NodeJS.ProcessEnv} */ let env;
const ran = (/** @type {string[]} */ ...args) => {
  const r = runShort("git", args, { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
};
const git = (/** @type {string} */ dir, /** @type {string[]} */ ...args) => ran("-C", dir, ...args);
const commit = (/** @type {string} */ dir, /** @type {string} */ file, text = "x\n") => {
  mkdirSync(dirname(join(dir, file)), { recursive: true });
  writeFileSync(join(dir, file), text);
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", `feat: ${file}`);
};
const row = (/** @type {string} */ topic, more = {}) => ({
  topic,
  state: "planned",
  flags: [],
  after: [],
  ...more,
});
const look = (/** @type {any} */ rows = [row("garden")], more = {}, read = {}) =>
  restHere(main, ENDING, rows && { rows, items: { orchard: [] }, ...read }, { env, now: NOW, ...more });

beforeAll(() => {
  root = realpathSync(tempDir("rest-facts-"));
  main = join(root, "repo");
  tree = join(main, ".loops", "garden");
  ran("init", "-q", "--bare", "-b", "main", join(root, "origin.git"));
  ran("init", "-q", "-b", "main", main);
  for (const [k, v] of [
    ["user.email", "t@example.com"],
    ["user.name", "T"],
    ["commit.gpgsign", "false"],
    ["core.hooksPath", "/dev/null"],
  ])
    git(main, "config", k, v);
  commit(main, ".gitignore", ".loops/\n");
  git(main, "remote", "add", "origin", join(root, "origin.git"));
  git(main, "push", "-q", "-u", "origin", "main");
  vi.stubEnv("RISA_CONFIG", SAMPLE_CONFIG);
  env = { ...process.env, RISA_CONFIG: SAMPLE_CONFIG, RISA_JOBS_DIR: "", RISA_ASKS_DIR: join(root, "asks") };
});
afterAll(() => {
  vi.unstubAllEnvs();
  removeTemp(root);
});
beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  rmSync(join(main, ".loops"), { recursive: true, force: true });
  rmSync(join(root, "asks"), { recursive: true, force: true });
  git(main, "worktree", "prune");
  git(main, "checkout", "-q", "main");
  git(main, "reset", "-q", "--hard", "origin/main");
  git(main, "worktree", "add", "-q", "-B", "topic/garden", tree, "main");
});

const PATH = process.env.PATH ?? "";
const job = (/** @type {string} */ id, /** @type {string[]} */ names, fields = {}) => {
  const dir = join(main, ".loops", ".jobs");
  mkdirSync(dir, { recursive: true });
  const at = new Date(NOW - 60_000);
  const by = { id, main, owner: "prd-garden", branch: "topic/garden", now: at };
  const args = ["--for", "commit:oven", "--tell", "orchestrator:garden", ...names];
  writeFileSync(join(dir, `${id}.json`), JSON.stringify(waitRecord(args, by, fields)));
};
const ask = (/** @type {object} */ more = {}) =>
  createAsk(
    join(root, "asks"),
    /** @type {any} */ ({
      kind: "question",
      topic: "garden",
      session: "prd-garden",
      text: "Which gate?",
      options: ["the red one", "the green one"],
      ...more,
    }),
  );

describe("restHere", () => {
  it("is at rest with nothing in hand, and never judged for a standing topic", () => {
    expect(look()).toEqual({});
    expect(look([row("garden", { flags: ["standing"] })])).toBeNull();
    expect(look(null)).toHaveProperty("why");
    expect(look([row("orchard")])).toHaveProperty("why");
  });

  it("isn't with a file not committed or a commit not landed, unless it waits on something named", () => {
    writeFileSync(join(tree, "new.txt"), "x\n");
    expect(look()).toHaveProperty("why");
    commit(tree, "new.txt");
    expect(look()).toHaveProperty("why");
    job("w-1", []);
    expect(look()).toHaveProperty("why");
    job("w-2", NAMES);
    expect(look()).toEqual({ waits: ["w-2"] });
  });

  it("names every open question of its own, one that holds nothing too, and no other session's", () => {
    const first = ask();
    const soft = ask({ blocks: "no" });
    ask({ session: "prd-orchard", topic: "orchard" });
    expect(look()).toEqual({ questions: [first.id, soft.id] });
    dismissAsk(join(root, "asks"), first.id);
    expect(look()).toEqual({ questions: [soft.id] });
  });

  it("waits on a topic its row is after until that one landed as the tick judges it", () => {
    const rows = [row("garden", { after: ["orchard"] }), row("orchard")];
    writeFileSync(join(tree, "new.txt"), "x\n");
    expect(look(rows)).toEqual({ after: ["orchard"] });
    expect(look(rows, {}, { items: { orchard: null } })).toHaveProperty("why");
    const held = [rows[0], row("orchard", { state: "hold", flags: ["hold"] })];
    expect(look(held)).toHaveProperty("why");
  });

  it("isn't with a slice's worktree or a go given since it started", () => {
    const { waveGo } = waveFiles(join(main, ".loops"));
    const go = (/** @type {string} */ at) => writeGo(waveGo, "garden", { by: "user", why: "go", at });
    go("2027-01-15T00:59:59Z");
    expect(look()).toEqual({});
    go(STARTED);
    expect(look()).toHaveProperty("why");
    rmSync(waveGo, { recursive: true });
    git(main, "worktree", "add", "-q", "-B", "part/garden/1", join(main, ".loops", "garden-1"), "main");
    expect(look()).toHaveProperty("why");
  });

  describe("with a slice's worktree", () => {
    const slice = () => join(main, ".loops", "garden-1");
    const head = () => git(slice(), "rev-parse", "HEAD");
    const put = (/** @type {string} */ file, /** @type {object} */ what) => {
      mkdirSync(dirname(join(main, ".loops", file)), { recursive: true });
      writeFileSync(join(main, ".loops", file), JSON.stringify(what));
    };
    const handOff = (more = {}) =>
      put(".handoffs/garden/1.json", { text: "Hand-off: slice 1", final: true, head: head(), ...more });
    const RESTS = { waits: ["w-1"], slices: ["garden-1"] };
    const WAIT = { id: "w-1", topic: "garden" };
    /** What the dispatcher does with garden, its session ended as END says. */
    const picked = (/** @type {any} */ end, laneWaits = [WAIT]) =>
      pick(
        /** @type {any} */ ({
          ...{ now: NOW, caps: DEFAULT_CAPS, asks: [], laneWaits },
          rows: [row("garden", { state: "running", waiting: 0, waitingIds: [], open: 1 })],
          worktrees: [
            { name: "garden", branch: "topic/garden" },
            { name: "garden-1", branch: "part/garden/1" },
          ],
          sessions: [
            {
              ...{ name: "prd-garden", live: false, managed: true },
              idleEnd: { at: "2027-01-15T02:00:00Z", items: [], self: true, ...end },
            },
          ],
        }),
      );
    beforeEach(() => {
      git(main, "worktree", "add", "-q", "-B", "part/garden/1", slice(), "main");
      commit(slice(), "bed.txt");
      job("w-1", NAMES);
    });

    it("rests on a named wait once the slice handed off its last commit, and not before, nor with a fix begun", () => {
      expect(look()).toHaveProperty("why");
      handOff({ final: false });
      expect(look()).toHaveProperty("why");
      handOff();
      expect(look()).toEqual(RESTS);
      // The dispatcher takes the end's word, until the wait is over.
      expect(picked(look()).action).toBe("none");
      expect(picked(look(), [])).toMatchObject({ action: "reopen", topic: "garden" });
      writeFileSync(join(slice(), "fix.txt"), "x\n");
      expect(look()).toHaveProperty("why");
      commit(slice(), "fix.txt");
      expect(look()).toHaveProperty("why");
      handOff();
      expect(look()).toEqual(RESTS);
      rmSync(join(main, ".loops", ".jobs"), { recursive: true });
      expect(look()).toHaveProperty("why");
    });

    it("rests with the slice merged, by its hand-off or none", () => {
      git(tree, "merge", "-q", "--no-ff", "-m", "feat(garden): a bed", "part/garden/1");
      expect(look()).toEqual(RESTS);
    });

    it("isn't while the slice's session, or an agent in it, is at work", () => {
      handOff();
      const idle = { stoppedAt: "2027-01-15T02:00:00Z" };
      for (const [session, more] of [
        ["slice-garden-1", {}],
        ["prd-garden", { agent: "a1", worktree: "garden-1" }],
      ]) {
        put(`.sessions/${session}.json`, { name: session, pid: 4242 });
        put(`.heartbeat/${session}/h.json`, { pid: 4242, ...Object(more) });
        expect(look(), String(session)).toHaveProperty("why");
        put(`.heartbeat/${session}/h.json`, { pid: 4242, ...Object(more), ...idle });
        expect(look(), String(session)).toEqual(RESTS);
      }
    });

    it("rests once an agent in it that never stopped has long been quiet", () => {
      handOff();
      put(".sessions/prd-garden.json", { name: "prd-garden", pid: 4242 });
      const agent = { pid: 4242, agent: "a1", worktree: "garden-1" };
      put(".heartbeat/prd-garden/h.json", { ...agent, firstAt: "2027-01-15T02:50:00Z" });
      expect(look()).toHaveProperty("why");
      put(".heartbeat/prd-garden/h.json", { ...agent, firstAt: "2027-01-15T02:00:00Z" });
      expect(look()).toEqual(RESTS);
    });

    it("isn't where git can't say how the slice stands", () => {
      handOff();
      writeFileSync(join(slice(), ".git"), "gitdir: /nowhere\n");
      expect(look()).toHaveProperty("why");
    });
  });

  it("isn't where a message or its go is there and can't be read", () => {
    const box = join(main, ".loops", ".messages-to", "prd-garden");
    mkdirSync(box, { recursive: true });
    writeFileSync(join(box, "m1.json"), '{ "from": ');
    expect(look()).toHaveProperty("why");
    rmSync(box, { recursive: true });
    expect(look()).toEqual({});
    const { waveGo } = waveFiles(join(main, ".loops"));
    mkdirSync(waveGo, { recursive: true });
    writeFileSync(join(waveGo, "orchard.json"), "{ cut");
    expect(look()).toEqual({});
    writeFileSync(join(waveGo, "garden.json"), "{ cut");
    expect(look()).toHaveProperty("why");
  });

  it("isn't where ps can't say whether its wait still runs, or hangs", () => {
    const bin = join(root, "bin");
    mkdirSync(bin, { recursive: true });
    job("w-1", NAMES, { runnerPid: process.pid, runnerCmd: "a runner" });
    for (const body of ["exit 1", "exec sleep 60"]) {
      writeFileSync(join(bin, "ps"), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
      vi.stubEnv("PATH", `${bin}:${PATH}`);
      expect(look(undefined, { limits: { each: 3_000, all: 60_000 } })).toHaveProperty("why");
      vi.stubEnv("PATH", PATH);
    }
  });

  it("isn't where a fact can't be read, or not in time, whatever it waits on", () => {
    ask();
    expect(look()).toHaveProperty("questions");
    const late = look(undefined, { limits: { each: 1, all: 1 } });
    expect(late).toHaveProperty("why");
    job("w-1", NAMES);
    writeFileSync(join(main, ".loops", ".jobs", "w-cut.json"), "{ cut");
    expect(look()).toHaveProperty("why");
    rmSync(join(main, ".loops", ".jobs"), { recursive: true });
    expect(look()).toHaveProperty("questions");
    rmSync(tree, { recursive: true });
    expect(look()).toHaveProperty("why");
  });
});

describe("gitWithin", () => {
  it("throws where the landed guard took a repository it can't read for one with nothing landed", () => {
    const none = join(root, "none");
    const landed = () => landedTopics(none, ["orchard"], undefined, { rows: [], items: () => [] });
    expect(landed()).toEqual({});
    expect(() => gitWithin(20_000, landed)).toThrow();
  });
});

describe("unlandedWork", () => {
  /** The garden branch landed on origin's trunk alone, as a landing leaves it before this checkout pulls. */
  const landOnOrigin = () => {
    git(main, "merge", "-q", "--no-ff", "-m", "feat(garden): land", "topic/garden");
    git(main, "push", "-q", "origin", "main");
    git(main, "reset", "-q", "--hard", "main~1");
  };
  const undo = () => git(main, "push", "-q", "-f", "origin", "main:main");

  it("counts no commit that only origin's trunk has, and a revert of it as one", () => {
    commit(tree, "bed.txt");
    expect(unlandedWork(main, "garden")).toBe(true);
    landOnOrigin();
    expect(unlandedWork(main, "garden")).toBe(false);
    git(tree, "revert", "--no-edit", "HEAD");
    expect(unlandedWork(main, "garden")).toBe(true);
    undo();
  });

  it("counts no commit that changes nothing, or its own plan alone, before any landing", () => {
    git(tree, "commit", "-q", "--allow-empty", "-m", "chore: nothing");
    expect(unlandedWork(main, "garden")).toBe(false);
    commit(tree, `${PLANS}/garden-plan.md`, "# Plan\n");
    expect(unlandedWork(main, "garden")).toBe(false);
    commit(tree, "notes.md");
    expect(unlandedWork(main, "garden")).toBe(true);
  });

  it("holdsCode reads a branch cut from origin's newer trunk, and a commit with its revert, as nothing held (RISA-6038, RISA-5580)", () => {
    commit(main, "gate.txt");
    git(main, "push", "-q", "origin", "main");
    git(main, "reset", "-q", "--hard", "main~1");
    git(tree, "reset", "-q", "--hard", "origin/main");
    expect(holdsCode(main, "garden")).toBe(false);
    commit(tree, "bed.txt");
    expect(holdsCode(main, "garden")).toBe(true);
    git(tree, "revert", "--no-edit", "HEAD");
    expect(holdsCode(main, "garden")).toBe(false);
    undo();
  });

  it("can't say of a trunk or a branch that can't be read, or out of time", () => {
    expect(unlandedWork(main, "orchard")).toBeNull();
    expect(unlandedWork(main, "garden", 1)).toBeNull();
    git(main, "checkout", "-q", "--detach");
    git(main, "branch", "-m", "main", "gone");
    git(main, "update-ref", "-d", "refs/remotes/origin/main");
    expect(unlandedWork(main, "garden")).toBeNull();
    git(main, "branch", "-m", "gone", "main");
    git(main, "fetch", "-q", "origin");
  });
});
