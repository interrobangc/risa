// The order of a start on literal facts (./new-start.ts): every refusal alone, two at once giving the first of
// loops/commands/new.sh's order, and what was read by then. No repository, stack or session is on disk.
import { describe, expect, it } from "vitest";
import { newFirst, newLast, newSlice } from "./new-start.ts";

const prefixes = { prd: "prd/", slice: "slice/", plan: "plan/", hotfix: "hotfix/" };
const PLAN = "# Plan\n\n## Slice 2: Two\n\nStack: no\n";

/** What every kind's last refusals read: nothing in the way, with what was read in `read`. @param {string[]} read */
const last = (read) => {
  const late = (/** @type {string} */ name, /** @type {any} */ value) => (/** @type {string} */ at) => (
    read.push(`${name} ${at}`),
    value
  );
  return {
    loops: "/r/.loops",
    hasStackUp: true,
    planning: false,
    exists: late("exists", false),
    refThere: late("refThere", true),
    branchThere: late("branchThere", false),
    inRepo: late("inRepo", true),
    say: (/** @type {string} */ line) => void read.push(`say ${line}`),
  };
};

/** newFirst's facts for `new prd shelf`. @param {Partial<import("./new-start.ts").FirstFacts>} over */
const first = (over = {}) => {
  /** @type {string[]} */
  const read = [];
  /** @type {import("./new-start.ts").FirstFacts} */
  const f = {
    ...last(read),
    kind: "prd",
    topic: "shelf",
    rest: [],
    restart: false,
    continuing: false,
    base: "",
    stack: "",
    trunk: "dev",
    prefixes,
    prdCmd: "risa",
    crossHome: "",
    prds: () => (read.push("prds"), { count: 1, max: 4, from: "default" }),
    enabled: () => (read.push("enabled"), true),
    ...over,
  };
  return { f, read };
};

describe("every kind's first refusals, in the script's order", () => {
  it("makes a topic's worktree from the trunk with a stack, reading the cap, the folder and the base", () => {
    const { f, read } = first();
    expect(newFirst(f)).toEqual({
      does: "make",
      name: "shelf",
      branch: "prd/shelf",
      base: "dev",
      stack: "1",
      detached: "no",
    });
    expect(read).toEqual(["prds", "exists /r/.loops/shelf", "exists /r/.loops/shelf", "refThere dev"]);
  });

  it("refuses a bad topic before anything else, reading nothing", () => {
    const { f, read } = first({ topic: "Shelf", restart: true, kind: "nope" });
    expect(newFirst(f)).toEqual({
      refuse: [
        'refused: topic "Shelf": lowercase letters, digits and dashes, starting with a letter or digit',
      ],
    });
    expect(read).toEqual([]);
  });

  it("refuses --restart on another kind before the kind is looked at", () => {
    expect(newFirst(first({ kind: "nope", continuing: true }).f)).toEqual({
      refuse: ["--restart and --continue are a slice's"],
    });
  });

  it("refuses a kind that is none", () => {
    expect(newFirst(first({ kind: "nope" }).f)).toEqual({
      refuse: ["kind must be prd, slice, plan, hotfix or review"],
    });
  });

  it("refuses a topic's worktree at the cap before its folder or base is judged", () => {
    const { f } = first({ prds: () => ({ count: 4, max: 4, from: "default" }), refThere: () => false });
    expect(newFirst(f)).toEqual({
      refuse: ["already 4 PRD worktrees (cap 4; from default: risa dispatch --cap <n> changes it)"],
    });
  });

  it("refuses a topic's folder that is there, the cap not counting against it", () => {
    const { f } = first({ prds: () => ({ count: 4, max: 4, from: "default" }), exists: () => true });
    expect(newFirst(f)).toEqual({ refuse: ["/r/.loops/shelf already exists"] });
  });

  it("asks the cap of a topic only", () => {
    for (const kind of ["plan", "hotfix", "review"]) {
      const { f, read } = first({ kind });
      expect(newFirst(f)).toMatchObject({ does: "make", stack: "0" });
      expect(read).not.toContain("prds");
    }
  });

  it("refuses a review with a stack before its folder is looked at", () => {
    const { f, read } = first({ kind: "review", stack: "1" });
    expect(newFirst(f)).toEqual({ refuse: ["refused: a review worktree is stackless: no --stack"] });
    expect(read).toEqual([]);
  });

  it("gives a repo with no stack hooks no stack, saying so before the folder and the base are judged", () => {
    const { f, read } = first({ hasStackUp: false, refThere: () => false });
    expect(newFirst(f)).toEqual({ refuse: ["no branch dev"] });
    expect(read).toContain("say no stack hooks in the config: shelf gets no stack");
    expect(newFirst(first({ hasStackUp: false }).f)).toMatchObject({ does: "make", stack: "0" });
  });

  it("refuses a folder that is there before a base git doesn't know", () => {
    const { f } = first({ kind: "hotfix", exists: () => true, refThere: () => false });
    expect(newFirst(f)).toEqual({ refuse: ["/r/.loops/hotfix-shelf already exists"] });
  });

  it("takes --base, and refuses one git doesn't know", () => {
    expect(newFirst(first({ base: "release/1" }).f)).toMatchObject({ base: "release/1" });
    expect(newFirst(first({ base: "release/1", refThere: () => false }).f)).toEqual({
      refuse: ["no branch release/1"],
    });
  });

  it("detaches a planner's checkout for a store topic the repo holds nothing of, and asks the home of one it holds", () => {
    const store = first({ kind: "plan", planning: true, inRepo: () => false });
    expect(newFirst(store.f)).toMatchObject({ does: "make", name: "plan-shelf", detached: "yes" });
    expect(store.read).toContain("branchThere plan/shelf");
    expect(newFirst(first({ kind: "plan", planning: true }).f)).toMatchObject({ detached: "ask" });
    expect(newFirst(first({ kind: "plan", planning: true, branchThere: () => true }).f)).toMatchObject({
      detached: "no",
    });
    const repo = first({ kind: "plan" });
    expect(newFirst(repo.f)).toMatchObject({ detached: "no" });
    expect(repo.read).toEqual(["exists /r/.loops/plan-shelf", "refThere dev"]);
  });
});

