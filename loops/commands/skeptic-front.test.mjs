// The skeptic's command (skeptic-front.ts) in this process, and once each through the front door, `pnpm prd
// skeptic` and `prompt skeptic`, with RISA_SKEPTIC_DIR set: nothing reads or writes the real .loops/.skeptic.
// How a refusal ends the process is skeptic-front-code.test.mjs's. The brief's rules come from
// the fixture project (fixture-project/). A brief is checked by its parts, never by wording (RISA-2879);
// a code brief's cases are skeptic-front-code.test.mjs's.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getRecord, listRecords, planChecklist, questionHash } from "../review/door.ts";
import { inProcess } from "../test-support/in-process.ts";
import { loadedModules } from "../test-support/loaded-modules.ts";
import { runGroup, tempDir } from "../test-support/test-temp.mjs";
import { skepticCommand } from "./skeptic-front.ts";

const HERE = new URL("..", import.meta.url).pathname;
const FIXTURE = join(HERE, "fixture-project");
const FRONT = join(HERE, "commands/cli.ts");
const SKEPTIC = join(import.meta.dirname, "skeptic-front.ts");
const TIP = "a".repeat(40);
const Q = "Keep the old label?";
const HASH = questionHash(Q, ["keep", "drop"]);

let root, dir;
beforeAll(() => {
  root = tempDir("skeptic-front-");
});
afterAll(() => rmSync(root, { recursive: true, force: true }));
beforeEach(() => {
  dir = mkdtempSync(join(root, "store-"));
});

/** The skeptic's command on WORDS in this process. */
const skeptic = async (words, { cwd = HERE, env }) => {
  const { status, stdout, stderr } = await inProcess(() => skepticCommand(words), {
    ...{ cwd, env },
    // Review's door is loaded by require: its SkepticError is another copy of the class here.
    refused: (e) => e?.constructor?.name === "SkepticError",
  });
  return { code: status, out: stdout, err: stderr };
};

