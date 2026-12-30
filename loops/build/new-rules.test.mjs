// new's rules on literal facts (./new-rules.ts): each refusal's line, each choice, as loops/commands/new.sh
// made them. No repository, stack or session is on disk: a fact a rule reads late is a function here.
import { describe, expect, it } from "vitest";
import * as rules from "./new-rules.ts";

describe("a start's words", () => {
  it("takes a topic of lowercase letters, digits and dashes that starts with a letter or digit", () => {
    for (const topic of ["shelf", "9lives", "a-b-2", "a"]) expect(rules.topicRefusal(topic)).toBe("");
  });

  it("refuses any other topic, naming it", () => {
    for (const topic of ["--help", "Shelf", "-a", "a_b", "a/b", "a b", "", "shelf\n"])
      expect(rules.topicRefusal(topic)).toContain(`"${topic}"`);
  });

  it("keeps --restart and --continue for a slice", () => {
    const names = /(?=.*--restart)(?=.*--continue)/;
    expect(rules.sliceOnlyRefusal({ kind: "prd", restart: true, continuing: false })).toMatch(names);
    expect(rules.sliceOnlyRefusal({ kind: "hotfix", restart: false, continuing: true })).toMatch(names);
    expect(rules.sliceOnlyRefusal({ kind: "slice", restart: true, continuing: true })).toBe("");
    expect(rules.sliceOnlyRefusal({ kind: "plan", restart: false, continuing: false })).toBe("");
  });

  it("counts no lane for a topic whose session was ended idle", () => {
    expect(rules.prdsHeld(4, [])).toBe(4);
    expect(rules.prdsHeld(4, ["garden"])).toBe(3);
    expect(rules.prdsHeld(0, ["garden"])).toBe(0);
  });

  it("refuses a PRD worktree at the cap, saying what set it, and never one that is there already", () => {
    const at = { exists: false, count: 4, max: 4, from: "default", prdCmd: "risa" };
    for (const word of ["4 PRD", "cap 4", "default", "risa dispatch --cap <n>"])
      expect(rules.prdCapRefusal(at)).toContain(word);
    for (const word of ["5 PRD", "cap 4", "RISA_MAX_PRDS"])
      expect(rules.prdCapRefusal({ ...at, count: 5, from: "RISA_MAX_PRDS" })).toContain(word);
    expect(rules.prdCapRefusal({ ...at, count: 3 })).toBe("");
    expect(rules.prdCapRefusal({ ...at, exists: true })).toBe("");
  });

  it("reads a cap that is a word as none at all, as the shell's arithmetic did", () => {
    expect(
      rules.prdCapRefusal({ exists: false, count: 0, max: 0, from: "RISA_MAX_PRDS", prdCmd: "risa" }),
    ).toContain("cap 0");
  });

  it("reads the cap as a decimal number, a leading zero too, and a word or nothing as 0", () => {
    expect(["4", "0", "40"].map(rules.prdCap)).toEqual([4, 0, 40]);
    // Changed on purpose: bash read 010 as octal 8, and failed on 08, capping nothing.
    expect(["010", "08", "09"].map(rules.prdCap)).toEqual([10, 8, 9]);
    expect(["many", "", "-1", "4.5", " 4"].map(rules.prdCap)).toEqual([0, 0, 0, 0, 0]);
  });

  it("wants a slice's number in digits", () => {
    for (const n of ["1", "07", "120"]) expect(rules.sliceNumberRefusal(n)).toBe("");
    for (const n of ["one", "1a", "-1", "1.5", " 1"]) expect(rules.sliceNumberRefusal(n)).not.toBe("");
  });

  it("reads a slice's words after its number, on what came before the kind", () => {
    const none = { restart: false, continuing: false };
    expect(rules.sliceOptions([], none)).toEqual({ restart: false, continuing: false, redo: "" });
    expect(rules.sliceOptions(["--restart"], none)).toEqual({ restart: true, continuing: false, redo: "" });
    expect(rules.sliceOptions(["--continue"], { restart: true, continuing: false })).toEqual({
      restart: true,
      continuing: true,
      redo: "",
    });
    expect(rules.sliceOptions(["--redo", "code-blocker"], none)).toEqual({
      restart: false,
      continuing: false,
      redo: "code-blocker",
    });
    expect(rules.sliceOptions(["--redo", "stepped-up", "--redo", "code-blocker"], none)).toMatchObject({
      redo: "code-blocker",
    });
  });

  it("refuses a word a slice doesn't take, the first one", () => {
    expect(rules.sliceOptions(["--force", "--nope"], { restart: false, continuing: false })).toEqual({
      refuse: expect.stringMatching(
        /^(?=.*--restart)(?=.*--continue)(?=.*--redo <why>)(?=.*--force)(?!.*--nope)/,
      ),
    });
    expect(rules.sliceOptions(["--restart", "3"], { restart: false, continuing: false })).toEqual({
      refuse: expect.stringContaining("3"),
    });
  });

  it("leaves a --redo with no reason, or an empty one, to the shell's own words", () => {
    const none = { restart: false, continuing: false };
    expect(rules.sliceOptions(["--redo"], none)).toEqual({ missing: "redo" });
    expect(rules.sliceOptions(["--redo", ""], none)).toEqual({ missing: "redo" });
    expect(rules.sliceOptions(["--restart", "--redo"], none)).toEqual({ missing: "redo" });
  });

  it("refuses a rerun with a restart or a --continue start", () => {
    const names = /(?=.*--redo)(?=.*--restart)(?=.*--continue)/;
    expect(rules.redoRefusal({ redo: "code-blocker", restart: true, continuing: false })).toMatch(names);
    expect(rules.redoRefusal({ redo: "code-blocker", restart: false, continuing: true })).toMatch(names);
    expect(rules.redoRefusal({ redo: "code-blocker", restart: false, continuing: false })).toBe("");
    expect(rules.redoRefusal({ redo: "", restart: true, continuing: true })).toBe("");
  });
});