describe("a slice's first refusals", () => {
  /** @param {Partial<import("./new-start.ts").FirstFacts>} over */
  const slice = (over = {}) => first({ kind: "slice", rest: ["2"], ...over });

  it("goes on to the slice's own start, with its words read", () => {
    const { f, read } = slice({ rest: ["2", "--redo", "code-blocker"] });
    expect(newFirst(f)).toEqual({
      does: "slice",
      n: "2",
      restart: false,
      continuing: false,
      redo: "code-blocker",
    });
    expect(read).toEqual(["exists /r/.loops/shelf-2"]);
  });

  it("leaves a missing or empty number to the shell's own words", () => {
    expect(newFirst(slice({ rest: [] }).f)).toEqual({ missing: "n" });
    expect(newFirst(slice({ rest: ["", "--nope"] }).f)).toEqual({ missing: "n" });
  });

  it("refuses a number that isn't digits before its other words are read", () => {
    expect(newFirst(slice({ rest: ["two", "--nope"] }).f)).toEqual({ refuse: ["slice number: digits"] });
  });

  it("refuses a word it doesn't take, and leaves a --redo with no reason to the shell", () => {
    expect(newFirst(slice({ rest: ["2", "--nope"] }).f)).toEqual({
      refuse: ["slice takes --restart, --continue or --redo <why>, not --nope"],
    });
    expect(newFirst(slice({ rest: ["2", "--redo"] }).f)).toEqual({ missing: "redo" });
  });

  it("refuses a rerun with a restart given before the kind or after the number", () => {
    const line = { refuse: ["--redo continues the slice itself: not with --restart or --continue"] };
    expect(newFirst(slice({ restart: true, rest: ["2", "--redo", "code-blocker"] }).f)).toEqual(line);
    expect(newFirst(slice({ rest: ["2", "--continue", "--redo", "code-blocker"] }).f)).toEqual(line);
  });

  it("restarts the session of a worktree that is there, and refuses with none", () => {
    expect(newFirst(slice({ rest: ["2", "--restart"], exists: () => true }).f)).toEqual({
      does: "restart",
      n: "2",
      restart: true,
      continuing: false,
      redo: "",
    });
    expect(newFirst(slice({ restart: true }).f)).toEqual({
      refuse: ["--restart: no worktree /r/.loops/shelf-2"],
    });
  });

  it("starts a --continue session on a worktree that is there, where slices start headless and not in a side", () => {
    const here = slice({ continuing: true, exists: () => true });
    expect(newFirst(here.f)).toMatchObject({ does: "continue", continuing: true });
    expect(here.read).toEqual(["enabled"]);
    expect(newFirst(slice({ continuing: true, exists: () => true, enabled: () => false }).f)).toMatchObject({
      does: "slice",
    });
    const side = slice({ continuing: true, exists: () => true, crossHome: "/h/.loops/t" });
    expect(newFirst(side.f)).toMatchObject({ does: "slice" });
    expect(side.read).toEqual([]);
    expect(newFirst(slice({ continuing: true }).f)).toMatchObject({ does: "slice", continuing: true });
  });
});

