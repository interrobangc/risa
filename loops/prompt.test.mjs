// The session prompts (prompt.sh) against a throwaway repo with the scripts
// copied in: the plain prompts, the resume and continue variants, and the
// every-step _Status_ rule. Nothing here starts a session.
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FIXTURE_CONFIG } from "./test-support/config-fixture.mjs";
import { roleDoc } from "./prompts/doc.ts";
import { CITATION, NOT_HANDBOOK, sectionHeadings } from "./checks/docs-headings.ts";
import { readClaims, slicePath } from "./dispatch/slice-claims.ts";
import { copyLoops } from "./test-support/test-loops-files.mjs";
import { runGroup, spawnGroup, tempDir } from "./test-support/test-temp.mjs";

const HERE = new URL(".", import.meta.url).pathname;
const git = (cwd, ...a) => execFileSync("git", ["-C", cwd, ...a], { encoding: "utf8", stdio: "pipe" }).trim();

const PLAN = `# Plan: T

## Status

| Slice | Wave | State |
| ----- | ---- | ----- |
| 1     | 1    | not started |

## Slice 1: Stackless

Stack: no · Reads: docs/loops.md · Tests: unit

## Slice 2: Needs a stack

Stack: yes · Reads: none · Tests: e2e:invites
`;

// A topic with a PRD: slices cite its parts, and one decision row names an item.
const V_PLAN = `# Plan: V

## Status

| Slice | Wave | State |
| ----- | ---- | ----- |
| 1     | 1    | not started |

## Architectural decisions

- **Tooling only:** every slice follows this.

## Slice 1: The store

Stack: no · Reads: docs/agents/machinery.md · Tests: unit

**User stories:** US 1 to 2.

**Build:** the PRD's _The store_ and the _Quiet rule_ row (B-9).

## Slice 2: The brief

Stack: no · Reads: none · Tests: unit

**Build:** the PRD's _The brief_, nothing else.
`;

const V_PRD = `# PRD: V

## Decisions

| Decision                         | Why    | Source     | Cost |
| -------------------------------- | ------ | ---------- | ---- |
| **Quiet rule:** stores are quiet | asked  | assumed    | low  |
| Briefs are short                 | budget | item B-9   | low  |
| Briefs name no model             | rules  | item B-10  | low  |

## User stories

1. As a loop, I want a store, so that I keep things.
2. As a loop, I want it quiet, so that I hear nothing.
3. As a loop, I want a brief, so that I know things.

## Implementation decisions

- **The store** keeps one file per record.
- **The brief:** prints a short text.
`;

// A fixes topic, its slices under wave headings and no PRD.
const FIXES_PLAN = `# Plan: fixes-w

## Status

| Slice | Wave | State |
| ----- | ---- | ----- |
| 4     | 2    | not started |

## Wave 1

The first wave's intro.

### Slice 3: An old fix

Stack: no · Reads: plans/fixes-rules.md · Tests: unit

Old fix text.

## Wave 2

The second wave's intro: slice 4 goes first.

### Slice 4: A new fix (B-40)

Stack: no · Reads: plans/fixes-rules.md · Tests: unit

New fix text.

### Slice 5: Another fix

Stack: no · Reads: plans/fixes-rules.md · Tests: unit

Another fix text.
`;

let root, main, loops, machineBefore;
// The fake backlog answers `prd show` with the row's flags from FAKE_PRD_SHOW (comma-separated)
// and `list` with none, and fails everything else, as no backlog does: unset, the row read fails (a topic).
const FAKE_BACKLOG = `const [, , a, b, topic] = process.argv;
const mode = process.env.FAKE_PRD_SHOW;
if (a === "list") {
  console.log("[]");
  process.exit(0);
}
if (a !== "prd" || b !== "show" || mode === undefined) process.exit(1);
console.log(JSON.stringify({ topic, flags: mode ? mode.split(",") : [], state: "idle" }));
`;
// The backlog guide's task parts (RISA-1321).
const GUIDE_TASKS = ["prd", "run", "issue", "handoff", "session", "directive"];