describe("a slice asked with --restart or --continue", () => {
  /** @param {Partial<Parameters<typeof rules.restartChoice>[0]>} over */
  const choice = (over = {}) => {
    let asked = 0;
    const found = rules.restartChoice({
      restart: false,
      continuing: false,
      exists: true,
      dir: "/r/.loops/shelf-2",
      crossHome: "",
      enabled: () => (asked++, true),
      ...over,
    });
    return { found, asked };
  };

  it("goes on as a new slice's start with neither, asking nothing", () => {
    expect(choice()).toEqual({ found: { does: "go" }, asked: 0 });
    expect(choice({ exists: false })).toEqual({ found: { does: "go" }, asked: 0 });
  });

  it("restarts the session of a worktree that is there, whatever the machine starts", () => {
    expect(choice({ restart: true })).toEqual({ found: { does: "restart" }, asked: 0 });
    expect(choice({ restart: true, continuing: true, crossHome: "/h" })).toEqual({
      found: { does: "restart" },
      asked: 0,
    });
  });

  it("refuses a restart with no worktree", () => {
    expect(choice({ restart: true, exists: false }).found).toEqual({
      refuse: expect.stringContaining("/r/.loops/shelf-2"),
    });
  });

  it("starts a --continue session on a worktree that is there, where the machine starts slices headless", () => {
    expect(choice({ continuing: true })).toEqual({ found: { does: "continue" }, asked: 1 });
  });

  it("goes on as a new slice's start for a --continue with no worktree, on a machine that starts none, or in a side", () => {
    expect(choice({ continuing: true, exists: false })).toEqual({ found: { does: "go" }, asked: 0 });
    expect(choice({ continuing: true, enabled: () => false }).found).toEqual({ does: "go" });
    expect(choice({ continuing: true, crossHome: "/home/.loops/t" })).toEqual({
      found: { does: "go" },
      asked: 0,
    });
  });
});

describe("a topic flagged replan", () => {
  it("is asked of the registry for a new slice whose rows were read, in that order", () => {
    /** @type {string[]} */
    const read = [];
    const f = {
      redo: "",
      branchExists: () => (read.push("branch"), false),
      rows: () => (read.push("rows"), true),
    };
    expect(rules.replanAsked(f)).toBe(true);
    expect(read).toEqual(["branch", "rows"]);
  });

  it("is not asked for a rerun, a resumed branch or rows that couldn't be read", () => {
    const never = () => {
      throw new Error("read");
    };
    expect(rules.replanAsked({ redo: "code-blocker", branchExists: never, rows: never })).toBe(false);
    expect(rules.replanAsked({ redo: "", branchExists: () => true, rows: never })).toBe(false);
    expect(rules.replanAsked({ redo: "", branchExists: () => false, rows: () => false })).toBe(false);
  });

  it("refuses a flagged topic, passes one that isn't, and refuses when the check can't tell", () => {
    const flagged = rules.replanRefusal({ topic: "shelf", code: 0, said: "" });
    expect(flagged).toMatch(/(?=.*shelf)(?=.*replan)/);
    expect(flagged).not.toContain("exited");
    expect(rules.replanRefusal({ topic: "shelf", code: 3, said: "anything" })).toBe("");
    const unread = rules.replanRefusal({ topic: "shelf", code: 1, said: "Error: no module\n    at x" });
    for (const word of ["shelf", "replan-close exited 1", "Error: no module"]) expect(unread).toContain(word);
    expect(unread).not.toContain("at x");
    expect(rules.replanRefusal({ topic: "shelf", code: 2, said: "" })).toContain("replan-close exited 2");
  });
});