/** newSlice's facts for a new slice 2 of `shelf` whose committed plan has its section. @param {Partial<import("./new-start.ts").SliceFacts>} over */
const sliceFacts = (over = {}) => {
  /** @type {string[]} */
  const read = [];
  const late = (/** @type {string} */ name, /** @type {any} */ value) => () => (read.push(name), value);
  /** @type {import("./new-start.ts").SliceFacts} */
  const f = {
    ...last(read),
    kind: "slice",
    topic: "shelf",
    n: "2",
    restart: false,
    continuing: false,
    redo: "",
    base: "",
    stack: "",
    planFile: "",
    trunk: "dev",
    prefixes,
    planName: "plans/shelf-plan.md",
    project: "risa",
    self: "true",
    rows: late("rows", true),
    replan: late("replan", { code: 3, said: "" }),
    forward: late("forward", undefined),
    readable: late("readable", true),
    fileText: late("fileText", PLAN),
    repoText: (ref) => (read.push(`repoText ${ref}`), PLAN),
    storeText: late("storeText", ""),
    probe: (text) => (
      read.push(`probe ${text === null ? "bare" : "fields"}`),
      { code: 0, out: "usual sonnet\nfield Stack: no\nenabled yes" }
    ),
    ...over,
  };
  return { f, read };
};
const probing = (/** @type {string} */ out) => () => ({ code: 0, out });