describe("the commands", () => {
  const envHere = () => {
    const env = { ...process.env, RISA_SKEPTIC_DIR: dir, RISA_CONFIG: join(FIXTURE, "risa.json") };
    delete env.RISA_SESSION;
    return env;
  };
  /** The front door, as a process of its own. */
  const prd = (...args) => {
    const r = runGroup(process.execPath, [FRONT, ...args], { encoding: "utf8", env: envHere() });
    return { code: r.status, out: r.stdout, err: r.stderr };
  };
  const run = (...words) => skeptic(words, { env: envHere() });
  const listed = async (...args) => JSON.parse((await run("list", ...args, "--json")).out);
  const briefOf = async (kind, file, ...args) => {
    const r = await run("brief", kind, "--evidence", file, ...args, "--parts");
    expect(r.code).toBe(0);
    return JSON.parse(r.out);
  };

  it("records and lists a verdict", async () => {
    const made = prd(
      "skeptic",
      "record",
      "--kind",
      "land",
      "--verdict",
      "go",
      "--why",
      "plain flake",
      "--tip",
      TIP,
      "--action",
      "force",
      "--topic",
      "t",
      "--session",
      "prd-t",
    );
    expect(made.err).toBe("");
    expect(made.out.trim()).toBe("s1");
    expect((await run()).code).toBe(0);
    expect(await listed("--topic", "other")).toEqual([]);
    expect((await listed("--topic", "t"))[0]).toMatchObject({
      id: "s1",
      kind: "land",
      action: "force",
      verdict: "go",
      why: "plain flake",
      session: "prd-t",
      tip: TIP,
    });
  });

  it("records what an ask verdict judged", async () => {
    const made = await run(
      "record",
      "--kind",
      "ask",
      "--verdict",
      "decide",
      "--why",
      "reversible",
      "--option",
      "keep",
      "--question",
      Q,
      "--offer",
      "keep",
      "--offer",
      "drop",
      "--defaults",
      "--topic",
      "t",
    );
    expect(made.code).toBe(0);
    expect(getRecord(dir, "s1")).toMatchObject({
      questionHash: HASH,
      askerClass: "defaults",
      option: "keep",
    });
  });

  it("records a hard verdict with its trigger and prints Fable's brief", async () => {
    const made = await run(
      "record",
      "--kind",
      "hard",
      "--verdict",
      "user",
      "--why",
      "a lane stop is the user's",
      "--trigger",
      "running",
      "--question",
      Q,
      "--offer",
      "keep",
      "--offer",
      "drop",
      "--waits",
      "--topic",
      "t",
    );
    expect(made.err).toBe("");
    expect((await listed())[0]).toMatchObject({
      kind: "hard",
      trigger: "running",
      verdict: "user",
      questionHash: HASH,
    });
    const file = join(dir, "evidence.md");
    writeFileSync(file, "two charters disagree\n");
    const brief = await briefOf("hard", file);
    expect(brief.find((p) => p.part === "job").kind).toBe("hard");
    expect(brief.some((p) => "text" in p)).toBe(false);
  });

  it("refuses a bad verdict and files nothing", async () => {
    const r = await run("record", "--kind", "ask", "--verdict", "go", "--why", "x", "--topic", "t");
    expect(r.code).toBe(1);
    expect(listRecords(dir)).toEqual([]);
  });

  it("a plan brief with --topic shows the card of the PRD in the worktree it runs in: a repo topic, no store, nothing on the trunk", async () => {
    const wt = mkdtempSync(join(root, "wt-"));
    runGroup("git", ["-C", wt, "init", "-q"]);
    mkdirSync(join(wt, "plans"));
    writeFileSync(
      join(wt, "plans/t-prd.md"),
      '# t PRD\n\n## Card\n\nAsk a7 · answered: "Build it as carded"\n\n> WORKTREE-CARD\n',
    );
    const file = join(dir, "evidence.md");
    writeFileSync(file, "the plan\n");
    const words = ["brief", "plan", "--topic", "t", "--evidence", file, "--parts"];
    const r = await skeptic(words, { cwd: wt, env: envHere() });
    expect(r.err).toBe("");
    expect(JSON.parse(r.out).find((p) => p.part === "card").card).toBe("answered");
    expect(JSON.parse(r.out).map((p) => p.part)).toContain("orders");
  });

  it("a builder topic's plan brief judges its waves, and carries no model mark, slice size or slice rules; any other's does (RISA-4686)", async () => {
    const repo = mkdtempSync(join(root, "parts-"));
    runGroup("git", ["-C", repo, "init", "-q"]);
    mkdirSync(join(repo, "plans"));
    writeFileSync(
      join(repo, "plans/backlog.md"),
      "# Backlog tracker\n\n## PRDs\n\n| PRD | Flags | After | Hot files | Doc and notes |\n| --- | ----- | ----- | --------- | ------------- |\n| `lamp` | builder | — | — | notes |\n| `wick` | — | — | — | notes |\n\n## Items\n",
    );
    const file = join(dir, "evidence.md");
    writeFileSync(file, "the plan\n");
    const planBrief = async (topic, ...more) => {
      const env = { ...envHere(), RISA_MACHINE_CONFIG: "", RISA_HUB_URL: "", RISA_MAIN: repo };
      const words = ["brief", "plan", "--topic", topic, "--evidence", file, ...more];
      return (await skeptic(words, { cwd: repo, env })).out;
    };
    const names = async (topic) => JSON.parse(await planBrief(topic, "--parts")).map((p) => p.part);
    expect(await names("lamp")).not.toContain("slice-rules");
    expect(await names("wick")).toContain("slice-rules");
    const marked = await planBrief("lamp");
    expect(marked).toContain(planChecklist(true));
    expect(marked).not.toContain("Model: sonnet");
    expect(await planBrief("wick")).toContain("Model: sonnet");
  });

  it("prints a plan's checklist alone, by its kind of topic, with no evidence", async () => {
    const main = mkdtempSync(join(root, "checklist-"));
    runGroup("git", ["-C", main, "init", "-q"]);
    mkdirSync(join(main, "plans"));
    writeFileSync(
      join(main, "plans/backlog.md"),
      "# Backlog tracker\n\n## PRDs\n\n| PRD | Flags | After | Hot files | Doc and notes |\n| --- | ----- | ----- | --------- | ------------- |\n| `lamp` | builder | — | — | notes |\n\n## Items\n",
    );
    let config = join(FIXTURE, "risa.json");
    const envOf = () => ({
      ...envHere(),
      RISA_CONFIG: config,
      RISA_MACHINE_CONFIG: "",
      RISA_HUB_URL: "",
      RISA_MAIN: main,
      RISA_INBOX_STORE: join(main, "clones"),
    });
    const ask = (/** @type {string[]} */ ...args) => skeptic(["brief", ...args], { cwd: main, env: envOf() });
    const said = await ask("plan", "--topic", "wick", "--checklist");
    expect(said.code, said.err).toBe(0);
    expect(said.out.trim()).toBe(planChecklist(false).trim());
    expect((await ask("plan", "--topic", "lamp", "--checklist")).out.trim()).toBe(planChecklist(true).trim());
    for (const args of [
      ["plan", "--checklist"],
      ["ask", "--topic", "wick", "--checklist"],
    ])
      expect((await ask(...args)).code, args.join(" ")).toBe(1);
    // Rules that can't be read are said, and no checklist is printed in their place.
    const given = JSON.parse(readFileSync(config, "utf8"));
    config = join(main, "risa.json");
    writeFileSync(config, JSON.stringify({ ...given, paths: { ...given.paths, preferences: "gone.md" } }));
    const unread = await ask("plan", "--topic", "wick", "--checklist");
    expect(unread.code).toBe(1);
    expect(unread.err).toContain("gone.md");
    expect(unread.out).toBe("");
    // So are a planning store's, with no copy fetched before.
    const store = join(main, "no-store.git");
    writeFileSync(config, JSON.stringify({ ...given, inbox: { repo: store, planning: true } }));
    const words = [SKEPTIC, "brief", "plan", "--topic", "wick", "--checklist"];
    const unreached = runGroup(process.execPath, words, { cwd: main, encoding: "utf8", env: envOf() });
    expect(unreached.status).toBe(1);
    expect(unreached.stderr).toContain("no-store.git");
    expect(unreached.stdout).toBe("");
  });

  it("tells a planner whose checkout is behind the trunk, for the checklist and the brief, and moves nothing (RISA-3415)", async () => {
    const place = mkdtempSync(join(root, "behind-"));
    const [origin, plan, other] = ["origin.git", "plan", "other"].map((d) => join(place, d));
    const git = (cwd, ...a) => {
      const r = runGroup("git", ["-C", cwd, "-c", "user.name=T", "-c", "user.email=t@example.com", ...a], {
        encoding: "utf8",
      });
      expect(r.status, `git ${a.join(" ")}: ${r.stderr}`).toBe(0);
      return r.stdout.trim();
    };
    const land = (what) => {
      git(other, "commit", "-q", "--allow-empty", "-m", what);
      git(other, "push", "-q", "origin", "HEAD:dev");
    };
    git(place, "init", "-q", "--bare", "-b", "dev", origin);
    git(place, "clone", "-q", origin, other);
    land("the first bed");
    git(place, "clone", "-q", origin, plan);
    git(plan, "switch", "-q", "--detach");
    const file = join(dir, "evidence.md");
    writeFileSync(file, "the plan\n");
    const env = { ...envHere(), RISA_MAIN: plan };
    const say = async (...args) =>
      (await skeptic(["brief", "plan", "--topic", "wick", ...args], { cwd: plan, env })).err;

    expect(await say("--checklist")).not.toContain("behind");
    land("the garden gate");
    const at = git(plan, "rev-parse", "HEAD");
    for (const args of [["--checklist"], ["--evidence", file]]) {
      const said = await say(...args);
      expect(said, args.join(" ")).toContain("1 commit behind origin/dev");
      expect(said).toContain("the garden gate");
      expect(said).toContain("git switch --detach origin/dev");
    }
    expect(git(plan, "rev-parse", "HEAD")).toBe(at);
    // A commit of its own would be lost by a switch.
    git(plan, "commit", "-q", "--allow-empty", "-m", "own");
    expect(await say("--checklist")).toContain("git merge origin/dev");
    // Behind by what was fetched before, with an origin that doesn't answer: both said.
    git(plan, "remote", "set-url", "origin", join(place, "gone.git"));
    const unfetched = await say("--checklist");
    expect(unfetched).toContain("couldn't be fetched");
    expect(unfetched).toContain("1 commit behind");
    git(plan, "switch", "-q", "-c", "plan/wick");
    expect(await say("--checklist")).not.toContain("behind");
  });

  it("prints a brief from an evidence file and refuses a missing one", async () => {
    const file = join(dir, "evidence.md");
    writeFileSync(file, "the failing test is unrelated\n");
    expect((await briefOf("land", file)).map((p) => p.part)).toEqual([
      "intro",
      "job",
      "what-to-ask",
      "fix-rules",
      "evidence",
      "answer",
    ]);
    // Without --parts, the brief itself, through the front.
    const ok = prd("prompt", "skeptic", "land", "--evidence", file);
    expect(ok.code).toBe(0);
    expect(ok.out.trim()).not.toBe("");
    const missing = await run("brief", "land", "--evidence", join(dir, "none.md"));
    expect(missing.code).toBe(1);
    expect(missing.out).toBe("");
    expect((await run("brief", "land")).code).toBe(1);
  });
});