describe("a new slice's base behind the trunk", () => {
  /** @param {Partial<import("./new-rules.ts").ForwardFacts>} over */
  const facts = (over = {}) => {
    /** @type {string[]} */
    const read = [];
    const late = (/** @type {string} */ name, /** @type {any} */ value) => () => (read.push(name), value);
    /** @type {import("./new-rules.ts").ForwardFacts} */
    const f = {
      kind: "slice",
      baseOpt: "",
      base: "prd/shelf",
      trunk: "dev",
      prdCmd: "risa",
      trunkThere: late("trunkThere", true),
      behind: late("behind", 2),
      ahead: late("ahead", 0),
      baseWorktree: late("baseWorktree", ""),
      moveRef: late("moveRef", true),
      clean: late("clean", true),
      mergeFf: late("mergeFf", true),
      ...over,
    };
    return { f, read };
  };
  /** The base moved to the trunk: both named, how far behind it was, and no sync asked for. */
  const forwarded = (/** @type {string} */ line, /** @type {string} */ commits) => {
    for (const word of ["prd/shelf", "dev", "fast-forwarded"]) expect(line).toContain(word);
    expect(line.match(/\d+ commits?/g)).toEqual([commits]);
    expect(line).not.toContain("risa sync");
  };
  /** The base left as it stands: both named, how far behind it is, and the two commands that sync it. */
  const asItStands = (/** @type {string} */ line, /** @type {string} */ commits) => {
    for (const word of ["prd/shelf", "dev"]) expect(line).toContain(word);
    expect(line).toMatch(/risa sync(?! --force)/);
    expect(line).toContain("risa sync --force");
    expect(line.match(/\d+ commits?/g)).toEqual([commits]);
    expect(line).not.toContain("fast-forwarded");
  };

  it("says nothing for another kind, a --base, no trunk, or a base that isn't behind", () => {
    for (const over of [{ kind: "prd" }, { baseOpt: "dev" }]) {
      const { f, read } = facts(over);
      expect([rules.forwardBase(f), read]).toEqual(["", []]);
    }
    const none = facts({ trunkThere: () => false });
    expect([rules.forwardBase(none.f), none.read]).toEqual(["", []]);
    const level = facts({ behind: () => 0 });
    expect([rules.forwardBase(level.f), level.read]).toEqual(["", ["trunkThere"]]);
  });

  it("moves the ref of a base with nothing of its own that no worktree has", () => {
    const { f, read } = facts();
    forwarded(rules.forwardBase(f), "2 commits");
    expect(read).toEqual(["trunkThere", "behind", "ahead", "baseWorktree", "moveRef"]);
  });

  it("fast-forwards it in the clean worktree that has it, one commit said as one", () => {
    const { f, read } = facts({ behind: () => 1, baseWorktree: () => "/r/.loops/shelf" });
    forwarded(rules.forwardBase(f), "1 commit");
    expect(read).toEqual(["trunkThere", "ahead", "clean", "mergeFf"]);
  });

  it("cuts from a base with commits of its own as it stands, saying how to sync", () => {
    const { f, read } = facts({ ahead: () => 3 });
    asItStands(rules.forwardBase(f), "2 commits");
    expect(read).toEqual(["trunkThere", "behind"]);
  });

  it("says the same when its worktree is dirty, its merge fails or its ref won't move", () => {
    const dirty = facts({
      baseWorktree: () => "/w",
      clean: () => false,
      mergeFf: () => {
        throw new Error("merged a dirty one");
      },
    });
    asItStands(rules.forwardBase(dirty.f), "2 commits");
    asItStands(rules.forwardBase(facts({ baseWorktree: () => "/w", mergeFf: () => false }).f), "2 commits");
    asItStands(rules.forwardBase(facts({ behind: () => 1, moveRef: () => false }).f), "1 commit");
  });
});

