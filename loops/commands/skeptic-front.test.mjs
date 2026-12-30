// The skeptic's command (skeptic-front.ts) through the front door, `pnpm prd skeptic` and `prompt skeptic`,
// with RISA_SKEPTIC_DIR set: nothing reads or writes the real .loops/.skeptic. The brief's rules come from
// the fixture project (fixture-project/). A brief is checked by its parts, never by wording (RISA-2879);
// a code brief's cases are skeptic-front-code.test.mjs's.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getRecord, listRecords, planChecklist, questionHash } from "../review/door.ts";
import { loadedModules } from "../test-support/loaded-modules.ts";
import { runGroup, tempDir } from "../test-support/test-temp.mjs";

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

describe("the commands", () => {
  const prd = (...args) => {
    const env = { ...process.env, RISA_SKEPTIC_DIR: dir, RISA_CONFIG: join(FIXTURE, "risa.json") };
    delete env.RISA_SESSION;
    const r = runGroup(process.execPath, [FRONT, ...args], { encoding: "utf8", env });
    return { code: r.status, out: r.stdout, err: r.stderr };
  };
  const listed = (...args) => JSON.parse(prd("skeptic", "list", ...args, "--json").out);
  const briefOf = (kind, file, ...args) => {
    const r = prd("prompt", "skeptic", kind, "--evidence", file, ...args, "--parts");
    expect(r.code).toBe(0);
    return JSON.parse(r.out);
  };

  it("records and lists a verdict", () => {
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
    expect(prd("skeptic").code).toBe(0);
    expect(listed("--topic", "other")).toEqual([]);
    expect(listed("--topic", "t")[0]).toMatchObject({
      id: "s1",
      kind: "land",
      action: "force",
      verdict: "go",
      why: "plain flake",
      session: "prd-t",
      tip: TIP,
    });
  });

  it("records what an ask verdict judged", () => {
    const made = prd(
      "skeptic",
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

  it("records a hard verdict with its trigger and prints Fable's brief", () => {
    const made = prd(
      "skeptic",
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
    expect(listed()[0]).toMatchObject({
      kind: "hard",
      trigger: "running",
      verdict: "user",
      questionHash: HASH,
    });
    const file = join(dir, "evidence.md");
    writeFileSync(file, "two charters disagree\n");
    const brief = briefOf("hard", file);
    expect(brief.find((p) => p.part === "job").kind).toBe("hard");
    expect(brief.some((p) => "text" in p)).toBe(false);
  });

  it("refuses a bad verdict and files nothing", () => {
    const r = prd("skeptic", "record", "--kind", "ask", "--verdict", "go", "--why", "x", "--topic", "t");
    expect(r.code).toBe(1);
    expect(listRecords(dir)).toEqual([]);
  });

  it("a plan brief with --topic shows the card of the PRD in the worktree it runs in: a repo topic, no store, nothing on the trunk", () => {
    const wt = mkdtempSync(join(root, "wt-"));
    runGroup("git", ["-C", wt, "init", "-q"]);
    mkdirSync(join(wt, "plans"));
    writeFileSync(
      join(wt, "plans/t-prd.md"),
      '# t PRD\n\n## Card\n\nAsk a7 · answered: "Build it as carded"\n\n> WORKTREE-CARD\n',
    );
    const file = join(dir, "evidence.md");
    writeFileSync(file, "the plan\n");
    const env = { ...process.env, RISA_SKEPTIC_DIR: dir, RISA_CONFIG: join(FIXTURE, "risa.json") };
    const r = runGroup(
      process.execPath,
      [SKEPTIC, "brief", "plan", "--topic", "t", "--evidence", file, "--parts"],
      {
        cwd: wt,
        encoding: "utf8",
        env,
      },
    );
    expect(r.stderr).toBe("");
    expect(JSON.parse(r.stdout).find((p) => p.part === "card").card).toBe("answered");
    expect(JSON.parse(r.stdout).map((p) => p.part)).toContain("orders");
  });

  it("a builder topic's plan brief judges its waves, and carries no model mark, slice size or slice rules; any other's does (RISA-4686)", () => {
    const repo = mkdtempSync(join(root, "parts-"));
    runGroup("git", ["-C", repo, "init", "-q"]);
    mkdirSync(join(repo, "plans"));
    writeFileSync(
      join(repo, "plans/backlog.md"),
      "# Backlog tracker\n\n## PRDs\n\n| PRD | Flags | After | Hot files | Doc and notes |\n| --- | ----- | ----- | --------- | ------------- |\n| `lamp` | builder | — | — | notes |\n| `wick` | — | — | — | notes |\n\n## Items\n",
    );
    const file = join(dir, "evidence.md");
    writeFileSync(file, "the plan\n");
    const planBrief = (topic, ...more) => {
      const env = {
        ...process.env,
        RISA_SKEPTIC_DIR: dir,
        RISA_CONFIG: join(FIXTURE, "risa.json"),
        RISA_MACHINE_CONFIG: "",
        RISA_HUB_URL: "",
        RISA_MAIN: repo,
      };
      const args = ["brief", "plan", "--topic", topic, "--evidence", file, ...more];
      return runGroup(process.execPath, [SKEPTIC, ...args], {
        cwd: repo,
        encoding: "utf8",
        env,
      }).stdout;
    };
    const names = (topic) => JSON.parse(planBrief(topic, "--parts")).map((p) => p.part);
    expect(names("lamp")).not.toContain("slice-rules");
    expect(names("wick")).toContain("slice-rules");
    const marked = planBrief("lamp");
    expect(marked).toContain(planChecklist(true));
    expect(marked).not.toContain("Model: sonnet");
    expect(planBrief("wick")).toContain("Model: sonnet");
  });

  it("prints a plan's checklist alone, by its kind of topic, with no evidence", () => {
    const main = mkdtempSync(join(root, "checklist-"));
    runGroup("git", ["-C", main, "init", "-q"]);
    mkdirSync(join(main, "plans"));
    writeFileSync(
      join(main, "plans/backlog.md"),
      "# Backlog tracker\n\n## PRDs\n\n| PRD | Flags | After | Hot files | Doc and notes |\n| --- | ----- | ----- | --------- | ------------- |\n| `lamp` | builder | — | — | notes |\n\n## Items\n",
    );
    let config = join(FIXTURE, "risa.json");
    const ask = (/** @type {string[]} */ ...args) =>
      runGroup(process.execPath, [SKEPTIC, "brief", ...args], {
        cwd: main,
        encoding: "utf8",
        env: {
          ...process.env,
          RISA_SKEPTIC_DIR: dir,
          RISA_CONFIG: config,
          RISA_MACHINE_CONFIG: "",
          RISA_HUB_URL: "",
          RISA_MAIN: main,
          RISA_INBOX_STORE: join(main, "clones"),
        },
      });
    const said = ask("plan", "--topic", "wick", "--checklist");
    expect(said.status, said.stderr).toBe(0);
    expect(said.stdout.trim()).toBe(planChecklist(false).trim());
    expect(ask("plan", "--topic", "lamp", "--checklist").stdout.trim()).toBe(planChecklist(true).trim());
    for (const args of [
      ["plan", "--checklist"],
      ["ask", "--topic", "wick", "--checklist"],
    ])
      expect(ask(...args).status, args.join(" ")).toBe(1);
    // Rules that can't be read are said, and no checklist is printed in their place.
    const given = JSON.parse(readFileSync(config, "utf8"));
    config = join(main, "risa.json");
    writeFileSync(config, JSON.stringify({ ...given, paths: { ...given.paths, preferences: "gone.md" } }));
    const unread = ask("plan", "--topic", "wick", "--checklist");
    expect(unread.status).toBe(1);
    expect(unread.stderr).toContain("gone.md");
    expect(unread.stdout).toBe("");
    // So are a planning store's, with no copy fetched before.
    const store = join(main, "no-store.git");
    writeFileSync(config, JSON.stringify({ ...given, inbox: { repo: store, planning: true } }));
    const unreached = ask("plan", "--topic", "wick", "--checklist");
    expect(unreached.status).toBe(1);
    expect(unreached.stderr).toContain("no-store.git");
    expect(unreached.stdout).toBe("");
  });

  it("prints a brief from an evidence file and refuses a missing one", () => {
    const file = join(dir, "evidence.md");
    writeFileSync(file, "the failing test is unrelated\n");
    expect(briefOf("land", file).map((p) => p.part)).toEqual([
      "intro",
      "job",
      "what-to-ask",
      "fix-rules",
      "evidence",
      "answer",
    ]);
    // Without --parts, the brief itself.
    const ok = prd("prompt", "skeptic", "land", "--evidence", file);
    expect(ok.code).toBe(0);
    expect(ok.out.trim()).not.toBe("");
    const missing = prd("prompt", "skeptic", "land", "--evidence", join(dir, "none.md"));
    expect(missing.code).toBe(1);
    expect(missing.out).toBe("");
    expect(prd("prompt", "skeptic", "land").code).toBe(1);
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
    const prd = (...args) => {
      const r = runGroup(process.execPath, [FRONT, ...args], { cwd: repo, encoding: "utf8", env });
      return { code: r.status, out: r.stdout, err: r.stderr };
    };
    return { repo, prd };
  }

  it("refuses `prompt skeptic design` and `record --kind design`, and records nothing", () => {
    const { prd } = project();
    const evidence = join(dir, "evidence.md");
    writeFileSync(evidence, "the planner's notes\n");
    const brief = prd("prompt", "skeptic", "design", "--topic", "d", "--evidence", evidence);
    expect(brief.code).toBe(1);
    expect(brief.out).toBe("");
    const record = prd(
      ...["skeptic", "record", "--kind", "design", "--topic", "d", "--verdict", "go", "--why", "holds up"],
    );
    expect(record.code).toBe(1);
    expect(listRecords(dir)).toEqual([]);
  });

  it("records a plan pass with --pass through the command", () => {
    const { prd } = project();
    const base = ["skeptic", "record", "--kind", "plan", "--topic", "d", "--why", "the approach is wrong"];
    expect(prd(...base, "--verdict", "go", "--pass", "2").code).toBe(1);
    expect(prd(...base, "--verdict", "redesign", "--pass", "1").code).toBe(0);
    expect(prd(...base, "--verdict", "go", "--pass", "2").code).toBe(0);
    expect(prd(...base, "--verdict", "go", "--pass", "3").code).toBe(1);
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
    expect(r.stderr.trim().split("\n")).toEqual([expect.stringMatching(/can't find the main checkout of /)]);
  });

  it("loads no backlog module as it loads, so the gate every start runs has none", () => {
    expect(Array.from(loadedModules(SKEPTIC)).filter((f) => f.includes("/backlog/"))).toEqual([]);
  });

  it("starts a design topic with no design review", () => {
    const { repo, prd } = project();
    prd("start", "d");
    expect(git(repo, "branch", "--list", "prd/d").stdout.trim()).not.toBe("");
  });
});