describe("a slice's start, in the script's order", () => {
  it("makes a new slice from its topic's branch on the plan's model, each read in its turn", () => {
    const { f, read } = sliceFacts();
    expect(newSlice(f)).toEqual({
      does: "make",
      name: "shelf-2",
      branch: "slice/shelf/2",
      base: "prd/shelf",
      stack: "0",
      detached: "no",
      model: "sonnet",
      fromStore: false,
      headless: "yes",
      headlessWarn: "",
    });
    expect(read).toEqual([
      "branchThere slice/shelf/2",
      "rows",
      "replan",
      "branchThere slice/shelf/2",
      "forward",
      "repoText prd/shelf:plans/shelf-plan.md",
      "storeText",
      "branchThere slice/shelf/2",
      "probe fields",
      "say plan: slice 2 says Stack: no",
      "exists /r/.loops/shelf-2",
      "refThere prd/shelf",
    ]);
  });

  it("refuses a topic flagged replan before its base is forwarded or its plan read", () => {
    const { f, read } = sliceFacts({ replan: () => ({ code: 0, said: "" }) });
    expect(newSlice(f)).toEqual({
      refuse: [
        "refused: shelf is flagged replan: land what is merged, then rotate (no new slice until it is replanned)",
      ],
    });
    expect(read).toEqual(["branchThere slice/shelf/2", "rows"]);
  });

  it("refuses when the replan check can't tell", () => {
    expect(newSlice(sliceFacts({ replan: () => ({ code: 1, said: "Error: x\nat y" }) }).f)).toEqual({
      refuse: [
        "refused: can't tell whether shelf is flagged replan (commands/close-verdict.ts replan-close exited 1): Error: x",
      ],
    });
  });

  it("asks no replan of a rerun, and resumes a branch that is there with no replan check, forward or section", () => {
    const rerun = sliceFacts({ redo: "code-blocker", replan: () => ({ code: 0, said: "" }) });
    expect(newSlice(rerun.f)).toMatchObject({ does: "make" });
    expect(rerun.read).not.toContain("rows");
    const resumed = sliceFacts({ branchThere: () => true, repoText: () => "# Plan with no section" });
    expect(newSlice(resumed.f)).toMatchObject({ does: "make" });
    expect(resumed.read).toEqual([
      "storeText",
      "probe fields",
      "say plan: slice 2 says Stack: no",
      "exists /r/.loops/shelf-2",
      "refThere prd/shelf",
    ]);
  });

  it("reads a --plan-file in place of the committed plan, forwarding no base here", () => {
    const { f, read } = sliceFacts({ planFile: "/tmp/side.md" });
    expect(newSlice(f)).toMatchObject({ does: "make", fromStore: false });
    expect(read).toContain("fileText");
    expect(read).not.toContain("forward");
    expect(read.filter((r) => r.startsWith("repoText"))).toEqual([]);
  });

  it("refuses a --plan-file that can't be read, and names the file in a missing section's line", () => {
    expect(newSlice(sliceFacts({ planFile: "/tmp/side.md", readable: () => false }).f)).toEqual({
      refuse: ["--plan-file /tmp/side.md: no such file"],
    });
    expect(newSlice(sliceFacts({ planFile: "/tmp/side.md", fileText: () => "# Plan" }).f)).toEqual({
      refuse: [
        'refused: slice shelf-2: no "Slice 2" section in the committed plan (/tmp/side.md); commit the plan first',
      ],
    });
  });

  it("reads the plan at --base when one is given", () => {
    const { f, read } = sliceFacts({ base: "release/1" });
    expect(newSlice(f)).toMatchObject({ base: "release/1" });
    expect(read).toContain("repoText release/1:plans/shelf-plan.md");
  });

  it("takes the store's plan when the read brought one, and names the store in a missing section's line", () => {
    const store = sliceFacts({ repoText: () => "", storeText: () => PLAN });
    expect(newSlice(store.f)).toMatchObject({ does: "make", fromStore: true });
    expect(newSlice(sliceFacts({ storeText: () => "# Store plan" }).f)).toEqual({
      refuse: [
        'refused: slice shelf-2: no "Slice 2" section in the saved plan (inbox store: shelf-plan.md); save the plan first (backlog plans save shelf)',
      ],
    });
  });

  it("starts a slice with no plan at all on the usual model, no stack, its fields never asked", () => {
    const { f, read } = sliceFacts({
      repoText: () => "",
      probe: (text) => (
        read.push(String(text)),
        { code: 0, out: "usual sonnet\nfield Stack: yes\nfield Repo: tribble\nfields-error nope" }
      ),
    });
    expect(newSlice(f)).toMatchObject({ does: "make", model: "sonnet", stack: "0", headless: "no" });
    expect(read).toContain("null");
    expect(read).toContain("say plan: slice 2 says Stack: no");
  });

  it("refuses when the probe didn't end well", () => {
    expect(newSlice(sliceFacts({ probe: () => ({ code: 2, out: "" }) }).f)).toEqual({
      refuse: ["refused: slice shelf-2: couldn't read its start (commands/slice-probe-front.ts exited 2)"],
    });
  });

  it("refuses with each wrong field's line", () => {
    expect(
      newSlice(
        sliceFacts({
          probe: probing("fields-error slice 2: Model: unknown x\nfields-error two\nfield Repo: tribble"),
        }).f,
      ),
    ).toEqual({
      refuse: ["slice 2: Model: unknown x", "two"],
    });
  });

  it("hands a slice whose Repo names another project to its side, with the plan, before its model or stack is said", () => {
    const { f, read } = sliceFacts({ probe: probing("field Repo: tribble\nrerun-failed EACCES") });
    expect(newSlice(f)).toEqual({ does: "side", repo: "tribble", text: PLAN });
    expect(read.filter((r) => r.startsWith("say"))).toEqual([]);
    expect(newSlice(sliceFacts({ probe: probing("field Repo: risa\nfield Stack: no") }).f)).toMatchObject({
      does: "make",
    });
  });

  it("refuses a side to a project that isn't Risa's own", () => {
    expect(newSlice(sliceFacts({ self: "", probe: probing("field Repo: tribble") }).f)).toEqual({
      refuse: [
        "refused: slice shelf-2: Repo: tribble is another project; only Risa's own topics (tool.self) change a subproject: what this topic needs from Risa is a Risa backlog item first",
      ],
    });
  });

  it("stops on a rerun model that couldn't be read, before the stack is said", () => {
    const { f, read } = sliceFacts({ probe: probing("field Stack: yes\nrerun-failed EACCES") });
    expect(newSlice(f)).toEqual({
      refuse: ["couldn't read slice shelf-2's rerun model (build/redo-log.ts model): EACCES"],
    });
    expect(read.filter((r) => r.startsWith("say"))).toEqual([]);
  });

  it("takes the rerun's model over the plan's, and the plan's over the usual", () => {
    const model = (/** @type {string} */ out) => newSlice(sliceFacts({ probe: probing(out) }).f);
    expect(model("usual sonnet\nfield Model: opus\nrerun fable")).toMatchObject({ model: "fable" });
    expect(model("usual sonnet\nfield Model: opus")).toMatchObject({ model: "opus" });
    expect(model("usual sonnet\nfield Model: opus\nrerun")).toMatchObject({ model: "opus" });
    expect(model("usual sonnet")).toMatchObject({ model: "sonnet" });
  });

  it("gives a stack for Stack: yes or --stack, and none where the repo has no stack hooks", () => {
    const yes = probing("field Stack: yes");
    expect(newSlice(sliceFacts({ probe: yes }).f)).toMatchObject({ stack: "1" });
    expect(newSlice(sliceFacts({ probe: yes, stack: "0" }).f)).toMatchObject({ stack: "0" });
    expect(newSlice(sliceFacts({ stack: "1" }).f)).toMatchObject({ stack: "1" });
    const bare = sliceFacts({ probe: yes, hasStackUp: false });
    expect(newSlice(bare.f)).toMatchObject({ stack: "0" });
    expect(bare.read.filter((r) => r.startsWith("say"))).toEqual([
      "say plan: slice 2 says Stack: yes",
      "say no stack hooks in the config: shelf-2 gets no stack",
    ]);
  });

  it("refuses a folder that is there, but a rerun's, then a base git doesn't know, then the drain", () => {
    const drained = probing("field Stack: no\ndrain usage is at 96%\ncli-failed machine.json: bad");
    expect(newSlice(sliceFacts({ probe: drained, exists: () => true, refThere: () => false }).f)).toEqual({
      refuse: ["/r/.loops/shelf-2 already exists"],
    });
    expect(
      newSlice(
        sliceFacts({ probe: drained, redo: "code-blocker", exists: () => true, refThere: () => false }).f,
      ),
    ).toEqual({
      refuse: ["no branch prd/shelf"],
    });
    expect(newSlice(sliceFacts({ probe: drained }).f)).toEqual({
      refuse: ["machine.json: bad", "refused: slice shelf-2: its CLI is unknown"],
    });
    expect(newSlice(sliceFacts({ probe: probing("drain usage is at 96%") }).f)).toEqual({
      refuse: ["refused: slice shelf-2: usage is at 96%"],
    });
  });

  it("passes on what the probe said of headless starts", () => {
    expect(
      newSlice(sliceFacts({ probe: probing("enabled no\nenabled-warn slice-session: warned") }).f),
    ).toMatchObject({
      headless: "no",
      headlessWarn: "slice-session: warned",
    });
  });
});

describe("the last refusals alone", () => {
  it("never asks the drain of another kind", () => {
    /** @type {string[]} */
    const read = [];
    const named = { name: "hotfix-leak", branch: "hotfix/leak", base: "dev", stack: "0" };
    expect(
      newLast({ ...last(read), kind: "hotfix", topic: "leak" }, named, {
        n: "",
        redo: "",
        cliFailed: "x",
        drain: "y",
      }),
    ).toEqual({ does: "make", ...named, detached: "no" });
  });
});