describe("a slice's plan", () => {
  it("refuses a --plan-file that can't be read", () => {
    expect(rules.planFileRefusal("/tmp/p.md", false)).toMatch(/(?=.*--plan-file)(?=.*\/tmp\/p\.md)/);
    expect(rules.planFileRefusal("/tmp/p.md", true)).toBe("");
  });

  it("is the committed one at the slice's base, named by its ref", () => {
    const at = { planAt: "prd/shelf", planName: "plans/shelf-plan.md" };
    expect(rules.planSource({ ...at, repoText: "# Plan", storeText: "" })).toEqual({
      ref: "prd/shelf:plans/shelf-plan.md",
      text: "# Plan",
      fromStore: false,
    });
    expect(rules.planSource({ ...at, repoText: "", storeText: "" })).toEqual({
      ref: "prd/shelf:plans/shelf-plan.md",
      text: "",
      fromStore: false,
    });
  });

  it("is the store's copy when the read brought one that differs, and names the store", () => {
    const at = { planAt: "prd/shelf", planName: "plans/shelf-plan.md" };
    expect(rules.planSource({ ...at, repoText: "", storeText: "# Store" })).toEqual({
      ref: "inbox store: shelf-plan.md",
      text: "# Store",
      fromStore: true,
    });
    expect(rules.planSource({ ...at, repoText: "# Old", storeText: "# Store" }).fromStore).toBe(true);
    expect(rules.planSource({ ...at, repoText: "# Same", storeText: "# Same" })).toEqual({
      ref: "prd/shelf:plans/shelf-plan.md",
      text: "# Same",
      fromStore: false,
    });
  });

  const section = (/** @type {string} */ text, n = "2", over = {}) =>
    rules.sectionRefusal({
      topic: "shelf",
      n,
      text,
      ref: "prd/shelf:plans/shelf-plan.md",
      fromStore: false,
      branchExists: () => false,
      ...over,
    });

  it("has a section for a new slice: a heading of two to four hashes, any case, zeros before the number", () => {
    for (const text of [
      "## Slice 2: Two",
      "# Plan\n\n### slice 2\n",
      "#### SLICE 02 - x",
      "## Slice\t2",
      "## Slice 2\r\n",
      "x\n## Slice 002: y",
    ])
      expect(section(text)).toBe("");
    expect(section("## Slice 7: x", "07")).toBe("");
  });

  it("refuses a new slice whose plan has none, telling a committed plan from a saved one", () => {
    for (const text of [
      "# Slice 2",
      "##### Slice 2",
      "## Slice 20",
      "## Slice 2a",
      "## Slices 2",
      "##Slice 2",
      "## Slice 2_x",
      "text ## Slice 2",
    ]) {
      const committed = section(text);
      for (const word of ["shelf-2", "prd/shelf:plans/shelf-plan.md"])
        expect(committed, text).toContain(word);
      expect(committed).not.toContain("plans save");
    }
    const saved = section("# Plan", "2", { fromStore: true, ref: "inbox store: shelf-plan.md" });
    for (const word of ["shelf-2", "inbox store: shelf-plan.md", "backlog plans save shelf"])
      expect(saved).toContain(word);
  });

  it("never refuses a branch that is there", () => {
    expect(section("# Plan", "2", { branchExists: () => true })).toBe("");
  });
});

describe("the start's probe", () => {
  it("refuses when it didn't end well, with how it ended", () => {
    const line = rules.probeRefusal({ topic: "shelf", n: "2", code: 2 });
    for (const word of ["shelf-2", "commands/slice-probe-front.ts exited 2"]) expect(line).toContain(word);
  });

  it("answers nothing as a machine that starts no slice headless", () => {
    expect(rules.probeAnswer("")).toEqual({
      usual: "",
      fields: [],
      fieldErrors: [],
      rerun: "",
      rerunFailed: "",
      cli: "",
      cliFailed: "",
      drain: "",
      headless: "no",
      headlessWarn: "",
    });
  });

  it("reads each word of its answer, the last of one winning and other lines passed over", () => {
    const out = [
      "usual sonnet",
      "field Stack: yes",
      "field Model: opus",
      "fields-error slice 2: Model: unknown model x",
      "fields-error another",
      "rerun opus",
      "rerun-failed EACCES",
      "cli claude",
      "cli-failed machine.json: can't read",
      "drain usage is at 96%",
      "enabled yes",
      "enabled-warn slice-session: warned",
      "noise",
      "usual haiku",
    ].join("\n");
    expect(rules.probeAnswer(out)).toEqual({
      usual: "haiku",
      fields: ["Stack: yes", "Model: opus"],
      fieldErrors: ["slice 2: Model: unknown model x", "another"],
      rerun: "opus",
      rerunFailed: "EACCES",
      cli: "claude",
      cliFailed: "machine.json: can't read",
      drain: "usage is at 96%",
      headless: "yes",
      headlessWarn: "slice-session: warned",
    });
  });

  it("reads a bare rerun as no rerun model", () => {
    expect(rules.probeAnswer("rerun opus\nrerun").rerun).toBe("");
    expect(rules.probeAnswer("rerun  spaced").rerun).toBe(" spaced");
  });

  it("reads the plan's Stack, Model and Repo, each null when the fields have no such line", () => {
    expect(rules.planFields([])).toEqual({ stack: null, model: null, repo: null });
    expect(rules.planFields(["Stack: yes", "Model: opus", "Repo: tribble", "Check: unit"])).toEqual({
      stack: "yes",
      model: "opus",
      repo: "tribble",
    });
    expect(rules.planFields(["Model: "])).toEqual({ stack: null, model: "", repo: null });
  });
});