beforeAll(() => {
  root = realpathSync(tempDir("prompt-test-"));
  main = join(root, "main");
  loops = join(main, ".loops");
  mkdirSync(join(main, "loops"), { recursive: true });
  mkdirSync(join(main, "plans"), { recursive: true });
  copyLoops(main, {
    roots: [
      "loops/prompts/slice-brief.ts",
      "loops/landing/cross.ts",
      "loops/asks/skeptic.ts",
      "loops/dispatch/slice-budget.ts",
    ],
    extra: ["prompt.sh", "shared/lib.sh", "backlog-config.sh"],
  });
  // A machine config of the `none` flavor, not this machine's: prompt.sh's flavor line
  // (flavor.ts, through captain.ts) stays off, as every expectation here assumes.
  const machine = join(root, "machine.json");
  writeFileSync(machine, JSON.stringify({ repos: [], flavor: "none" }));
  machineBefore = process.env.RISA_MACHINE_CONFIG;
  process.env.RISA_MACHINE_CONFIG = machine;
  cpSync(join(HERE, "prompts"), join(main, "loops/prompts"), { recursive: true });
  // The planner handbook, for the plan prompt's checklist (asks/skeptic.ts checklist plan).
  cpSync(join(HERE, "docs"), join(main, "loops/docs"), { recursive: true });
  writeFileSync(join(main, "plans/T-plan.md"), PLAN);
  writeFileSync(join(main, "plans/T-prd.md"), "# PRD: T\n");
  writeFileSync(join(main, "plans/V-plan.md"), V_PLAN);
  writeFileSync(join(main, "plans/V-prd.md"), V_PRD);
  writeFileSync(join(main, "plans/fixes-w-plan.md"), FIXES_PLAN);
  mkdirSync(join(main, "backlog"), { recursive: true });
  writeFileSync(join(main, "backlog/backlog.mjs"), FAKE_BACKLOG);
  git(root, "init", "-q", "-b", "dev", main);
  git(main, "add", ".");
  git(main, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--no-verify", "-m", "chore: init");
});

afterAll(() => {
  if (machineBefore === undefined) delete process.env.RISA_MACHINE_CONFIG;
  else process.env.RISA_MACHINE_CONFIG = machineBefore;
  rmSync(root, { recursive: true, force: true });
});

// The sections a prompt chose, in order (prompt.sh's RISA_PROMPT_SECTIONS, RISA-2879): the
// cases from the orchestrator block through the plan and backlog block check which blocks a
// prompt printed, never their words; data that drives the text (paths, branches, the plan's
// parts) by its value.
// A render is one bash and about fifteen node starts (prompt.sh and the prompt modules it runs),
// a second or two each and far more under load: one at a time, the file took minutes and its cases
// timed out (RISA-3454, RISA-2828, RISA-2907). So each describe's beforeAll renders what its cases
// read at once, a few at a time (warm), and each case reads the result (rendered, prompt). A case
// whose prompt depends on anything else (the dispatcher's lock, a claimed slot, a module set
// aside) renders on its own (sectionedNow, renderedNow).
/** @typedef {{ code: number | null, out: string, err: string, sections: string[] }} Render */
let sectionsRun = 0;
const sectionsFile = () => join(root, `sections-${++sectionsRun}`);
const readSections = (/** @type {string} */ file) =>
  existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : [];
/** @returns {Render} */
const sectionedNow = (/** @type {string[]} */ args, /** @type {Record<string, string>} */ env = {}) => {
  const file = sectionsFile();
  const r = runGroup("bash", [join(main, "loops/prompt.sh"), ...args], {
    cwd: main,
    encoding: "utf8",
    env: { ...process.env, ...env, RISA_PROMPT_SECTIONS: file },
  });
  return { code: r.status, out: String(r.stdout), err: String(r.stderr), sections: readSections(file) };
};
// At most this many renders run at once: enough to overlap their node starts, few enough that a
// busy machine's file doesn't add a dozen processes to its load.
const RENDERS_AT_ONCE = Math.max(2, Math.min(6, Math.floor(availableParallelism() / 2)));
let running = 0;
/** @type {(() => void)[]} */
const queued = [];
/** @returns {Promise<Render>} */
const sectionedLater = async (/** @type {string[]} */ args, /** @type {Record<string, string>} */ env) => {
  if (running >= RENDERS_AT_ONCE) await new Promise((go) => queued.push(() => go(undefined)));
  running++;
  try {
    const file = sectionsFile();
    const child = spawnGroup("bash", [join(main, "loops/prompt.sh"), ...args], {
      cwd: main,
      env: { ...process.env, ...env, RISA_PROMPT_SECTIONS: file },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    child.stdout?.setEncoding("utf8").on("data", (d) => (out += d));
    child.stderr?.setEncoding("utf8").on("data", (d) => (err += d));
    /** @type {number | null} */
    const code = await new Promise((done, fail) => {
      child.on("error", fail);
      child.on("close", (c) => done(c));
    });
    child.stopGroup();
    return { code, out, err, sections: readSections(file) };
  } finally {
    running--;
    queued.shift()?.();
  }
};
// One render per arguments and environment, shared by every case that reads it.
/** @type {Map<string, Render>} */
const renders = new Map();
const keyOf = (/** @type {string[]} */ args, /** @type {Record<string, string>} */ env) =>
  JSON.stringify([args, env]);
/** @typedef {{ args: string[], env: Record<string, string> }} Wanted */
/** @returns {Wanted} */
const want = (/** @type {string[]} */ args, /** @type {Record<string, string>} */ env = {}) => ({
  args,
  env,
});
/** Render each wanted prompt not rendered yet, a few at a time; a beforeAll awaits it. */
const warm = async (/** @type {Wanted[]} */ list) => {
  const todo = new Map(list.map(({ args, env }) => [keyOf(args, env), { args, env }]));
  await Promise.all(
    [...todo]
      .filter(([key]) => !renders.has(key))
      .map(async ([key, { args, env }]) => renders.set(key, await sectionedLater(args, env))),
  );
};
/** The render of ARGS in ENV, warmed or rendered now; a refusal too. */
const sectioned = (/** @type {string[]} */ args, /** @type {Record<string, string>} */ env = {}) => {
  const key = keyOf(args, env);
  const r = renders.get(key) ?? sectionedNow(args, env);
  renders.set(key, r);
  return r;
};
const prompt = (/** @type {string[]} */ ...args) => sectioned(args);
const ok = (/** @type {Render} */ r) => {
  expect(r.err).toBe("");
  expect(r.code).toBe(0);
  return r;
};
const renderedNow = (/** @type {string[]} */ args, /** @type {Record<string, string>} */ env = {}) =>
  ok(sectionedNow(args, env));
const rendered = (/** @type {string[]} */ args, /** @type {Record<string, string>} */ env = {}) =>
  ok(sectioned(args, env));
/** The environment naming NAME.json, the fixture's config edited; the same file each call. */
const configEnv = (/** @type {string} */ name, /** @type {(c: any) => void} */ edit) => {
  const config = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  edit(config);
  const file = join(root, `${name}.json`);
  writeFileSync(file, JSON.stringify(config));
  return { RISA_CONFIG: file };
};
/** Whether section A comes before section B, both present. */
const inOrder = (/** @type {string[]} */ sections, /** @type {string} */ a, /** @type {string} */ b) =>
  sections.includes(a) && sections.indexOf(a) < sections.indexOf(b);
// The test config turns the load gate off (vitest.config.mjs), and with it the slice budget:
// the budget cases turn it back on.
const BUDGET_ON = { RISA_LOAD_GATE: "" };
// A row that reads, with every flag that must neither make it standing nor put its skeptic on Fable.
const ORCHESTRATOR_OPUS_ROW = { FAKE_PRD_SHOW: "design,plan-skeptic-fable" };
const PLAN_OPUS_ROW = { FAKE_PRD_SHOW: "design,code-skeptic-fable" };
// The plan prompt most cases read, attended and unattended.
const PLAN_ARGS = ["plan", "T", "B-1", "B-2"];
const PLAN_AUTO_ARGS = ["plan", "T", "B-1", "--auto"];
const HOTFIX_ARGS = ["hotfix", "trim", "Trim the day summary"];

describe("orchestrator", () => {
  beforeAll(() =>
    warm([
      want(["orchestrator", "T"]),
      ...["standing", "design-fable", "code-skeptic-fable", "skeptic-fable"].map((row) =>
        want(["orchestrator", "T"], { FAKE_PRD_SHOW: row }),
      ),
      want(["orchestrator", "T"], ORCHESTRATOR_OPUS_ROW),
      ...[["--auto"], ["--resume"], ["--resume", "--auto"], ["--auto", "--resume"]].map((f) =>
        want(["orchestrator", "T", ...f]),
      ),
      want(["orchestrator", "T", "--bogus"]),
    ]),
  );

  it("plain: attended, asks for a landing mode last, neither resumes nor runs through; starts from the digest, the plan read on demand", () => {
    const { out, sections } = rendered(["orchestrator", "T"]);
    expect(sections[0]).toBe("orchestrator");
    expect(sections.slice(-2)).toEqual(["attended", "ask-first"]);
    expect(sections).not.toContain("resume");
    expect(sections).not.toContain("run-through");
    expect(out).toContain("orchestrator start T");
    expect(out).toContain("plans/T-prd.md");
    expect(out).toContain("plans/T-plan.md");
  });

  it("a standing row lands through Codex's review, a topic row reviews the wave's code first (RISA-2207)", () => {
    const standing = rendered(["orchestrator", "T"], { FAKE_PRD_SHOW: "standing" }).sections;
    expect(standing).toContain("standing");
    expect(standing).not.toContain("code-review");
    // A row read that fails counts as a topic, as land's code gate does.
    for (const env of [{}, ORCHESTRATOR_OPUS_ROW]) {
      const topic = rendered(["orchestrator", "T"], env).sections;
      expect(topic).toContain("code-review");
      expect(topic).not.toContain("standing");
    }
  });

  it("a topic row's code review runs on Fable only for the rows that name it (RISA-2674, RISA-2677)", () => {
    expect(rendered(["orchestrator", "T"], ORCHESTRATOR_OPUS_ROW).out).not.toContain('model: "fable"');
    for (const row of ["design-fable", "code-skeptic-fable", "skeptic-fable"]) {
      const { out, sections } = rendered(["orchestrator", "T"], { FAKE_PRD_SHOW: row });
      expect(sections).toContain("code-review");
      expect(out, row).toContain('model: "fable"');
    }
  });

  it("--auto runs through, never attended; attended, --resume follows _Status_ instead of asking first", () => {
    const [auto, resume, both] = [["--auto"], ["--resume"], ["--resume", "--auto"]].map(
      (f) => rendered(["orchestrator", "T", ...f]).sections,
    );
    for (const s of [auto, both]) {
      expect(s).toContain("run-through");
      expect(s).not.toContain("attended");
      expect(s).not.toContain("ask-first");
    }
    expect(auto).not.toContain("resume");
    expect(inOrder(both, "resume", "run-through")).toBe(true);
    expect(inOrder(resume, "resume", "attended")).toBe(true);
    expect(resume).not.toContain("run-through");
    expect(resume).not.toContain("ask-first");
  });

  it("reruns a stepped-up hand-off with its own reason (RISA-2852)", () => {
    expect(rendered(["orchestrator", "T"]).out).toContain("--redo stepped-up");
  });

  it("--resume --auto in either order renders the same prompt", () => {
    const a = rendered(["orchestrator", "T", "--resume", "--auto"]);
    const b = rendered(["orchestrator", "T", "--auto", "--resume"]);
    expect(a.out).toBe(b.out);
    expect(a.sections).toEqual(b.sections);
  });

  it("names this topic's slice worktrees and the backlog session by the project and the main checkout's folder", () => {
    const { name } = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    const { out } = rendered(["orchestrator", "T"]);
    expect(out).toContain(`backlog (${name})`);
    expect(out).toContain("`main-<n>`");
    expect(rendered(["orchestrator", "T", "--resume"]).out).toContain(`${loops}/T-<n>`);
  });

  it("refuses an unknown flag", () => {
    const r = prompt("orchestrator", "T", "--bogus");
    expect(r.code).toBe(1);
    expect(r.err).toContain("--bogus");
  });
});

describe("slice", () => {
  const testFileEnv = () =>
    configEnv("testfile-config", (c) => (c.commands = { ...c.commands, testFile: "echo test file:" }));
  beforeAll(() =>
    warm([
      ...[
        ["T", "1"],
        ["T", "2"],
        ["T", "2", "--continue"],
        ["fixes-w", "4"],
        ["V", "1"],
        ["T", "9"],
      ].map((a) => want(["slice", ...a])),
      want(["slice", "fixes-w", "99"]),
      want(["slice", "fixes-unread", "1"]),
      want(["slice", "T", "1"], testFileEnv()),
    ]),
  );

  it("plain: its fields, the slice's own section last, no continue", () => {
    const { out, sections } = rendered(["slice", "T", "1"]);
    expect(sections[0]).toBe("slice");
    expect(sections.at(-1)).toBe("brief");
    expect(sections).not.toContain("continue");
    expect(sections).not.toContain("stack");
    expect(out).toContain("  - Stack: no\n  - Reads: docs/loops.md\n  - Tests: unit\n");
    expect(out).toContain("## Slice 1: Stackless");
    expect(out).not.toContain("## Slice 2");
  });

  it("--continue: the plain prompt's sections with the continue block before the slice's own section", () => {
    const plain = rendered(["slice", "T", "2"]);
    const cont = rendered(["slice", "T", "2", "--continue"]);
    expect(plain.sections).toContain("stack");
    expect(plain.sections.at(-1)).toBe("brief");
    expect(cont.sections).toEqual([...plain.sections.slice(0, -1), "continue", "brief"]);
    expect(cont.out).toContain("  - Stack: yes\n  - Reads: none\n  - Tests: e2e:invites\n");
    const own = plain.out.slice(plain.out.indexOf("## Slice 2: Needs a stack"));
    expect(own).toContain("Tests: e2e:invites");
    expect(cont.out.endsWith(own)).toBe(true);
  });

  it("embeds its own section and the wave's intro, not another slice's text (a fixes plan)", () => {
    const { out, sections } = rendered(["slice", "fixes-w", "4"]);
    expect(sections.at(-1)).toBe("brief");
    expect(out).toContain("plans/fixes-w-plan.md");
    expect(out).toContain("The second wave's intro: slice 4 goes first.");
    expect(out).toContain("### Slice 4: A new fix (B-40)");
    expect(out).toContain("New fix text.");
    for (const other of ["first wave's intro", "Old fix text", "Slice 5", "Another fix text", "| Slice |"])
      expect(out).not.toContain(other);
  });

  it("embeds the PRD parts it cites and the whole Decisions table, not the uncited parts", () => {
    const { out, sections } = rendered(["slice", "V", "1"]);
    expect(sections.at(-1)).toBe("brief");
    expect(out).toContain("plans/V-prd.md");
    expect(out).toContain("- **Tooling only:** every slice follows this.");
    expect(out).toContain("**Build:** the PRD's _The store_");
    // Every row, cited or not (RISA-1342).
    expect(out).toContain("| **Quiet rule:** stores are quiet | asked | assumed | low |");
    expect(out).toContain("| Briefs are short | budget | item B-9 | low |");
    expect(out).toContain("| Briefs name no model | rules | item B-10 | low |");
    expect(out).toContain("- **The store** keeps one file per record.");
    expect(out).not.toContain("prints a short text");
    expect(out).toContain("1. As a loop, I want a store");
    expect(out).toContain("2. As a loop, I want it quiet");
    expect(out).not.toContain("I want a brief");
    expect(out).not.toContain("Slice 2: The brief");
  });

  it("a slice the plan lacks embeds no section: the agent reads the files", () => {
    const { out, sections } = rendered(["slice", "T", "9"]);
    expect(sections).not.toContain("brief");
    expect(out).toContain("plans/T-prd.md");
    expect(out).toContain("plans/T-plan.md");
  });

  it("refuses a fixes slice the plan no longer has: status-trim moved it to the history (RISA-2546)", () => {
    const r = prompt("slice", "fixes-w", "99");
    expect(r.code).toBe(1);
    expect(r.out).toBe("");
    expect(r.err).toContain("slice 99 is not in plans/fixes-w-plan.md");
  });

  it("keeps the warning and the defaults for a fixes topic whose plan can't be read", () => {
    const r = prompt("slice", "fixes-unread", "1");
    expect(r.err).not.toContain("is not in plans/");
  });

  it("starts slice-fields.ts once, keeping the warning and the unknown-Model refusal (RISA-3505)", () => {
    const bin = join(root, "node-shim");
    const log = join(bin, "starts");
    mkdirSync(bin);
    writeFileSync(
      join(bin, "node"),
      `#!/bin/sh\ncase "$*" in *slice-fields.ts*) echo start >>"${log}" ;; esac\nexec "${process.execPath}" "$@"\n`,
    );
    chmodSync(join(bin, "node"), 0o755);
    writeFileSync(
      join(main, "plans/W-plan.md"),
      "# Plan: W\n\n## Slice 1: No tests named\n\nStack: no · Reads: none\n\n## Slice 2: Bad model\n\nStack: no · Reads: none · Tests: unit · Model: tiny\n",
    );
    const extra = { PATH: `${bin}:${process.env.PATH}` };
    const { out, sections } = renderedNow(["slice", "W", "1"], extra);
    expect(readFileSync(log, "utf8")).toBe("start\n");
    expect(sections).toContain("fields-warning");
    expect(out).toContain("no Tests field");
    const bad = sectionedNow(["slice", "W", "2"], extra);
    expect(bad.code).toBe(1);
    expect(bad.out).toBe("");
    expect(bad.err).toContain('error: slice 2: Model must be opus or sonnet, not "tiny"');
  });

  it("names the Check: field's test files only when the config runs one file (RISA-1381)", () => {
    expect(rendered(["slice", "T", "1"]).sections).not.toContain("test-file");
    expect(rendered(["slice", "T", "1"], testFileEnv()).sections).toContain("test-file");
  });

  // A Sonnet slice (RISA-2851, RISA-2852): S-1 was cut after slice 9 merged, committed, merged
  // into prd/S, and slice 8 merged after it; its rerun is recorded in a watch dir of its own.
  describe("a Sonnet slice", () => {
    let watch, before;
    const commit = (/** @type {string} */ msg) =>
      git(
        main,
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@t",
        "commit",
        "-q",
        "--no-verify",
        "--allow-empty",
        "-m",
        msg,
      );
    const merge = (/** @type {string} */ branch) =>
      git(
        main,
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@t",
        "merge",
        "-q",
        "--no-ff",
        "--no-verify",
        "-m",
        `merge ${branch}`,
        branch,
      );
    const mergedSlice = (/** @type {number} */ n) => {
      git(main, "checkout", "-q", "-b", `slice/S/${n}`, "prd/S");
      commit(`feat: slice ${n}`);
      git(main, "checkout", "-q", "prd/S");
      merge(`slice/S/${n}`);
    };
    const rerun = { RISA_WATCH_DIR: "" };

    beforeAll(() => {
      writeFileSync(
        join(main, "plans/S-plan.md"),
        "# Plan: S\n\n## Slice 1: Mechanical\n\nStack: no · Reads: none · Tests: unit · Model: sonnet\n\nRename.\n",
      );
      git(main, "checkout", "-q", "-b", "prd/S", "dev");
      mergedSlice(9);
      before = git(main, "rev-parse", "HEAD");
      mergedSlice(1);
      git(main, "tag", "sonnet-attempt/S/1", "slice/S/1");
      mergedSlice(8);
      git(main, "checkout", "-q", "dev");
      watch = join(root, "watch-s");
      mkdirSync(join(watch, "S"), { recursive: true });
      writeFileSync(join(watch, "S/redo.jsonl"), `${JSON.stringify({ slice: 1, why: "stepped-up" })}\n`);
      rerun.RISA_WATCH_DIR = watch;
      const none = { RISA_WATCH_DIR: join(root, "watch-none") };
      return warm([
        want(["slice", "S", "1"], none),
        want(["slice", "S", "1", "--continue"], none),
        want(["slice", "S", "1"], rerun),
        want(["slice", "S", "1", "--continue"], rerun),
      ]);
    });

    it("not yet rerun, is told how to step up; an Opus slice and a rerun are not", () => {
      const fresh = rendered(["slice", "S", "1"], { RISA_WATCH_DIR: join(root, "watch-none") });
      expect(fresh.sections).toContain("step-up");
      expect(fresh.sections).not.toContain("rerun");
      expect(fresh.out).toContain('step-up "<why>"');
      expect(rendered(["slice", "T", "1"]).sections).not.toContain("step-up");
      expect(rendered(["slice", "S", "1"], rerun).sections).not.toContain("step-up");
    });

    it("rerun, reviews the attempt from the base its merge into prd/<topic> had, plain and continuing", () => {
      for (const flags of [[], ["--continue"]]) {
        const { out, sections } = rendered(["slice", "S", "1", ...flags], rerun);
        expect(inOrder(sections, "rerun", "brief")).toBe(true);
        expect(out).toContain(`git log --oneline ${before}..sonnet-attempt/S/1`);
      }
    });

    it("rerun and continuing, drops the lines that trust the commits; a plain --continue keeps them", () => {
      const trust = ["don't redo committed work", "don't rebuild"];
      const cont = rendered(["slice", "S", "1", "--continue"], rerun).out;
      const plain = rendered(["slice", "S", "1", "--continue"], {
        RISA_WATCH_DIR: join(root, "watch-none"),
      }).out;
      for (const line of trust) {
        expect(cont).not.toContain(line);
        expect(plain).toContain(line);
      }
    });
  });
});

// A plan whose slice 2 is in a subproject (a side): its Repo names the side's
// project, which a machine config lists beside the home (the fixture project).
const X_PLAN = `# Plan: X

### Slice 1: Home work

Stack: no · Reads: none · Tests: unit

Home text.

### Slice 2: Side work

Stack: no · Reads: none · Tests: unit · Repo: side

Side text.

### Slice 3: Elsewhere

Stack: no · Reads: none · Tests: unit · Repo: nowhere

Unlisted text.
`;

describe("slice in a subproject", () => {
  let side, machineFile;
  const xPrompt = (/** @type {string[]} */ ...args) => rendered(args, { RISA_MACHINE_CONFIG: machineFile });
  // Slice 2 continued with the budget on: one render, its text and its claim read by a case each.
  const queue = () => join(root, "queue-side");
  const continuedEnv = () => ({ RISA_MACHINE_CONFIG: machineFile, RISA_SLICE_QUEUE: queue(), ...BUDGET_ON });
  const continued = () => ({
    ...rendered(["slice", "X", "2", "--continue"], continuedEnv()),
    queue: queue(),
  });

  beforeAll(() => {
    writeFileSync(join(main, "plans/X-plan.md"), X_PLAN);
    side = join(root, "side");
    mkdirSync(side, { recursive: true });
    const base = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    const config = {
      ...base,
      name: "side",
      branches: {
        ...base.branches,
        prefixes: { ...base.branches.prefixes, prd: "feature/", slice: "task/" },
      },
      commands: { ...base.commands, check: "npm run verify", format: "npx biome format --write" },
    };
    writeFileSync(join(side, "risa.json"), JSON.stringify(config, null, 2));
    machineFile = join(root, "machine-x.json");
    writeFileSync(machineFile, JSON.stringify({ repos: [{ path: main }, { path: side, work: true }] }));
    const env = { RISA_MACHINE_CONFIG: machineFile };
    return warm([
      ...["1", "2", "3"].map((n) => want(["slice", "X", n], env)),
      want(["slice", "X", "2", "--continue"], continuedEnv()),
    ]);
  });

  it("names the side's worktree, branches, this topic's Risa and the side's check and formatter", () => {
    const { out, sections } = xPrompt("slice", "X", "2");
    const risa = join(main, "bin/risa");
    expect(sections).toContain("side");
    expect(sections).toContain("format");
    expect(out).toContain(`${side}/.loops/fixture-X-2`);
    expect(out).toContain("task/fixture-X/2");
    expect(out).toContain("feature/fixture-X");
    expect(out).not.toContain("prd/X");
    expect(out).toContain(`${risa} check`);
    expect(out).toContain(`${risa} job run`);
    expect(out).not.toContain("pnpm prd");
    expect(out).toContain("npm run verify");
    expect(out).toContain("npx biome format --write");
    expect(out).toContain("feat(fixture-X)");
    // The slice's items live in the home's backlog: its note runs from the home's worktree.
    expect(out).toContain(`(cd ${main} && pnpm backlog note`);
    expect(out).toContain("Side text.");
    const cont = continued();
    expect(cont.sections).toContain("continue");
    expect(cont.out).toContain("feature/fixture-X..HEAD");
    expect(cont.out).not.toContain("pnpm prd");
  });

  it("--continue claims its slot on the side's slice worktree, not the home's (RISA-2912)", () => {
    expect(readClaims(continued().queue).map((c) => c.path)).toEqual([
      slicePath(join(side, ".loops/fixture-X-2")),
    ]);
  });

  it("a home slice of the same plan names the home's worktree, branches and commands", () => {
    const { out, sections } = xPrompt("slice", "X", "1");
    expect(sections).not.toContain("side");
    expect(out).toContain(`${loops}/X-1`);
    expect(out).toContain("slice/X/1");
    expect(out).toContain("prd/X");
    expect(out).not.toContain("fixture-X");
    expect(out).toContain("pnpm prd check");
    expect(out).toContain("feat(X)");
    expect(out).not.toContain("(cd ");
  });

  it("an unlisted side prints the refusal and exits 1", () => {
    const r = sectioned(["slice", "X", "3"], { RISA_MACHINE_CONFIG: machineFile });
    expect(r.code).toBe(1);
    expect(r.out).toBe("");
    expect(r.err).toBe(
      `slice: ${machineFile} lists no repo named "nowhere"; add its main checkout to "repos" there: { "path": "<nowhere's main checkout>", "work": true }\n`,
    );
  });
});

// A re-spawned slice agent takes a slice slot as commands/new.sh's starts do (RISA-2912).
describe("--continue and the slice budget", () => {
  const budget = (/** @type {string[]} */ ...args) =>
    execFileSync("node", [join(main, "loops/dispatch/slice-budget.ts"), "--main", main, ...args], {
      encoding: "utf8",
      env: { ...process.env, ...BUDGET_ON, RISA_MAX_SLICES: "1" },
    });
  const CONTINUE = ["slice", "T", "1", "--continue"];
  const freeEnv = () => ({ RISA_SLICE_QUEUE: join(root, "queue-free"), RISA_MAX_SLICES: "1", ...BUDGET_ON });
  // The full queue's one slot is T-9's, claimed before its render.
  const fullEnv = () => ({ ...freeEnv(), RISA_SLICE_QUEUE: join(root, "queue-full"), RISA_SLICE_WAIT: "0" });

  beforeAll(() => {
    budget("--claim", join(loops, "T-9"), "--state", fullEnv().RISA_SLICE_QUEUE);
    return warm([want(CONTINUE, freeEnv()), want(CONTINUE, fullEnv())]);
  });

  it("with a slot free, claims it on the slice's worktree and hands it on until the agent is live", () => {
    const queue = freeEnv().RISA_SLICE_QUEUE;
    rendered(CONTINUE, freeEnv());
    const claims = readClaims(queue);
    expect(claims.map((c) => c.path)).toEqual([slicePath(join(loops, "T-1"))]);
    expect(claims[0]?.untilLive).toBe(true);
  });

  it("with the budget full, waits, names the slot's holder, and takes no slot", () => {
    const queue = fullEnv().RISA_SLICE_QUEUE;
    const r = sectioned(CONTINUE, fullEnv());
    expect(r.code).toBe(0);
    expect(r.err).toContain("T-9(starting)");
    expect(r.sections).toContain("continue");
    expect(readClaims(queue).map((c) => c.path)).toEqual([slicePath(join(loops, "T-9"))]);
  });

  it("fails loudly, printing no prompt, when the budget module is missing", () => {
    const cli = join(main, "loops/dispatch/slice-budget.ts");
    const aside = `${cli}.aside`;
    renameSync(cli, aside);
    try {
      const r = sectionedNow(CONTINUE, { RISA_SLICE_QUEUE: join(root, "queue-missing") });
      expect(r.code).toBe(1);
      expect(r.out).toBe("");
      expect(r.err).toContain(cli);
    } finally {
      renameSync(aside, cli);
    }
  });
});

describe("sending failures back", () => {
  it("every slice variant formats its changed files before each check, with the config's formatter (B-608)", () => {
    for (const args of [
      ["slice", "T", "1"],
      ["slice", "T", "2"],
      ["slice", "T", "2", "--continue"],
    ]) {
      const { out, sections } = rendered(args);
      expect(sections).toContain("format");
      expect(out).toContain("$(git diff --name-only --diff-filter=d prd/T)");
    }
  });

  it("the printed format step runs no formatter with no file changed, and gives it the changed ones (RISA-2384)", () => {
    const step = /`([^`]*--diff-filter=d prd\/T[^`]*)`/.exec(rendered(["slice", "T", "1"]).out)?.[1] ?? "";
    expect(step).not.toBe("");
    const dir = join(root, "format-step");
    mkdirSync(dir);
    // The fixture's formatter is `pnpm exec …`: a stand-in that logs its files, then reads stdin to its end.
    const log = join(root, "format-step.log");
    const stub = `pnpm() { echo "$@" >> '${log}'; cat; }`;
    git(dir, "init", "-q", "-b", "prd/T");
    writeFileSync(join(dir, "a.mjs"), "1\n");
    git(dir, "add", ".");
    const who = ["-c", "user.name=Fixture", "-c", "user.email=loop@example.test"];
    git(dir, ...who, "commit", "-q", "-m", "chore: start");
    const run = () => runGroup("bash", ["-c", `${stub}\n${step}`], { cwd: dir, encoding: "utf8" }).status;
    expect(run()).toBe(0);
    expect(existsSync(log)).toBe(false);
    writeFileSync(join(dir, "a.mjs"), "2\n");
    expect(run()).toBe(0);
    expect(readFileSync(log, "utf8").trim().split(" ").at(-1)).toBe("a.mjs");
  });
});

describe("plan and backlog", () => {
  // No preferences doc beside the config: the checklist verb fails.
  const noChecklistEnv = () => configEnv("no-checklist", () => {});
  const formerPrefixEnv = () =>
    configEnv("former-prefix", (c) =>
      Object.assign(c.backlog, { idPrefix: "RISA", formerIdPrefix: "B", zoneOverflowItem: "RISA-750" }),
    );
  /** The backlog prompt's brief file NAME, holding TEXT. */
  const brief = (/** @type {string} */ name, /** @type {string} */ text) => {
    const file = join(root, `${name}-brief.md`);
    writeFileSync(file, text);
    return file;
  };
  const quotedLine = '- 2026-01-05: "File the fictional export bug, then write its PRD."';
  const BRIEFS = {
    quoted: `## From the user\n\n${quotedLine}\n\nIn hand: a fictional label tidy.\n`,
    // A brief written before the heading was renamed still counts.
    legacy: "In hand: a tidy.\n\n## Directives\n\n- File the fictional bug.\n",
    plain: "In hand: a fictional label tidy.\n\n## Next\n\n- Review a plan.\n",
    // An empty brief is refused.
    empty: "\n",
  };
  /** The backlog prompt's arguments with brief KIND. */
  const briefArgs = (/** @type {keyof typeof BRIEFS} */ kind) => [
    "backlog",
    "--brief",
    brief(kind, BRIEFS[kind]),
  ];

  beforeAll(() =>
    warm([
      ...[PLAN_ARGS, PLAN_AUTO_ARGS, ["plan", "T", "--auto", "B-1"], ["plan", "T", "--resume"]].map((a) =>
        want(a),
      ),
      want(["backlog"]),
      want(PLAN_ARGS, noChecklistEnv()),
      want(["plan", "T", "B-1", "RISA-2"], formerPrefixEnv()),
      want(["plan", "T", "C-1"], formerPrefixEnv()),
      want(["plan", "T"]),
      want(["plan", "T"], PLAN_OPUS_ROW),
      ...["design-fable", "plan-skeptic-fable", "skeptic-fable"].map((row) =>
        want(["plan", "T"], { FAKE_PRD_SHOW: row }),
      ),
      want(["orchestrator", "fixes-ui"]),
      want(["backlog", "--guide"]),
      ...GUIDE_TASKS.map((t) => want(["backlog", "--guide", t])),
      want(["backlog", "--guide", "bogus"]),
      want(["backlog", "--guide", "prd", "run"]),
      ...Object.keys(BRIEFS).map((kind) => want(briefArgs(/** @type {keyof typeof BRIEFS} */ (kind)))),
    ]),
  );

  it("plan: its ids by value, attended and fresh; the backlog opening is the backlog's", () => {
    const { out, sections } = rendered(PLAN_ARGS);
    expect(sections[0]).toBe("plan");
    expect(sections).not.toContain("run-through");
    expect(sections).not.toContain("resume");
    expect(out).toContain("B-1 B-2");
    const backlog = rendered(["backlog"]).sections;
    expect(backlog[0]).toBe("backlog");
    expect(backlog).not.toContain("guide");
  });

  it("plan --auto runs through, in either argument order; --resume is refused", () => {
    for (const args of [["plan", "T", "--auto", "B-1"], PLAN_AUTO_ARGS]) {
      const { out, sections } = rendered(args);
      expect(sections).toContain("run-through");
      expect(out).toContain("B-1");
    }
    const r = prompt("plan", "T", "--resume");
    expect(r.code).toBe(1);
    expect(r.out).toBe("");
  });

  it("plan: the skeptic's checklist is its own block; with the checklist verb failing only it drops (RISA-1661)", () => {
    for (const args of [PLAN_ARGS, PLAN_AUTO_ARGS]) expect(rendered(args).sections).toContain("checklist");
    const { sections } = rendered(PLAN_ARGS, noChecklistEnv());
    expect(sections[0]).toBe("plan");
    expect(sections).not.toContain("checklist");
  });

  it("plan: each handbook section the prompt names is a heading of planner.md (RISA-1435)", () => {
    // The rule is docs-headings.ts's (badCitations, RISA-1921): the same headings and names.
    const headings = sectionHeadings(readFileSync(join(HERE, "docs/planner.md"), "utf8"));
    const notHandbook = NOT_HANDBOOK;
    for (const args of [PLAN_ARGS, PLAN_AUTO_ARGS]) {
      const { out } = rendered(args);
      const cited = [...out.matchAll(CITATION)].map((m) => m[1]);
      expect(cited.length).toBeGreaterThan(0);
      const missing = [...new Set(cited)].filter((s) => !notHandbook.has(s) && !headings.has(s));
      expect(missing).toEqual([]);
    }
  });

  it("plan reads a former id prefix's ids as the current prefix's and refuses another prefix", () => {
    const env = formerPrefixEnv();
    expect(rendered(["plan", "T", "B-1", "RISA-2"], env).out).toContain("RISA-1 RISA-2");
    const r = sectioned(["plan", "T", "C-1"], env);
    expect(r.code).not.toBe(0);
    expect(r.out).toBe("");
    expect(r.err).toContain("C-1");
  });

  it("plan lands into a log outside its worktree", () => {
    const log = rendered(PLAN_ARGS).out.match(/> "([^"]*land-plan-T\.log)" 2>&1/)?.[1] ?? "";
    expect(log).toBe("${TMPDIR:-/tmp}/land-plan-T.log");
  });

  it("the plan skeptic runs on Fable only for the rows that name it (RISA-2207, RISA-2677)", () => {
    expect(rendered(["plan", "T"], PLAN_OPUS_ROW).out).not.toContain('model: "fable"');
    for (const row of ["design-fable", "plan-skeptic-fable", "skeptic-fable"])
      expect(rendered(["plan", "T"], { FAKE_PRD_SHOW: row }).out, row).toContain('model: "fable"');
    // A row read that fails counts as no row.
    expect(rendered(["plan", "T"]).out).not.toContain('model: "fable"');
  });

  it("a fixes orchestrator carries the fixes topic's block; another topic doesn't", () => {
    const { out, sections } = rendered(["orchestrator", "fixes-ui"]);
    expect(sections).toContain("fixes-topic");
    expect(out).toContain("prd set fixes-ui hot=");
    expect(rendered(["orchestrator", "T"]).sections).not.toContain("fixes-topic");
  });

  it("the backlog guide reads the dispatcher only while its lock's pid is live", async () => {
    // With no lock the guide and its parts are the same renders the task parts' case reads.
    const guides = [
      ["backlog", "--guide"],
      ["backlog", "--guide", "prd"],
      ["backlog", "--guide", "run"],
    ];
    for (const args of guides) expect(rendered(args).sections).not.toContain("dispatcher");
    const lock = join(loops, ".dispatch.lock");
    mkdirSync(loops, { recursive: true });
    writeFileSync(lock, `${process.pid}\n`);
    try {
      // At once, as the warm renders are: nothing else runs while the lock is there.
      const [guide, ...parts] = (await Promise.all(guides.map((args) => sectionedLater(args, {})))).map(ok);
      for (const { sections } of [guide, ...parts]) expect(sections).toContain("dispatcher");
      expect(guide.out).toContain(`pid ${process.pid}`);
    } finally {
      rmSync(lock);
    }
    // A lock whose pid is gone is no running dispatcher.
    writeFileSync(lock, "999999\n");
    try {
      expect(renderedNow(["backlog", "--guide"]).sections).not.toContain("dispatcher");
    } finally {
      rmSync(lock);
    }
  });

  it("a brief quoting the user (either heading) carries its lines in place of the poll; a plain brief keeps the poll", () => {
    const withQuoted = rendered(briefArgs("quoted"));
    expect(withQuoted.sections).toEqual(expect.arrayContaining(["brief", "from-the-user"]));
    expect(withQuoted.out).toContain(quotedLine);
    expect(rendered(briefArgs("legacy")).sections).toContain("from-the-user");
    const withPlain = rendered(briefArgs("plain"));
    expect(withPlain.sections).toContain("brief");
    expect(withPlain.sections).not.toContain("from-the-user");
    expect(withPlain.out).toContain("In hand: a fictional label tidy.");
    const none = rendered(["backlog"]).sections;
    expect(none).not.toContain("brief");
    expect(none).not.toContain("from-the-user");
    const r = sectioned(briefArgs("empty"));
    expect(r.code).not.toBe(0);
    expect(r.out).toBe("");
  });

  // RISA-1321: the guide every start reads holds only the standing rules and the
  // catch-up's reads; each task's rules are its own part.
  it("backlog's --guide; each task's part is its own; a bad task is refused", () => {
    const core = rendered(["backlog", "--guide"]);
    expect(core.sections).toContain("guide");
    for (const t of GUIDE_TASKS) {
      const part = rendered(["backlog", "--guide", t]);
      expect(part.sections).toContain(`guide-${t}`);
      expect(part.out).not.toBe(core.out);
      expect(core.out).toContain(`\`${t}\``);
    }
    const bogus = prompt("backlog", "--guide", "bogus");
    expect(bogus.code).not.toBe(0);
    expect(bogus.err).toContain("bogus");
    expect(prompt("backlog", "--guide", "prd", "run").code).not.toBe(0);
  });
});

// From here on the same rule (RISA-2879): which blocks a prompt chose, and the data it
// carries by value (paths, branches, the commands a session runs), never its words.
describe("inbox", () => {
  beforeAll(() => warm([want(["inbox"]), want(["inbox", "T"])]));

  it("runs its commands on the main checkout, carries no optional block", () => {
    const { out, sections } = rendered(["inbox"]);
    expect(sections).toEqual(["inbox"]);
    for (const cmd of ["backlog inbox add", "prd report", "prd bye"])
      expect(out, cmd).toContain(`pnpm -s -C ${main} ${cmd}`);
  });

  it("refuses a topic", () => {
    const r = sectioned(["inbox", "T"]);
    expect(r.code).not.toBe(0);
    expect(r.out).toBe("");
  });
});

describe("bye", () => {
  const noRolesEnv = () => configEnv("no-roles", (c) => delete c.roles);
  beforeAll(() =>
    warm([
      ...[["orchestrator", "T"], PLAN_ARGS, HOTFIX_ARGS, ["backlog"], ["recover"], ["tidy"]].map((a) =>
        want(a),
      ),
      ...[["orchestrator", "T"], HOTFIX_ARGS].map((a) => want(a, noRolesEnv())),
    ]),
  );

  it.each([
    [["orchestrator", "T"], "orchestrator"],
    [PLAN_ARGS, "planner"],
    [HOTFIX_ARGS, "hotfix"],
    [["backlog"], "backlog"],
    [["recover"], "recovery"],
  ])("%j carries the bye block once, with its role's doc command", (args, role) => {
    const { out, sections } = rendered(args);
    expect(sections.filter((s) => s === "bye")).toHaveLength(1);
    expect(out).toContain(`\`pnpm prd doc ${role}\``);
  });

  it.each([
    // The two kinds that read the config's roles besides the doc command: the hotfix names its
    // role's file, the orchestrator the project's own fix topics.
    [["orchestrator", "T"], "orchestrator"],
    [HOTFIX_ARGS, "hotfix"],
  ])("%j: a role the config names no doc for still carries it, with the doc command", (args, role) => {
    const { out, sections } = rendered(args, noRolesEnv());
    expect(sections).toContain("bye");
    expect(out).toContain(`\`pnpm prd doc ${role}\``);
  });

  it("the briefs that aren't a role get none", () => {
    expect(rendered(["tidy"]).sections).not.toContain("bye");
  });
});

describe("the report rule (RISA-1289)", () => {
  // How often a prompt names the report command as a session runs it.
  const reports = (/** @type {string} */ out, /** @type {string} */ cmd) =>
    out.split(`\`${cmd} report "`).length - 1;

  /** @type {[string[], string | null][]} */
  const CASES = [
    [PLAN_ARGS, "pnpm prd"],
    [["orchestrator", "T"], "pnpm prd"],
    [["slice", "T", "1"], "pnpm prd"],
    [HOTFIX_ARGS, "pnpm prd"],
    [["inbox"], null],
    [["tender"], "pnpm prd"],
    [["recover"], "pnpm prd"],
    [["tidy"], "pnpm prd"],
  ];
  beforeAll(() => warm(CASES.map(([args]) => want(args))));

  it.each(CASES)("%j names the report command, the inbox's on the main checkout", (args, cmd) => {
    expect(reports(rendered(args).out, cmd ?? `pnpm -s -C ${main} prd`)).toBeGreaterThan(0);
  });
});

describe("recover and tidy", () => {
  beforeAll(() => warm([want(["recover"]), want(["recover", "ignored"]), want(["tidy"])]));

  it("the recovery agent runs in the main checkout, reads the inventory and ignores a topic", () => {
    for (const args of [["recover"], ["recover", "ignored"]]) {
      const { out, sections } = rendered(args);
      expect(sections).toEqual(["recover", "bye"]);
      expect(out).toContain(`(${main})`);
      expect(out).toContain("`pnpm prd recover --dry-run --json`");
    }
  });

  it("the cleanup agent runs tidy --yes in the main checkout", () => {
    const { out, sections } = rendered(["tidy"]);
    expect(sections).toEqual(["tidy"]);
    expect(out).toContain(`(${main})`);
    expect(out).toContain("`pnpm prd tidy --yes`");
  });
});

/** The environment of the hotfix a `by` started: its record (prd.sh hotfix --by, --item) in a records' folder of its own. */
const startedEnv = (/** @type {string} */ by, /** @type {Record<string, string>} */ extra = {}) => {
  const dir = join(root, ["sessions", by, ...Object.values(extra)].join("-"));
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "hotfix-trim.json"),
    JSON.stringify({ kind: "hotfix", topic: "trim", by, ...extra }),
  );
  return { RISA_SESSIONS_DIR: dir };
};
const started = (/** @type {string} */ by, /** @type {Record<string, string>} */ extra = {}) =>
  rendered(HOTFIX_ARGS, startedEnv(by, extra));

