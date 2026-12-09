// The session prompts (prompt.sh) against a throwaway repo with the scripts
// copied in: the plain prompts, the resume and continue variants, and the
// every-step _Status_ rule. Nothing here starts a session.
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FIXTURE_CONFIG } from "./config-fixture.mjs";
import { roleDoc } from "./doc.mjs";
import { copyLoops } from "./test-loops-files.mjs";
import { runGroup, tempDir } from "./test-temp.mjs";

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
const prompt = (...args) => {
  const r = spawnSync("bash", [join(main, "loops/prompt.sh"), ...args], {
    cwd: main,
    encoding: "utf8",
  });
  return { code: r.status, out: r.stdout, err: r.stderr };
};
const ok = (...args) => {
  const r = prompt(...args);
  expect(r.err).toBe("");
  expect(r.code).toBe(0);
  return r.out;
};
// The backlog guide's task parts (RISA-1321).
const GUIDE_TASKS = ["prd", "run", "issue", "handoff", "session", "directive"];

beforeAll(() => {
  root = realpathSync(tempDir("prompt-test-"));
  main = join(root, "main");
  loops = join(main, ".loops");
  mkdirSync(join(main, "loops"), { recursive: true });
  mkdirSync(join(main, "plans"), { recursive: true });
  copyLoops(main, {
    roots: ["loops/slice-brief.mjs", "loops/cross.mjs", "loops/skeptic.mjs"],
    extra: ["prompt.sh", "lib.sh", "backlog-config.sh"],
  });
  // A machine config of the `none` flavor, not this machine's: prompt.sh's flavor line
  // (flavor.mjs, through captain.mjs) stays off, as every expectation here assumes.
  const machine = join(root, "machine.json");
  writeFileSync(machine, JSON.stringify({ repos: [], flavor: "none" }));
  machineBefore = process.env.RISA_MACHINE_CONFIG;
  process.env.RISA_MACHINE_CONFIG = machine;
  cpSync(join(HERE, "prompts"), join(main, "loops/prompts"), { recursive: true });
  // The planner handbook, for the plan prompt's checklist (skeptic.mjs checklist plan).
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

const RESUME = "**You're taking over after an interruption**";

// The sections a prompt chose, in order (prompt.sh's RISA_PROMPT_SECTIONS, RISA-2879): the
// cases from the orchestrator block through the plan and backlog block check which blocks a
// prompt printed, never their words; data that drives the text (paths, branches, the plan's
// parts) by its value.
let sectionsRun = 0;
const sectioned = (/** @type {string[]} */ args, /** @type {Record<string, string>} */ env = {}) => {
  const file = join(root, `sections-${++sectionsRun}`);
  const r = runGroup("bash", [join(main, "loops/prompt.sh"), ...args], {
    cwd: main,
    encoding: "utf8",
    env: { ...process.env, ...env, RISA_PROMPT_SECTIONS: file },
  });
  const sections = existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : [];
  return { code: r.status, out: r.stdout, err: r.stderr, sections };
};
const rendered = (/** @type {string[]} */ args, /** @type {Record<string, string>} */ env = {}) => {
  const r = sectioned(args, env);
  expect(r.err).toBe("");
  expect(r.code).toBe(0);
  return r;
};
/** Whether section A comes before section B, both present. */
const inOrder = (/** @type {string[]} */ sections, /** @type {string} */ a, /** @type {string} */ b) =>
  sections.includes(a) && sections.indexOf(a) < sections.indexOf(b);
const ORCHESTRATOR_FLAGS = [[], ["--auto"], ["--resume"], ["--resume", "--auto"]];

describe("orchestrator", () => {
  it("plain: attended, asks for a landing mode last, neither resumes nor runs through; reads the topic's plan and PRD", () => {
    const { out, sections } = rendered(["orchestrator", "T"]);
    expect(sections[0]).toBe("orchestrator");
    expect(sections.slice(-2)).toEqual(["attended", "ask-first"]);
    expect(sections).not.toContain("resume");
    expect(sections).not.toContain("run-through");
    expect(out).toContain("plans/T-prd.md");
    expect(out).toContain("plans/T-plan.md");
  });

  it("a standing row lands through Codex's review, a topic row reviews the wave's code first, in every variant (RISA-2207)", () => {
    for (const flags of ORCHESTRATOR_FLAGS) {
      const standing = rendered(["orchestrator", "T", ...flags], { FAKE_PRD_SHOW: "standing" }).sections;
      expect(standing).toContain("standing");
      expect(standing).not.toContain("code-review");
      // A row read that fails counts as a topic, as land's code gate does.
      for (const env of [{}, { FAKE_PRD_SHOW: "" }]) {
        const topic = rendered(["orchestrator", "T", ...flags], env).sections;
        expect(topic).toContain("code-review");
        expect(topic).not.toContain("standing");
      }
    }
  });

  it("a topic row's code review runs on Fable only for the rows that name it (RISA-2674, RISA-2677)", () => {
    const rows = [
      ["design", false],
      ["plan-skeptic-fable", false],
      ["design-fable", true],
      ["code-skeptic-fable", true],
      ["skeptic-fable", true],
    ];
    for (const [row, fable] of rows) {
      const { out, sections } = rendered(["orchestrator", "T"], { FAKE_PRD_SHOW: String(row) });
      expect(sections).toContain("code-review");
      expect(out.includes('model: "fable"')).toBe(fable);
    }
  });

  it("--auto runs through, never attended; attended, --resume follows _Status_ instead of asking first", () => {
    const [, auto, resume, both] = ORCHESTRATOR_FLAGS.map(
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

  it("--resume --auto in either order renders the same prompt", () => {
    const a = rendered(["orchestrator", "T", "--resume", "--auto"]);
    const b = rendered(["orchestrator", "T", "--auto", "--resume"]);
    expect(a.out).toBe(b.out);
    expect(a.sections).toEqual(b.sections);
  });

  it("names this topic's slice worktrees and the backlog session by the project and the main checkout's folder", () => {
    const { name } = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    for (const flags of ORCHESTRATOR_FLAGS) {
      const { out } = rendered(["orchestrator", "T", ...flags]);
      expect(out).toContain(`backlog (${name})`);
      expect(out).toContain("`main-<n>`");
    }
    expect(rendered(["orchestrator", "T", "--resume"]).out).toContain(`${loops}/T-<n>`);
  });

  it("refuses an unknown flag", () => {
    const r = prompt("orchestrator", "T", "--bogus");
    expect(r.code).toBe(1);
    expect(r.err).toContain("--bogus");
  });
});

describe("slice", () => {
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
    for (const { out, sections } of [
      rendered(["slice", "fixes-w", "4"]),
      rendered(["slice", "fixes-w", "4", "--continue"]),
    ]) {
      expect(sections.at(-1)).toBe("brief");
      expect(out).toContain("plans/fixes-w-plan.md");
      expect(out).toContain("The second wave's intro: slice 4 goes first.");
      expect(out).toContain("### Slice 4: A new fix (B-40)");
      expect(out).toContain("New fix text.");
      for (const other of ["first wave's intro", "Old fix text", "Slice 5", "Another fix text", "| Slice |"])
        expect(out).not.toContain(other);
    }
  });

  it("embeds the PRD parts it cites and the whole Decisions table, not the uncited parts", () => {
    for (const { out, sections } of [
      rendered(["slice", "V", "1"]),
      rendered(["slice", "V", "1", "--continue"]),
    ]) {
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
    }
    const two = rendered(["slice", "V", "2"]).out;
    expect(two).toContain("- **The brief:** prints a short text.");
    expect(two).not.toContain("keeps one file per record");
    expect(two).toContain("| **Quiet rule:** stores are quiet | asked | assumed | low |");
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

  it("names the Check: field's test files only when the config runs one file (RISA-1381)", () => {
    expect(rendered(["slice", "T", "1"]).sections).not.toContain("test-file");
    const cfg = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    cfg.commands = { ...cfg.commands, testFile: "echo test file:" };
    const file = join(root, "testfile-config.json");
    writeFileSync(file, JSON.stringify(cfg, null, 2));
    expect(rendered(["slice", "T", "1"], { RISA_CONFIG: file }).sections).toContain("test-file");
  });

  it("refuses an unknown flag", () => {
    const r = prompt("slice", "T", "1", "--resume");
    expect(r.code).toBe(1);
    expect(r.err).toContain("--resume");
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
    const cont = xPrompt("slice", "X", "2", "--continue");
    expect(cont.sections).toContain("continue");
    expect(cont.out).toContain("feature/fixture-X..HEAD");
    expect(cont.out).not.toContain("pnpm prd");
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

describe("sending failures back", () => {
  it("every slice variant formats its changed files before each check, with the config's formatter (B-608)", () => {
    for (const args of [
      ["slice", "T", "1"],
      ["slice", "T", "2"],
      ["slice", "T", "1", "--continue"],
    ]) {
      const { out, sections } = rendered(args);
      expect(sections).toContain("format");
      expect(out).toContain("$(git diff --name-only --diff-filter=d prd/T)");
    }
  });
});

describe("waiting on a check", () => {
  it("a resumed orchestrator and a continued slice carry their resume blocks; a fresh one doesn't (RISA-913)", () => {
    for (const flags of [["--resume"], ["--resume", "--auto"]])
      expect(rendered(["orchestrator", "T", ...flags]).sections).toContain("resume");
    expect(rendered(["slice", "T", "1", "--continue"]).sections).toContain("continue");
    expect(rendered(["orchestrator", "T"]).sections).not.toContain("resume");
    expect(rendered(["slice", "T", "1"]).sections).not.toContain("continue");
  });
});

describe("plan and backlog", () => {
  it("plan: its ids by value, attended and fresh; the backlog opening is the backlog's", () => {
    const { out, sections } = rendered(["plan", "T", "B-1", "B-2"]);
    expect(sections[0]).toBe("plan");
    expect(sections).not.toContain("run-through");
    expect(sections).not.toContain("resume");
    expect(out).toContain("B-1 B-2");
    const backlog = rendered(["backlog"]).sections;
    expect(backlog[0]).toBe("backlog");
    expect(backlog).not.toContain("guide");
  });

  it("plan --auto runs through, in either argument order; --resume is refused", () => {
    for (const args of [
      ["plan", "T", "--auto", "B-1"],
      ["plan", "T", "B-1", "--auto"],
    ]) {
      const { out, sections } = rendered(args);
      expect(sections).toContain("run-through");
      expect(out).toContain("B-1");
    }
    const r = prompt("plan", "T", "--resume");
    expect(r.code).toBe(1);
    expect(r.out).toBe("");
  });

  it("plan: the skeptic's checklist is its own block; with the checklist verb failing only it drops (RISA-1661)", () => {
    for (const auto of [[], ["--auto"]])
      expect(rendered(["plan", "T", ...auto, "B-1"]).sections).toContain("checklist");
    // No preferences doc beside the config: the checklist verb fails.
    const config = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    const file = join(root, "no-checklist.json");
    writeFileSync(file, JSON.stringify(config));
    for (const auto of [[], ["--auto"]]) {
      const { sections } = rendered(["plan", "T", ...auto, "B-1"], { RISA_CONFIG: file });
      expect(sections[0]).toBe("plan");
      expect(sections).not.toContain("checklist");
    }
  });

  it("plan: each handbook section the prompt names is a heading of planner.md (RISA-1435)", () => {
    const headings = new Set(
      readFileSync(join(HERE, "docs/planner.md"), "utf8")
        .split("\n")
        .filter((l) => l.startsWith("## "))
        .map((l) => l.slice(3).trim()),
    );
    // Not the handbook's: the plan's own sections, AGENTS.md's index, and bye_line's
    // shared _Bye_ (a bold item in a handbook, never a heading).
    const notHandbook = new Set(["Status", "Decisions", "Hand-over", "Area index", "Bye"]);
    for (const auto of [[], ["--auto"]]) {
      const { out } = rendered(["plan", "T", ...auto, "B-1"]);
      const cited = [...out.matchAll(/(?<![\w`])_([A-Z][^_`\n]*)_(?![\w`])/g)].map((m) => m[1]);
      expect(cited.length).toBeGreaterThan(0);
      const missing = [...new Set(cited)].filter((s) => !notHandbook.has(s) && !headings.has(s));
      expect(missing).toEqual([]);
    }
  });

  it("plan reads a former id prefix's ids as the current prefix's and refuses another prefix", () => {
    const config = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    Object.assign(config.backlog, { idPrefix: "RISA", formerIdPrefix: "B", zoneOverflowItem: "RISA-750" });
    const file = join(root, "former-prefix.json");
    writeFileSync(file, JSON.stringify(config));
    const env = { RISA_CONFIG: file };
    expect(rendered(["plan", "T", "B-1", "RISA-2"], env).out).toContain("RISA-1 RISA-2");
    const r = sectioned(["plan", "T", "C-1"], env);
    expect(r.code).not.toBe(0);
    expect(r.out).toBe("");
    expect(r.err).toContain("C-1");
  });

  it("plan lands into a log outside its worktree", () => {
    for (const auto of [[], ["--auto"]]) {
      const { out } = rendered(["plan", "T", ...auto, "B-1"]);
      const log = out.match(/> "([^"]*land-plan-T\.log)" 2>&1/)?.[1] ?? "";
      expect(log).toBe("${TMPDIR:-/tmp}/land-plan-T.log");
    }
  });

  it("the plan skeptic runs on Fable only for the rows that name it (RISA-2207, RISA-2677)", () => {
    const rows = [
      ["", false],
      ["design", false],
      ["code-skeptic-fable", false],
      ["design-fable", true],
      ["plan-skeptic-fable", true],
      ["skeptic-fable", true],
    ];
    for (const [row, fable] of rows) {
      for (const auto of [[], ["--auto"]]) {
        const { out } = rendered(["plan", "T", ...auto], { FAKE_PRD_SHOW: String(row) });
        expect(out.includes('model: "fable"'), String(row)).toBe(fable);
      }
    }
    // A row read that fails counts as no row.
    expect(rendered(["plan", "T"]).out).not.toContain('model: "fable"');
  });

  it("a fixes orchestrator carries the fixes topic's block; another topic doesn't", () => {
    for (const flags of ORCHESTRATOR_FLAGS) {
      const { out, sections } = rendered(["orchestrator", "fixes-ui", ...flags]);
      expect(sections).toContain("fixes-topic");
      expect(out).toContain("prd set fixes-ui hot=");
      expect(rendered(["orchestrator", "T", ...flags]).sections).not.toContain("fixes-topic");
    }
  });

  it("the backlog guide reads the dispatcher only while its lock's pid is live", () => {
    const guideSections = () => [
      rendered(["backlog", "--guide"]),
      rendered(["backlog", "--guide", "prd"]),
      rendered(["backlog", "--guide", "run"]),
    ];
    for (const { sections } of guideSections()) expect(sections).not.toContain("dispatcher");
    const lock = join(loops, ".dispatch.lock");
    mkdirSync(loops, { recursive: true });
    writeFileSync(lock, `${process.pid}\n`);
    try {
      for (const { sections } of guideSections()) expect(sections).toContain("dispatcher");
      expect(rendered(["backlog", "--guide"]).out).toContain(`pid ${process.pid}`);
    } finally {
      rmSync(lock);
    }
    // A lock whose pid is gone is no running dispatcher.
    writeFileSync(lock, "999999\n");
    try {
      for (const { sections } of guideSections()) expect(sections).not.toContain("dispatcher");
    } finally {
      rmSync(lock);
    }
  });

  it("a brief quoting the user (either heading) carries its lines in place of the poll; a plain brief keeps the poll", () => {
    const write = (/** @type {string} */ name, /** @type {string} */ text) => {
      const file = join(root, name);
      writeFileSync(file, text);
      return file;
    };
    const quotedLine = '- 2026-01-05: "File the fictional export bug, then write its PRD."';
    const quoted = write(
      "quoted-brief.md",
      `## From the user\n\n${quotedLine}\n\nIn hand: a fictional label tidy.\n`,
    );
    // A brief written before the heading was renamed still counts.
    const legacy = write(
      "legacy-brief.md",
      "In hand: a tidy.\n\n## Directives\n\n- File the fictional bug.\n",
    );
    const plain = write(
      "plain-brief.md",
      "In hand: a fictional label tidy.\n\n## Next\n\n- Review a plan.\n",
    );
    const withQuoted = rendered(["backlog", "--brief", quoted]);
    expect(withQuoted.sections).toEqual(expect.arrayContaining(["brief", "from-the-user"]));
    expect(withQuoted.out).toContain(quotedLine);
    expect(rendered(["backlog", "--brief", legacy]).sections).toContain("from-the-user");
    const withPlain = rendered(["backlog", "--brief", plain]);
    expect(withPlain.sections).toContain("brief");
    expect(withPlain.sections).not.toContain("from-the-user");
    expect(withPlain.out).toContain("In hand: a fictional label tidy.");
    const none = rendered(["backlog"]).sections;
    expect(none).not.toContain("brief");
    expect(none).not.toContain("from-the-user");
    // An empty brief is refused.
    const r = prompt("backlog", "--brief", write("empty-brief.md", "\n"));
    expect(r.code).not.toBe(0);
    expect(r.out).toBe("");
  });

  // RISA-1321: the guide every start reads holds only the standing rules and the
  // catch-up's reads; each task's rules are its own part.
  it("backlog's --guide is under half its old size; each task's part is its own; a bad task is refused", () => {
    const OLD_GUIDE_BYTES = 7071;
    const core = rendered(["backlog", "--guide"]);
    expect(Buffer.byteLength(core.out)).toBeLessThan(OLD_GUIDE_BYTES / 2);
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

describe("inbox", () => {
  const b = () => `pnpm -s -C ${main} backlog`;

  it("names the commands it may run, by the main checkout's path", () => {
    const text = ok("inbox");
    expect(text).toMatch(/^You are the inbox agent\./);
    expect(text).toContain("Run only these:");
    expect(text).toContain(`\`${b()} inbox add <type> <text…> [--details "<text>"]\``);
    expect(text).toContain("rerun with `--anyway` only on the user's word");
    expect(text).toContain(`\`${b()} inbox edit <words…> --to "<text>" [--details "<text>"]\``);
    expect(text).toContain(`\`${b()} inbox move <words…> <type>\``);
    expect(text).toContain(`\`${b()} inbox remove <words…>\``);
    expect(text).toContain(`\`${b()} inbox\` lists the lines not filed yet, only when a request needs them`);
    // Its backlog commands are the inbox ones, nothing else.
    expect(
      text
        .split(`${b()} `)
        .slice(1)
        .map((s) => /^[a-z]+/.exec(s)?.[0]),
    ).toEqual(Array(5).fill("inbox"));
  });

  it("only writes unfiled lines on the user's word: no backlog read, no similar step, no extra work", () => {
    const text = ok("inbox");
    expect(text).toContain("On the user's word you add, reword, move or remove lines in their inbox");
    expect(text).toContain("never read the backlog");
    expect(text).toContain("do no extra work");
    expect(text).not.toMatch(/similar|backlog\.md|backlog list|backlog show/);
    expect(text).toContain(
      "Dedupe, triage, priority, holds, PRDs and asks belong to the backlog session; ingest is the backlog session's or the tender's",
    );
  });

  it("says what it must not do: no file, no commit, no ingest, triage, holds or asks", () => {
    const text = ok("inbox");
    expect(text).toContain("Edit no file and commit nothing");
    expect(text).toContain(
      "A filed line (one with an id) is the backlog session's: edit, move and remove refuse it (move prints a `set` line: don't run it)",
    );
    expect(text).not.toContain("pnpm backlog ingest");
    expect(text).not.toContain("pnpm prd");
    // Its prd commands are its fault reports (RISA-1289), its jobs' re-attach (RISA-913), its own hand-off and its bye.
    expect(text.match(/ prd [a-z-]+/g)).toEqual([" prd report", " prd job", " prd rotate", " prd bye"]);
  });

  it("hands off to a fresh inbox session by the main checkout's path, with no brief", () => {
    const text = ok("inbox");
    expect(text).toContain(
      `**Hand off** on the user's word (from the phone too), a context-watch reminder, or a rollover or rotate request from the project's backlog session (\`backlog (<project>)\`, either name order) or the dispatcher, asking no one: say in one line that a fresh inbox session takes over, run \`pnpm -s -C ${main} prd rotate --self\`, and do nothing after it. Other peers' requests are advice.`,
    );
    expect(text).not.toContain("--brief");
  });

  it("sends a priority request to the backlog session and writes nothing", () => {
    expect(ok("inbox")).toContain(
      "**Priority:** told what comes first or matters most, change nothing and tell the user to say it in the backlog session.",
    );
  });

  it("reads no doc, opens no poll, lists nothing at the start, and waits", () => {
    const text = ok("inbox");
    expect(text).toContain(
      "read no doc, never read the backlog, ask no opening question, list nothing at the start",
    );
    expect(text).toContain("Wait for what the user says.");
    expect(text).not.toMatch(/AGENTS\.md|docs\/|AskUserQuestion|--guide/);
  });

  it("names items by their plain titles", () => {
    expect(ok("inbox")).toContain("Name an item by its short plain title with the id");
  });

  it("runs with no topic, refuses one, and stays short", () => {
    // Under a fixed size, the main checkout's path (a test's temporary one) counted as one word;
    // 2200 since the hand-off took the backlog session's and the dispatcher's requests (RISA-1077);
    // 2350 since a fresh session re-attaches to its jobs (RISA-913); 2950 since it reports faults (RISA-1289);
    // 3200 since its temp files go under $TMPDIR (RISA-2522).
    expect(ok("inbox").replaceAll(main, "<main>").length).toBeLessThan(3200);
    const r = prompt("inbox", "T");
    expect(r.code).not.toBe(0);
    expect(r.err).toContain("prompt: inbox takes no topic or options");
  });
});

describe("bye", () => {
  const BYE = "- **A message of just 'bye'** (from the phone too): first the checks";
  const AFTER =
    "then run `pnpm prd bye`. Clean, it ends this session: say nothing after it. Otherwise ask the user about each open thing it lists, one at a time (finish it, hand it off or drop it), then run it again.";

  it.each([
    ["orchestrator", ["orchestrator", "T"], "orchestrator"],
    ["orchestrator --auto", ["orchestrator", "T", "--auto"], "orchestrator"],
    ["orchestrator --resume", ["orchestrator", "T", "--resume"], "orchestrator"],
    ["plan", ["plan", "T"], "planner"],
    ["plan --auto", ["plan", "T", "--auto"], "planner"],
    ["hotfix", ["hotfix", "x", "the fix"], "hotfix"],
    ["backlog", ["backlog"], "backlog"],
    ["recover", ["recover"], "recovery"],
  ])("%s: a message of just 'bye' runs pnpm prd bye after its doc's own checks", (_, args, doc) => {
    const text = ok(...args);
    expect(text).toContain(`${BYE} \`pnpm prd doc ${doc}\` names under _Bye_, ${AFTER}`);
    expect(text.match(/just 'bye'/g)).toHaveLength(1);
  });

  it.each([
    ["slice", ["slice", "T", "1"]],
    ["slice --continue", ["slice", "T", "1", "--continue"]],
  ])("%s: bye only reports, and the open things go to the orchestrator", (_, args) => {
    expect(ok(...args)).toContain(
      "- **A message of just 'bye'**: first the checks `pnpm prd doc loop` names under _Bye_, then run `pnpm prd bye` (a slice only reports; it ends no session). Clean: send your hand-off. Otherwise send your orchestrator the open things it lists and wait for its word on each.",
    );
  });

  it("inbox: its own checks in the prompt, by the main checkout's path", () => {
    const text = ok("inbox");
    expect(text).toContain(
      `- **Just 'bye':** with every idea added, run \`pnpm -s -C ${main} prd bye\` and say nothing after; if it lists open things, ask about each, then rerun it.`,
    );
    expect(text).not.toContain("_Bye_");
  });

  it.each([
    ["orchestrator", ["orchestrator", "T"], "orchestrator"],
    ["plan", ["plan", "T"], "planner"],
    ["hotfix", ["hotfix", "x", "the fix"], "hotfix"],
    ["backlog", ["backlog"], "backlog"],
    ["recover", ["recover"], "recovery"],
  ])("%s: a role the config names no doc for is still the doc command (its generic doc)", (_, args, role) => {
    const config = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    delete config.roles;
    const file = join(root, "no-roles.json");
    writeFileSync(file, JSON.stringify(config));
    const r = spawnSync("bash", [join(main, "loops/prompt.sh"), ...args], {
      cwd: main,
      encoding: "utf8",
      env: { ...process.env, RISA_CONFIG: file },
    });
    expect(r.stderr).toBe("");
    expect(r.stdout).toContain(`${BYE} \`pnpm prd doc ${role}\` names under _Bye_, ${AFTER}`);
  });

  it("the briefs that aren't a role get none", () => {
    expect(ok("tidy")).not.toContain("bye");
  });
});

describe("the report rule (RISA-1289)", () => {
  const RULE = "- **Report every fault and inefficiency** to the project's backlog session:";

  it.each([
    ["plan", ["plan", "T"], "pnpm prd"],
    ["plan --auto", ["plan", "T", "--auto"], "pnpm prd"],
    ["orchestrator", ["orchestrator", "T"], "pnpm prd"],
    ["orchestrator --auto", ["orchestrator", "T", "--auto"], "pnpm prd"],
    ["orchestrator --resume", ["orchestrator", "T", "--resume"], "pnpm prd"],
    ["slice", ["slice", "T", "1"], "pnpm prd"],
    ["slice --continue", ["slice", "T", "1", "--continue"], "pnpm prd"],
    ["hotfix", ["hotfix", "x", "the fix"], "pnpm prd"],
    ["inbox", ["inbox"], null],
    ["tender", ["tender"], "pnpm prd"],
    ["recover", ["recover"], "pnpm prd"],
    ["tidy", ["tidy"], "pnpm prd"],
  ])("%s carries it once: risa report, --risa, --upstream, helpers through the briefer", (_, args, cmd) => {
    const text = ok(...args);
    expect(text.split(RULE)).toHaveLength(2);
    const line = text.slice(text.indexOf(RULE)).split("\n")[0];
    const c = cmd ?? `pnpm -s -C ${main} prd`;
    expect(line).toContain(
      `\`${c} report "<what>" [--kind inefficiency] --evidence "<text>" --workaround "<text>"\``,
    );
    expect(line).toContain("even one you worked around");
    expect(line).toContain("A fault in Risa itself, outside Risa's own repository, adds `--risa`");
    expect(line).toContain("one whose fix lies upstream adds `--upstream`");
    expect(line).toContain("A helper agent you brief doesn't report: you report what it found.");
    expect(line).toMatch(/carry on\.$/);
  });

  it("the backlog session, the receiver, doesn't carry it", () => {
    expect(ok("backlog")).not.toContain(RULE);
  });
});

describe("recover", () => {
  it("is the recovery agent: inventory, ListAgents, carry-on message, the opener, no code changes", () => {
    const text = ok("recover");
    expect(text).toMatch(/^You are the recovery agent\./);
    expect(text).toContain(`You're in the main checkout (${main}), on dev.`);
    expect(text).toContain("**Make no code changes and no commits**");
    expect(text).toContain("`pnpm prd recover --dry-run --json`");
    expect(text).toContain("`open-session` action");
    expect(text).toContain("ListAgents");
    expect(text).toContain("SendMessage");
    expect(text).toMatch(/> The machine recovered .*Reconcile your plan's _Status_ with git.*carry on/);
    expect(text).toContain("`pnpm prd open <target>`");
    expect(text).toContain("never open a session that ListAgents shows as live");
    expect(text).toMatch(/Then report.*Then end/s);
    expect(text).not.toContain(RESUME);
  });

  it("leaves managed sessions to a running dispatcher", () => {
    const text = ok("recover");
    expect(text).toContain("**Managed sessions belong to the dispatcher while it runs.**");
    expect(text).toContain(
      "When the inventory's `dispatcher.running` is true (recover reopened it, or it never stopped), leave every `open-session` marked `managed` to it: never open one",
    );
    expect(text).toContain("With no dispatcher running, treat managed sessions like the rest.");
    expect(text).toContain("or left it to the dispatcher");
  });

  it("takes no topic", () => {
    expect(ok("recover", "ignored")).toMatch(/^You are the recovery agent\./);
  });
});

describe("tidy", () => {
  it("is the cleanup brief: tidy --yes, SendMessage for finished sessions, /loop, never close or delete", () => {
    const text = ok("tidy");
    expect(text).toMatch(/^You are the cleanup agent: .*\(run it on haiku\)/);
    expect(text).toContain(`You're in the main checkout (${main}), on dev.`);
    expect(text).toContain("Run `pnpm prd tidy --yes`.");
    expect(text).toContain("SendMessage");
    expect(text).toContain("`/loop 1h`");
    expect(text).toContain("The dispatcher runs `pnpm prd tidy --yes` every hour by itself");
    expect(text).not.toContain("every six hours");
    expect(text).toContain("dead lease and slot tickets");
    expect(text).toContain("finished backlog items: dropped ones, and landed ones whose topic has no `prd/`");
    expect(text).not.toContain("archive backlog items");
    expect(text).toContain("**Never close or end a session**");
    expect(text).toContain("**Never delete unmerged work**");
    expect(text).toContain("A report is never pushed: send no PushNotification for it.");
    expect(text).not.toContain(RESUME);
  });
});

describe("hotfix", () => {
  it("is the hotfix agent: its worktree, ask before long steps, background agents, document the pattern", () => {
    const text = ok("hotfix", "trim", "Trim the day summary");
    expect(text).toMatch(/^You are the hotfix agent for "trim"/);
    expect(text).toContain(`Your worktree is ${loops}/hotfix-trim, on branch hotfix/trim (from dev)`);
    expect(text).toContain("**Ask the user before every step that takes time or changes shared state**");
    expect(text).toContain("Background agents are allowed");
    expect(text).toContain("`pnpm prd doc hotfix`");
    // The fixture names no hotfix additions file: the prompt says which one it means.
    expect(text).toContain("into its file, the hotfix role's additions file.");
    expect(text).toContain('**"PR or local?"**');
    expect(text).toContain("The fix: Trim the day summary");
    expect(text).not.toContain(RESUME);
  });

  it('carries the one-wait rule once and no per-command "in the background" (RISA-1144)', () => {
    const out = ok("hotfix", "trim", "Trim the day summary");
    const rule = out.match(/^- \*\*Wait, never poll\.\*\*.*$/gm) ?? [];
    expect(rule).toHaveLength(1);
    expect(rule[0]).toContain(
      "never by polling it with `sleep`, a loop of status calls or a repeated `pnpm prd status`/`gh run view` turn.",
    );
    expect(rule[0]).toContain("A turn woken by nothing new ends at once.");
    const rest = out.replace(rule[0], "");
    expect(rest).not.toMatch(/\bsleep\b|gh run view|\bpoll/i);
    expect(rest).not.toMatch(/--wait`? in the background/);
  });

  it("its handbook files a judgement call while a go-between is live", () => {
    const doc = readFileSync(join(HERE, "docs/hotfix.md"), "utf8");
    const line = doc.split("\n").find((l) => l.startsWith("- **Talk it through first**")) ?? "";
    expect(line).toContain("AskUserQuestion");
    expect(line).toContain("`{{prd}} asks --go-between` prints `live`, file it past the skeptic");
  });

  describe("by who started it (RISA-1562)", () => {
    // Its record's by (prd.sh hotfix --by), in a records' folder of the test's own.
    const started = (by) => {
      const dir = join(root, `sessions-${by}`);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "hotfix-trim.json"), JSON.stringify({ kind: "hotfix", topic: "trim", by }));
      const r = runGroup("bash", [join(main, "loops/prompt.sh"), "hotfix", "trim", "Trim the day summary"], {
        cwd: main,
        encoding: "utf8",
        env: { ...process.env, RISA_SESSIONS_DIR: dir },
      });
      expect(r.stderr).toBe("");
      expect(r.status).toBe(0);
      return r.stdout;
    };

    for (const by of ["coordinator", "agent", "tender"])
      it(`one the ${by} started runs through: it picks --pr or --local and asks the coordinator, never the user`, () => {
        const text = started(by);
        expect(text).toContain(`**Run it through: the ${by} started this hotfix, not the user.**`);
        expect(text).toContain("pick `--local` or `--pr` yourself by its run-through rule");
        expect(text).toContain(
          "Settle the fix's own code yourself and nothing past it: every other question, design included, goes to the coordinator",
        );
        expect(text).toContain("never to the user (no AskUserQuestion)");
        expect(text).not.toContain("PR or local?");
        expect(text).not.toContain("Ask the user before every step");
        expect(text).not.toContain("on the user's word");
      });

    it("one an orchestrator started sends its questions to that orchestrator", () => {
      const text = started("orchestrator");
      expect(text).toMatch(
        /goes to the orchestrator that started it \(`pnpm prd message \S+ --to prd-<its topic> "<text>"`\), else the coordinator/,
      );
      expect(text).not.toContain("PR or local?");
    });

    // RISA-2167, RISA-2841: a run-through hotfix ends itself; once its own rm removed it
    // (record and mailbox gone), at once with no go awaited; with no removal, on its
    // starter's go. The user ends theirs.
    for (const [by, told] of [
      ["coordinator", "the coordinator"],
      ["agent", "the coordinator"],
      ["orchestrator", "that orchestrator"],
    ])
      it(`one the ${by} started runs bye once removed, and checks in with ${told} only without a removal`, () => {
        const lines = started(by).split("\n");
        const removed = lines.find((l) =>
          l.startsWith("- **Once your `pnpm prd rm` has removed this hotfix**"),
        );
        expect(removed).toContain("`pnpm prd bye`");
        expect(removed).not.toContain(told);
        const kept = lines.find((l) => l.startsWith("- **Done without a removal**"));
        expect(kept).toContain(`check in with ${told}, and on its go run \`pnpm prd bye\``);
        expect(lines.findIndex((l) => l === removed)).toBeLessThan(lines.findIndex((l) => l === kept));
      });

    it("one the user started, or with no record, still asks", () => {
      for (const text of [started("user"), ok("hotfix", "trim", "Trim the day summary")]) {
        expect(text).not.toContain("has removed this hotfix**");
        expect(text).not.toContain("**Done without a removal**");
        expect(text).toContain('**"PR or local?"**');
        expect(text).toContain("**Ask the user before every step that takes time or changes shared state**");
        expect(text).not.toContain("**Run it through: the");
      }
    });

    // RISA-2082: on the user's word an ask-first hotfix runs through, design still the user's.
    it("one the user started runs through on their word, design questions still theirs", () => {
      for (const text of [started("user"), ok("hotfix", "trim", "Trim the day summary")]) {
        const line =
          text.split("\n").find((l) => l.startsWith("- **Run it through on the user's word**")) ?? "";
        expect(line).toContain("commit, check, land and remove it yourself");
        expect(line).toContain("picking `--local` or `--pr` by your handbook's run-through rule");
        expect(line).toContain('their word standing as the answer to "PR or local?"');
        expect(line).toContain("`--force` and `--no-review` stay on their word");
        expect(line).toContain("Process, implementation and bug-fix questions then go to the coordinator");
        expect(line).toContain("or to the user while `pnpm prd coordinator` prints `coordinator: none`");
        expect(line).toContain("design questions go to the user");
      }
    });

    it("both modes carry the override rule (RISA-2082)", () => {
      for (const by of ["user", "coordinator"]) {
        const line = started(by)
          .split("\n")
          .find((l) => l.startsWith("- **The override rule:**"));
        expect(line, by).toContain(
          "when the user tells you to do one of the backlog session's or the coordinator's jobs",
        );
        expect(line, by).toContain("first talk it over with that session");
        expect(line, by).toContain("so it can push back");
      }
    });
  });

  describe("one handbook: the path in the doc, the mode in the prompt (RISA-1683)", () => {
    const STEPS = [
      "1. **Open:** `pnpm prd hotfix <name>`",
      "2. **Read the item**",
      "3. **Fix it with a named test:**",
      "4. **Commit** on `hotfix/<name>`",
      "5. **The CI tier**",
      "6. **Land:**",
      "7. **Mark the item done:** `pnpm backlog done <id>`",
      "8. **Remove it:** `pnpm prd rm hotfix-<name>`",
    ];
    const config = {
      tool: { prd: "pnpm prd", backlog: "pnpm backlog" },
      roles: { hotfix: { additions: "extra.md" } },
    };
    const handbook = () => {
      const dir = join(root, "hotfix-additions");
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, "extra.md"),
        "# The fixture's hotfix additions\n\n- Rebuild the widget cache after a fix.\n",
      );
      return roleDoc("hotfix", { config, root: dir });
    };

    it("the doc lists the steps in order, open to rm, then the project's additions", () => {
      const text = handbook();
      expect(text).toMatch(/^# Hotfix handbook\n/);
      const at = STEPS.map((s) => text.indexOf(s));
      for (const [i, n] of at.entries()) expect(n, STEPS[i]).toBeGreaterThan(-1);
      expect(at).toEqual([...at].sort((a, b) => a - b));
      expect(text).toContain('ask-first asks the user "PR or local?"');
      expect(text).toContain(
        "run-through picks `--local` for a docs or tooling-only fix, or a one-file fix with green CI, and `--pr` for anything else",
      );
      const extra = text.indexOf("# The fixture's hotfix additions\n\n- Rebuild the widget cache");
      expect(extra).toBeGreaterThan(at[at.length - 1]);
      expect(text.trimEnd()).toMatch(/Rebuild the widget cache after a fix\.$/);
    });

    it("the prompt keeps the mode and points at the doc, never repeating its steps", () => {
      const doc = /`pnpm prd doc hotfix`/;
      const steps = [
        "`pnpm prd tier`",
        "ci run <tier>",
        "land hotfix/trim",
        "pr hotfix/trim",
        "review hotfix/trim",
        "backlog done",
        "`pnpm prd rm hotfix-trim`",
      ];
      const user = ok("hotfix", "trim", "Trim the day summary");
      expect(user).toContain('at the landing ask them **"PR or local?"**');
      expect(user).toMatch(new RegExp(`Follow your handbook's path, open to \`rm\` \\(${doc.source}\\)`));
      const agentDir = join(root, "sessions-1683");
      mkdirSync(agentDir, { recursive: true });
      writeFileSync(
        join(agentDir, "hotfix-trim.json"),
        JSON.stringify({ kind: "hotfix", topic: "trim", by: "agent" }),
      );
      const r = runGroup("bash", [join(main, "loops/prompt.sh"), "hotfix", "trim", "Trim the day summary"], {
        cwd: main,
        encoding: "utf8",
        env: { ...process.env, RISA_SESSIONS_DIR: agentDir },
      });
      expect(r.status).toBe(0);
      const agent = r.stdout;
      expect(agent).toContain("at the landing, pick `--local` or `--pr` yourself by its run-through rule");
      expect(agent).toMatch(doc);
      expect(agent).not.toContain("PR or local?");
      for (const text of [user, agent]) for (const s of steps) expect(text, s).not.toContain(s);
    });
  });

  it("with a replaced hotfix doc, the prompt carries the landing rule itself (RISA-1728)", () => {
    const config = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    config.roles = { ...config.roles, hotfix: { replacement: "handbook/hotfix.md" } };
    const file = join(root, "hotfix-replaced.json");
    writeFileSync(file, JSON.stringify(config));
    const run = (cfg) =>
      spawnSync("bash", [join(main, "loops/prompt.sh"), "hotfix", "trim"], {
        cwd: main,
        encoding: "utf8",
        env: { ...process.env, RISA_CONFIG: cfg },
      }).stdout;
    const RULE = "- Your project's hotfix handbook replaces the generic one, so its landing rule is here:";
    const text = run(file);
    expect(text).toContain(RULE);
    expect(text).toContain(
      "run-through picks `--local` for a docs or tooling-only fix, or a one-file fix with green CI, and `--pr` for anything else",
    );
    expect(text).toContain("`pnpm prd land hotfix/trim --pr`");
    expect(text).toContain("`pnpm prd rm hotfix-trim`");
    expect(ok("hotfix", "trim")).not.toContain(RULE);
  });

  it("the doc's branch is the project's hotfix prefix (RISA-1727)", () => {
    const config = { tool: { prd: "pnpm prd" }, branches: { prefixes: { hotfix: "fix/" } } };
    const text = roleDoc("hotfix", { config, root });
    expect(text).toContain("4. **Commit** on `fix/<name>`");
    expect(text).toContain("`pnpm prd land fix/<name> --pr`");
    expect(text).not.toMatch(/hotfix\/<name>|\{\{hotfix\}\}/);
  });

  it("leaves the fix out when none is given, and needs a name", () => {
    expect(ok("hotfix", "trim")).not.toContain("The fix:");
    expect(prompt("hotfix").code).not.toBe(0);
  });
});

describe("fix categories", () => {
  const TOPICS = ["fixes-ui", "fixes-tooling", "fixes-perf", "fixes-bug", "fixes-nit"];

  it("the backlog and orchestrator prompts name the five topics, never prd=quick-fixes", () => {
    for (const text of [ok("backlog", "--guide"), ok("orchestrator", "T")]) {
      for (const t of TOPICS) expect(text).toContain(`\`${t}\``);
      expect(text).toContain("`prd=fixes-<cat>` (never `quick-fixes`)");
      expect(text).toContain("a tie-break for triage only");
      expect(text).not.toContain("prd=quick-fixes");
    }
  });

  it("a fixes orchestrator is told to append a slice per waiting item, and its plan is the whole spec", () => {
    const text = ok("orchestrator", "fixes-bug");
    expect(text).toContain("append one slice per waiting item");
    expect(text).toContain("plans/fixes-rules.md");
    expect(text).toContain("there's no plans/fixes-bug-prd.md: the plan is the whole spec");
    expect(text).toContain("slice table keeps its header and separator with no slice in flight"); // B-807
    expect(ok("orchestrator", "T")).not.toContain("append one slice per waiting item");
  });
});

describe("the preferences in the hotfix and orchestrator prompts (RISA-1679)", () => {
  const LINE = "for the user's standing orders: they bind you, including pushing back";
  // Each rendering, under a config edited from the fixture's, with the hotfix's record
  // (prd.sh hotfix --by) in a records' folder of the test's own.
  const render = (name, edit) => {
    const config = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    edit(config);
    const file = join(root, `prefs-${name}.json`);
    writeFileSync(file, JSON.stringify(config));
    const sessions = join(root, `prefs-sessions-${name}`);
    mkdirSync(sessions, { recursive: true });
    writeFileSync(
      join(sessions, "hotfix-p.json"),
      JSON.stringify({ kind: "hotfix", topic: "p", by: "orchestrator" }),
    );
    const run = (args, env = {}) => {
      const r = runGroup("bash", [join(main, "loops/prompt.sh"), ...args], {
        cwd: main,
        encoding: "utf8",
        env: { ...process.env, RISA_CONFIG: file, ...env },
      });
      expect(r.stderr).toBe("");
      expect(r.status).toBe(0);
      return r.stdout;
    };
    return {
      "hotfix (user)": run(["hotfix", "trim", "Trim the day summary"]),
      "hotfix (--by orchestrator)": run(["hotfix", "p"], { RISA_SESSIONS_DIR: sessions }),
      orchestrator: run(["orchestrator", "T"]),
      "orchestrator --resume": run(["orchestrator", "T", "--resume"]),
    };
  };

  it("each names the preferences doc, or `prefs show` with inbox.planning on, and none with no doc configured", () => {
    const doc = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8")).paths.preferences;
    const plain = render("doc", () => {});
    expect(plain["hotfix (--by orchestrator)"]).toContain(
      "**Run it through: the orchestrator started this hotfix",
    );
    for (const [kind, text] of Object.entries(plain))
      expect(text, kind).toContain(`- Read the preferences (${doc}) ${LINE}`);
    for (const [kind, text] of Object.entries(
      render("planning", (c) => (c.inbox = { repo: join(root, "store.git"), planning: true })),
    )) {
      expect(text, kind).toContain(`- Read the preferences (\`pnpm backlog prefs show\`) ${LINE}`);
      expect(text, kind).not.toContain(doc);
    }
    for (const [kind, text] of Object.entries(render("none", (c) => delete c.paths.preferences)))
      expect(text, kind).not.toMatch(/preferences|standing orders/);
  });
});