describe("a slice's side", () => {
  it("is asked when the plan's Repo names another project", () => {
    expect(rules.sideAsked("tribble", "risa")).toBe(true);
    expect(rules.sideAsked("risa", "risa")).toBe(false);
    expect(rules.sideAsked("", "risa")).toBe(false);
    expect(rules.sideAsked(null, "risa")).toBe(false);
  });

  it("is refused to a project that isn't Risa's own", () => {
    for (const self of ["", "false", "yes"])
      expect(rules.sideRefusal({ topic: "shelf", n: "2", repo: "tribble", self })).toMatch(
        /(?=.*shelf-2)(?=.*tribble)(?=.*tool\.self)/,
      );
    expect(rules.sideRefusal({ topic: "shelf", n: "2", repo: "tribble", self: "true" })).toBe("");
  });

  it("is handed this start's slot, its stack choice and its rerun's reason", () => {
    expect(rules.sideStart({ slot: "", stack: "", redo: "" })).toEqual({ opts: [], redo: [] });
    expect(rules.sideStart({ slot: "7", stack: "1", redo: "code-blocker" })).toEqual({
      opts: ["--slot", "7", "--stack"],
      redo: ["--redo", "code-blocker"],
    });
    expect(rules.sideStart({ slot: "", stack: "0", redo: "" })).toEqual({ opts: ["--no-stack"], redo: [] });
  });
});

describe("a slice's model and stack", () => {
  it("stops on a rerun model that couldn't be read", () => {
    const line = rules.rerunRefusal({ topic: "shelf", n: "2", rerunFailed: "EACCES: redo.json" });
    for (const word of ["shelf-2", "EACCES: redo.json"]) expect(line).toContain(word);
    expect(rules.rerunRefusal({ topic: "shelf", n: "2", rerunFailed: "" })).toBe("");
  });

  it("takes its stack from the plan's Stack field, no plan or no field meaning none", () => {
    expect(rules.sliceStack({ n: "2", planned: "yes", stack: "" })).toEqual({
      line: expect.stringMatching(/^(?=.*slice 2)(?=.*Stack: yes)(?!.*--stack)/),
      stack: "1",
    });
    expect(rules.sliceStack({ n: "2", planned: "no", stack: "" })).toEqual({
      line: expect.stringMatching(/^(?=.*slice 2)(?=.*Stack: no)(?!.*--stack)/),
      stack: "0",
    });
    expect(rules.sliceStack({ n: "2", planned: null, stack: "" })).toEqual({
      line: expect.stringMatching(/^(?=.*slice 2)(?=.*Stack: no)(?!.*--stack)/),
      stack: "0",
    });
    expect(rules.sliceStack({ n: "2", planned: "Yes", stack: "" }).stack).toBe("0");
    expect(rules.sliceStack({ n: "2", planned: "", stack: "" })).toEqual({
      line: expect.stringMatching(/^(?=.*slice 2)(?!.*Stack: (yes|no))(?!.*--stack)/),
      stack: "0",
    });
  });

  it("lets --stack and --no-stack override the plan, saying so", () => {
    expect(rules.sliceStack({ n: "2", planned: "no", stack: "1" })).toEqual({
      line: expect.stringMatching(/^(?=.*slice 2)(?=.*Stack: no)(?=.*--stack)(?=.*--no-stack)/),
      stack: "1",
    });
    expect(rules.sliceStack({ n: "2", planned: "yes", stack: "0" })).toEqual({
      line: expect.stringMatching(/^(?=.*slice 2)(?=.*Stack: yes)(?=.*--stack)(?=.*--no-stack)/),
      stack: "0",
    });
  });
});