describe("the design kind retired", () => {
  const git = (cwd, ...a) => runGroup("git", ["-C", cwd, ...a], { encoding: "utf8" });

  /** A throwaway main checkout with a design row and its plan, named in a temp machine config. */
  function project() {
    const repo = mkdtempSync(join(root, "start-"));
    git(repo, "init", "-q", "-b", "dev");
    for (const [k, v] of [
      ["user.email", "test@example.com"],
      ["user.name", "Test"],
      ["commit.gpgsign", "false"],
    ])
      git(repo, "config", k, v);
    mkdirSync(join(repo, "plans"));
    writeFileSync(
      join(repo, "plans/backlog.md"),
      "# Backlog tracker\n\n## PRDs\n\n| PRD | Flags | After | Hot files | Doc and notes |\n| --- | ----- | ----- | --------- | ------------- |\n| `d` | design | — | — | notes |\n\n## Items\n",
    );
    writeFileSync(join(repo, "plans/d-plan.md"), "# Plan: d\n\n## Slice 1: a thing\n");
    git(repo, "add", ".");
    git(repo, "commit", "-q", "-m", "init");
    const machine = join(repo, ".git", "machine.json");
    writeFileSync(machine, JSON.stringify({ repos: [{ path: repo, work: true }] }));
    const env = {
      ...process.env,
      RISA_SKEPTIC_DIR: dir,
      RISA_MACHINE_CONFIG: machine,
      SAMPLE_STACK_STATE: join(repo, ".git", "stack-state"),
      BACKLOG_BY: "",
    };
    delete env.RISA_SESSION;
    const start = () =>
      runGroup(process.execPath, [FRONT, "start", "d"], { cwd: repo, encoding: "utf8", env });
    return { repo, start, run: (...words) => skeptic(words, { cwd: repo, env }) };
  }

  it("refuses `prompt skeptic design` and `record --kind design`, and records nothing", async () => {
    const { run } = project();
    const evidence = join(dir, "evidence.md");
    writeFileSync(evidence, "the planner's notes\n");
    const brief = await run("brief", "design", "--topic", "d", "--evidence", evidence);
    expect(brief.code).toBe(1);
    expect(brief.out).toBe("");
    const record = await run(
      ...["record", "--kind", "design", "--topic", "d", "--verdict", "go", "--why", "holds up"],
    );
    expect(record.code).toBe(1);
    expect(listRecords(dir)).toEqual([]);
  });

  it("records a plan pass with --pass through the command", async () => {
    const { run } = project();
    const base = ["record", "--kind", "plan", "--topic", "d", "--why", "the approach is wrong"];
    expect((await run(...base, "--verdict", "go", "--pass", "2")).code).toBe(1);
    expect((await run(...base, "--verdict", "redesign", "--pass", "1")).code).toBe(0);
    expect((await run(...base, "--verdict", "go", "--pass", "2")).code).toBe(0);
    expect((await run(...base, "--verdict", "go", "--pass", "3")).code).toBe(1);
    expect(listRecords(dir).map((r) => [r.verdict, r.pass])).toEqual([
      ["redesign", 1],
      ["go", 2],
    ]);
  });

  it("stops on one line outside a git checkout, never reading it as no plan (RISA-5054)", () => {
    const env = { ...process.env, RISA_SKEPTIC_DIR: dir, RISA_CONFIG: join(FIXTURE, "risa.json") };
    const words = [SKEPTIC, "goals", "--topic", "t", "--tip", TIP];
    const r = runGroup(process.execPath, words, { cwd: dir, encoding: "utf8", env });
    expect(r.status).toBe(1);
    expect(r.stderr.trim().split("\n")).toEqual([expect.stringMatching(/can't find .*checkout of /)]);
  });

  it("loads no backlog module as it loads, so the gate every start runs has none", () => {
    expect(Array.from(loadedModules(SKEPTIC)).filter((f) => f.includes("/backlog/"))).toEqual([]);
  });

  it("starts a design topic with no design review", () => {
    const { repo, start } = project();
    start();
    expect(git(repo, "branch", "--list", "prd/d").stdout.trim()).not.toBe("");
  });
});