describe("hotfix", () => {
  const replacedEnv = () =>
    configEnv(
      "hotfix-replaced",
      (c) => (c.roles = { ...c.roles, hotfix: { replacement: "handbook/hotfix.md" } }),
    );
  beforeAll(() =>
    warm([
      ...["user", "coordinator", "orchestrator"].map((by) => want(HOTFIX_ARGS, startedEnv(by))),
      want(HOTFIX_ARGS, startedEnv("coordinator", { item: "RISA-77" })),
      want(HOTFIX_ARGS),
      want(["hotfix", "trim"]),
      want(["hotfix"]),
      want(["hotfix", "trim"], replacedEnv()),
    ]),
  );

  it("the user's, or one with no record, asks first, in its own worktree and branch, with the fix", () => {
    for (const { out, sections } of [started("user"), rendered(HOTFIX_ARGS)]) {
      expect(sections).toContain("ask-first");
      for (const s of ["run-through", "to-orchestrator", "close"]) expect(sections).not.toContain(s);
      expect(sections).toContain("fix");
      expect(out).toContain(`${loops}/hotfix-trim`);
      expect(out).toContain("hotfix/trim");
      expect(out).toContain("Trim the day summary");
    }
  });

  // RISA-1562, RISA-2167, RISA-2841: anyone else's runs through and ends itself; an
  // orchestrator's sends its questions to that orchestrator.
  for (const by of ["coordinator", "orchestrator"])
    it(`one the ${by} started runs through and ends itself`, () => {
      const { sections } = started(by);
      expect(sections).toContain("run-through");
      expect(sections).toContain("close");
      expect(sections).not.toContain("ask-first");
      expect(sections.includes("to-orchestrator")).toBe(by === "orchestrator");
    });

  it("one with an urgent item cites it (RISA-2156)", () => {
    const { out, sections } = started("coordinator", { item: "RISA-77" });
    expect(sections).toContain("item");
    expect(out).toContain("RISA-77");
    expect(started("coordinator").sections).not.toContain("item");
  });

  it("leaves the fix out when none is given, and needs a name", () => {
    expect(rendered(["hotfix", "trim"]).sections).not.toContain("fix");
    expect(sectioned(["hotfix"]).code).not.toBe(0);
  });

  it("with a replaced hotfix doc, the prompt carries the landing block itself (RISA-1728)", () => {
    const { out, sections } = rendered(["hotfix", "trim"], replacedEnv());
    expect(sections).toContain("replaced");
    expect(out).toContain("`pnpm prd land hotfix/trim --pr`");
    expect(out).toContain("`pnpm prd rm hotfix-trim`");
    expect(rendered(["hotfix", "trim"]).sections).not.toContain("replaced");
  });

  it("the doc's branch is the project's hotfix prefix (RISA-1727)", () => {
    const config = { tool: { prd: "pnpm prd" }, branches: { prefixes: { hotfix: "fix/" } } };
    const text = roleDoc("hotfix", { config, root });
    expect(text).toContain("`pnpm prd land fix/<name> --pr`");
    expect(text).not.toMatch(/hotfix\/<name>|\{\{hotfix\}\}/);
  });

  // RISA-2450, RISA-2570: --no-review with Codex out of credits takes the code skeptic,
  // in step 6 and the Run-through bullet alike, never a land skeptic alone.
  it("the doc puts --no-review on the code skeptic in step 6 and in run-through", () => {
    const text = roleDoc("hotfix", { config: { tool: { prd: "pnpm prd" } }, root });
    const runThrough = text.split("\n").find((l) => l.startsWith("- **Run-through**"));
    const step6 = text.split("\n").find((l) => l.startsWith("6. **Land:**"));
    const afterNoReview = runThrough.slice(runThrough.indexOf("`--no-review`"));
    expect(afterNoReview).toContain("skeptic record --kind code");
    expect(runThrough).not.toMatch(/--no-review`[^;]*needs a land skeptic's go \(`--skeptic <id>`\)/);
    expect(runThrough).toContain("code skeptic");
    expect(step6).toContain("code skeptic");
    expect(step6).toContain("skeptic record --kind code");
    expect(step6).toContain("a land skeptic's go does not stand in for it");
  });
});

describe("the preferences in the hotfix prompt (RISA-1679); the orchestrator's come from its start digest", () => {
  const ARGS = { "hotfix (user)": HOTFIX_ARGS };
  const PROMPTS = Object.fromEntries(
    Object.entries(ARGS).map(([kind, args]) => [
      kind,
      (/** @type {Record<string, string>} */ env) => rendered(args, env),
    ]),
  );
  const planningEnv = () =>
    configEnv("prefs-planning", (c) => (c.inbox = { repo: join(root, "store.git"), planning: true }));
  const noneEnv = () => configEnv("prefs-none", (c) => delete c.paths.preferences);
  beforeAll(() =>
    warm(
      Object.values(ARGS).flatMap((args) => [want(args), want(args, planningEnv()), want(args, noneEnv())]),
    ),
  );

  it("each names the preferences doc, or `prefs show` with inbox.planning on, and none with no doc configured", () => {
    const doc = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8")).paths.preferences;
    const planning = planningEnv();
    const none = noneEnv();
    for (const [kind, render] of Object.entries(PROMPTS)) {
      const named = render({});
      expect(named.sections, kind).toContain("prefs-doc");
      expect(named.out, kind).toContain(doc);
      const stored = render(planning);
      expect(stored.sections, kind).toContain("prefs-store");
      expect(stored.out, kind).toContain("`pnpm backlog prefs show`");
      expect(stored.out, kind).not.toContain(doc);
      for (const s of ["prefs-doc", "prefs-store"]) expect(render(none).sections, kind).not.toContain(s);
    }
  });
});
