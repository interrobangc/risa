// The session prompts (prompt.sh) against a throwaway repo with the scripts
// copied in: the plain prompts, the resume and continue variants, and the
// every-step _Status_ rule. Nothing here starts a session.
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FIXTURE_CONFIG } from "./config-fixture.mjs";
import { roleDoc } from "./doc.mjs";
import { SLICE_SIZE_RULE } from "./skeptics.mjs";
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
/** The ROLE prompt for T with its row's FLAGS read ("" for none), in variant FLAGS. */
const promptRow = (role, rowFlags, ...flags) => {
  const r = runGroup("bash", [join(main, "loops/prompt.sh"), role, "T", ...flags], {
    cwd: main,
    encoding: "utf8",
    env: { ...process.env, FAKE_PRD_SHOW: rowFlags },
  });
  expect(r.stderr).toBe("");
  expect(r.status).toBe(0);
  return r.stdout;
};
const orchestratorRow = (rowFlags, ...flags) => promptRow("orchestrator", rowFlags, ...flags);
const planRow = (rowFlags, ...flags) => promptRow("plan", rowFlags, ...flags);
// The backlog guide's task parts (RISA-1321), and the guide with all of them.
const GUIDE_TASKS = ["prd", "run", "issue", "handoff", "session", "directive"];
const guideAll = () =>
  [ok("backlog", "--guide"), ...GUIDE_TASKS.map((t) => ok("backlog", "--guide", t))].join("\n");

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

// A plan prompt without its checklist bullet: the handbook's text it quotes (RISA-1661).
const withoutChecklist = (plan) =>
  plan.replace(/^- \*\*Write to this checklist[\s\S]*?\n(?=- Write the PRD)/m, "");

const EVERY_STEP = "Keep the plan's _Status_ section current **at every step**, not only at wave boundaries";
const RESUME = "**You're taking over after an interruption**";
const CONTINUE = "**You're continuing slice";
const RUN_THROUGH = "**Landing mode: run everything through.**";
const ASK_FIRST = "**Landing mode: ask first.**";

describe("orchestrator", () => {
  it("plain: asks for a landing mode, updates _Status_ at every step, and says nothing about resuming", () => {
    const out = ok("orchestrator", "T");
    expect(out).toContain('You are the PRD orchestrator for "T".');
    expect(out).toContain("plans/T-prd.md and plans/T-plan.md");
    expect(out).toContain(EVERY_STEP);
    expect(out).toMatch(/a slice started .*handed off, merged .*a wave landed/);
    expect(out).not.toContain("at every wave boundary (merged SHAs");
    expect(out).toContain(ASK_FIRST);
    expect(out).not.toContain(RUN_THROUGH);
    expect(out).not.toContain(RESUME);
    expect(out).not.toContain("**Respawn each in-flight slice**");
    expect(out.trimEnd()).toMatch(/Record the answers in the plan's _Status_ and follow them\..*$/);
  });

  it("falls back to the mailbox when a check-in SendMessage fails, in every variant (RISA-1457)", () => {
    const fallback =
      /goes by `pnpm prd message \S+ --to <backlog\|coordinator\|session> "<text>"`.*one that fails, with any error \(`session is not active` included\), is never dropped: send the same text by that command/;
    for (const flags of [[], ["--auto"], ["--resume"], ["--resume", "--auto"]]) {
      const out = ok("orchestrator", "T", ...flags);
      expect(out).toMatch(fallback);
      expect(out).toMatch(/`pnpm prd message \S+ --to backlog "<choice and recommendation>"`/);
    }
    // The backlog session SendMessages the coordinator: the same rule, in its opening (role-lines).
    expect(ok("backlog")).toMatch(fallback);
    // The lines: the coordinator's work passes to it while it is live; holds in conversation stay.
    const coordinatorLine =
      ok("backlog")
        .split("\n")
        .find((l) => l.startsWith("- **The coordinator**")) ?? "";
    expect(coordinatorLine).toContain("coordinating is its job, never yours");
    expect(coordinatorLine).toContain("holds the user sets or lifts in conversation");
    expect(coordinatorLine).toContain("check none is open on the same fault");
    expect(ok("coordinator")).toContain("acknowledge each with the report's id");
    expect(ok("coordinator")).toMatch(
      /tell the backlog session in a line \(`pnpm prd message \S+ --to backlog`\) first/,
    );
  });

  it("runs the status trim after each landing, in every variant (B-598)", () => {
    for (const flags of [[], ["--auto"], ["--resume"], ["--resume", "--auto"]]) {
      const out = ok("orchestrator", "T", ...flags);
      expect(out).toContain("Then run `pnpm prd status-trim T`");
      expect(out).toContain("plans/T-history.md; commit both files");
      expect(out).toContain("Keep _Status_ under about 6 KB");
    }
    expect(ok("orchestrator", "fixes-x")).toContain("numbered on from `pnpm prd status-trim fixes-x --next`");
  });

  it("carries the Codex PR flow for a standing row, in every variant", () => {
    for (const flags of [[], ["--auto"], ["--resume"], ["--resume", "--auto"]]) {
      const out = orchestratorRow("standing", ...flags);
      expect(out).not.toContain("**Review the wave's code before its tests**");
      expect(out).toContain("**Code lands through a GitHub PR into dev, reviewed by Codex.**");
      expect(out).toContain("`pnpm prd pr T`");
      expect(out).toContain("run `pnpm prd review T --wait`.");
      expect(out).toContain("push a real one off to the backlog");
      expect(out).toContain(
        "when `add` stops on a look-alike (exit 3), `note` the item it names if that covers the finding, or rerun with `--anyway` if it doesn't",
      );
      expect(out).toContain("Reply on every thread before resolving it");
      expect(out).toContain(
        "resolve each answered thread that is declined or current (`review --resolve <threadId>`",
      );
      expect(out).toContain("an outdated one stops blocking once Codex's state on the head is clean");
      expect(out).toContain("`review --again` until clean");
      expect(out).toContain("After about three rounds, ask the user");
      expect(out).toContain(
        "`--force` and `--no-review` each need an Opus land skeptic's `go` for this tip and action",
      );
      expect(out).toContain("on a brake or an unsynced tip `--force` needs `--by-user`");
      expect(out).toContain("Before declining a finding");
      expect(out).toContain('`--action "decline <thread>"`');
      expect(out).toContain("a `no` makes it a backlog item");
      expect(out).toContain(
        'When Codex is out of credits (`review` exits 4 with "codex: out of credits"), `--no-review` needs no land skeptic and no `--by-user`, only the code skeptic\'s `go` for the tip: run it first (`pnpm prd prompt skeptic code --topic T --tip <the full tip> --round 1 --evidence <file>`',
      );
      expect(out).toContain(
        "When the wave's diff is docs only (Markdown files, nothing else), don't run or wait for `pnpm prd review`: open the PR with `pnpm prd pr T` and land.",
      );
    }
  });

  it("a topic row reviews the wave's code before its tests, its PR for CI, in every variant (RISA-2207, RISA-2674, RISA-2677)", () => {
    const fable = ["design-fable", "code-skeptic-fable", "skeptic-fable"];
    for (const row of [
      undefined,
      "",
      "design",
      "design-fable",
      "plan-skeptic-fable",
      "code-skeptic-fable",
      "skeptic-fable",
    ]) {
      for (const flags of [[], ["--auto"], ["--resume"], ["--resume", "--auto"]]) {
        const out = row === undefined ? ok("orchestrator", "T", ...flags) : orchestratorRow(row, ...flags);
        const review = out.indexOf("**Review the wave's code before its tests**");
        expect(review).toBeGreaterThan(out.indexOf("Merge finished slices"));
        expect(review).toBeLessThan(out.indexOf("**The wave gate is a requested CI run:**"));
        expect(out).toContain(
          "`pnpm prd prompt skeptic code --topic T --tip <the full tip> --round <n> --evidence <file>`",
        );
        expect(out).toContain(`model: "${fable.includes(row ?? "") ? "fable" : "opus"}"`);
        expect(out).toContain(
          "`pnpm prd skeptic record --kind code --topic T --tip <the tip> --round <n> --verdict go|blockers",
        );
        expect(out).not.toContain('`subagent_type: "Explore"`'); // RISA-2749
        expect(out).toContain("the fix reruns only that slice's `Check:` file, never the full tests");
        expect(out).toContain("`--round 2` for any later review of a tip descending from a reviewed one");
        expect(out).toContain("with the round-1 answer as `--earlier <file>`");
        // The override comes only after the urgent item is filed.
        const override = out.indexOf("--verdict override");
        expect(override).toBeGreaterThan(out.indexOf("--prd fixes-urgent"));
        expect(out).toContain("A fix for red CI moves the tip: it gets a round-2 review of that fix's diff");
        expect(out).toContain("**Code lands through a GitHub PR into dev, for CI:**");
        expect(out).toContain("`land` checks the code-review `go`");
        expect(out).not.toContain("reviewed by Codex");
        expect(out).not.toContain("review T --wait");
      }
    }
  });

  it("gives the replan bar's three grounds for a topic and a standing row alike (RISA-2207)", () => {
    for (const out of [ok("orchestrator", "T"), orchestratorRow("standing")]) {
      const bar = out.split("\n").find((l) => l.startsWith("- **The replan bar:**")) ?? "";
      expect(bar).toContain("a card promise can't be met as planned");
      expect(bar).toContain(
        "the plan's approach is wrong (the remaining slices can't be built in any amended form)",
      );
      expect(bar).toContain("a call is the user's");
      expect(bar).toContain("A replan names which of the three it is.");
    }
  });

  it("drains, then rotates after a landing, and ends with rm then end, with and without --auto", () => {
    for (const flags of [[], ["--auto"], ["--resume"], ["--resume", "--auto"]]) {
      const out = ok("orchestrator", "T", ...flags);
      expect(out).toContain("**One session per wave: drain, then rotate.**");
      expect(out).toContain(
        "After a landing and its docs (not the last one), start no new slice; once the slices in flight are merged, commit _Status_ and run `pnpm prd rotate`; with none in flight, rotate at once.",
      );
      expect(out).toContain("`pnpm prd rotate --mid-wave`");
      expect(out).toContain("**past the hard context limit** (225k tokens; a hook reminds you)");
      expect(out).toContain(
        "**Past the soft limit** (120k tokens; a hook reminds you) rotate unasked between waves only: at the next wave boundary write _Status_ as the brief, commit it and run `pnpm prd rotate`, never `--mid-wave` for it.",
      );
      expect(out).not.toContain("160k");
      expect(out).toContain('`pnpm prd rotate --mid-wave --reason "context"`');
      expect(out).toContain('`pnpm prd context --keep "<why>"` and write the reason in _Status_');
      expect(out).toContain("only on the user's word");
      expect(out).toMatch(
        /When the last wave has landed, run `pnpm prd rm T` from this worktree as your last step: once it has removed the worktree it ends this session/,
      );
    }
  });

  it("--auto: the run-through mode, starting the first ready wave", () => {
    const out = ok("orchestrator", "T", "--auto");
    expect(out).toContain(EVERY_STEP);
    expect(out).toContain(RUN_THROUGH);
    expect(out).toContain(
      "You were started run-through (by the dispatcher, in the registry's order, or by hand)",
    );
    expect(out).not.toContain("pnpm prd queue");
    expect(out).not.toContain(ASK_FIRST);
    expect(out).not.toContain(RESUME);
    expect(out).toContain("record the landing mode in the plan's _Status_, then start the first ready wave.");
  });

  it("--auto: a landing declares its tier", () => {
    for (const flags of [["--auto"], ["--resume", "--auto"]]) {
      const out = ok("orchestrator", "T", ...flags);
      expect(out).toContain('`pnpm prd land T --tier <t> -m "<subject>"`');
      expect(out).toContain("land typechecks the merge and lands the unsynced tip");
      expect(out).toContain("the next wave syncs as usual");
    }
  });

  it("--auto: questions and reports go through pnpm prd ask, only a question is pushed, never AskUserQuestion", () => {
    for (const flags of [["--auto"], ["--resume", "--auto"]]) {
      const out = ok("orchestrator", "T", ...flags);
      expect(out).toContain("`pnpm prd ask --topic T --question");
      expect(out).toContain("PushNotification tool yourself");
      expect(out).toContain("Then run `pnpm prd ask --wait <id>` and carry on");
      expect(out).toContain("`pnpm prd answer <id>");
      expect(out).toContain("`pnpm prd ask --topic T --report");
      expect(out).toContain("never pushed: no PushNotification for a report");
      expect(out).toContain(
        "**The only PushNotification you ever send is the line `pnpm prd ask` prints for a question, if it printed one**",
      );
      expect(out).toContain("with the push line `pnpm prd ask` printed, if it printed one");
      // What silence means: --defaults with a recommendation, --waits for the never list, the tool decides.
      expect(out).toContain("--recommend <a> --defaults` (or `--waits`, below)");
      expect(out).toContain("Pass `--defaults` on it: if no one answers within 30 minutes, the tool takes");
      expect(out).toContain(
        "Pass `--waits` instead for the questions that never default: money (a paid service too), data loss or a change to existing data, a live deploy (staging or production), a destructive step (deleting unmerged work, a forced push), a new dependency (AGENTS.md: the user's approval), and compliance",
      );
      expect(out).toContain("The tool, never you, puts the recommendation in place of an answer");
      expect(out).toContain("`to-test/<date>-<time>-<topic>.md`");
      expect(out).toContain("`pnpm prd landings show <name>`");
      expect(out).toContain("names the topic, what landed and that landing report, and stands alone");
      expect(out).not.toContain("AskUserQuestion");
    }
    for (const flags of [[], ["--resume"]]) {
      const out = ok("orchestrator", "T", ...flags);
      // Attended, only a filed ask (on live) defaults; the watch's stall record names its class.
      const rest = out.replace(/^- \*\*Watch the slice agents:\*\*.*$/m, "");
      expect(rest.indexOf("--defaults")).toBeGreaterThan(rest.indexOf("On `live`"));
      expect(out).toContain("AskUserQuestion");
    }
    // An attended planner asks in front of the user unless a go-between is live: only a filed ask defaults.
    const attended = ok("plan", "T", "B-1");
    expect(attended.indexOf("--defaults")).toBeGreaterThan(attended.indexOf("On `live`"));
  });

  it("carries the watch steps in every variant: mark first, confirm a stop, a stall skeptic", () => {
    for (const flags of [[], ["--auto"], ["--resume"], ["--resume", "--auto"]]) {
      const out = ok("orchestrator", "T", ...flags);
      expect(out).toContain("keep one `pnpm prd watch T --wait` running.");
      expect(out).toContain("**marking first** (`pnpm prd watch T --mark <n> <mark>`)");
      expect(out).toMatch(/\*\*nudge:\*\* mark `nudged`, then SendMessage .*mark `replied`/);
      expect(out).toMatch(
        /\*\*restart:\*\* mark `restarted`, stop the agent \(TaskStop\), then run `pnpm prd watch T` until that slice reads `stopped`.*only then spawn one background agent with `pnpm prd prompt slice T <n> --continue` in the same worktree/,
      );
      expect(out).toContain("No stop shown means no spawn");
      expect(out).toContain("A slice restarts once");
      expect(out).toContain("`pnpm prd prompt skeptic stall --evidence <file>`");
      expect(out).toContain("`pnpm prd skeptic record --kind stall --slice <n> --verdict restart|leave|ask");
      expect(out).toContain("(`--waits` for a step on the never list: then only ask)");
      expect(out).toContain(
        flags.includes("--auto")
          ? 'on ask, file it naming "slice <n>" (`pnpm prd ask … --skeptic <id>`), then mark `asked --ask <id>`'
          : 'on ask, run `pnpm prd asks --go-between`: on `live`, file it naming "slice <n>" (`pnpm prd ask … --skeptic <id>`), then mark `asked --ask <id>`; on `none`, ask the user about "slice <n>" with AskUserQuestion, then mark `asked`',
      );
      expect(out).toContain("restarts nothing");
    }
  });

  it("attended: files past the skeptic while a go-between is live, else AskUserQuestion, both landing-mode paths", () => {
    for (const flags of [[], ["--resume"]]) {
      const out = ok("orchestrator", "T", ...flags);
      const para = out.split("\n").find((l) => l.startsWith("**Asking, attended.**")) ?? "";
      const check = para.indexOf("run `pnpm prd asks --go-between`");
      const none = para.indexOf(
        "On `none`, ask in this tab with AskUserQuestion and send no PushNotification.",
      );
      const live = para.indexOf(
        "On `live` (the backlog session relays every question to the user), use no AskUserQuestion:",
      );
      expect(check).toBeGreaterThan(0);
      expect(none).toBeGreaterThan(check);
      expect(live).toBeGreaterThan(none);
      const filed = para.slice(live);
      expect(filed).toContain("**A fresh skeptic reads every question first.**");
      expect(filed).toContain(
        '`pnpm prd ask --topic T --question "<text>" --option "<a>" --option "<b>" --skeptic <id> --recommend <a> --defaults` (or `--waits`, below)',
      );
      expect(filed).toContain(
        "send the PushNotification only for the push line it prints, if it printed one",
      );
      expect(filed).toContain("`pnpm prd ask --wait <id>` in the background, with no `--timeout`");
      expect(filed).toContain("--blocks now|soon|no");
      expect(filed).toContain("**When `--wait` exits 76**");
      expect(filed.split("use no AskUserQuestion:")[1]).not.toContain("AskUserQuestion");
      // The landing-mode question goes the same way, after the asking paragraph.
      const mode = flags.length
        ? out.indexOf("If _Status_ records no landing mode, ask the user for one (_Asking, attended_)")
        : out.indexOf(
            "then ask the user (_Asking, attended_: AskUserQuestion on `none`, filed asks on `live`):",
          );
      expect(mode).toBeGreaterThan(out.indexOf("**Asking, attended.**"));
    }
    expect(ok("orchestrator", "T", "--auto")).not.toContain("**Asking, attended.**");
  });

  it("--resume restarts the watch after respawning", () => {
    const out = ok("orchestrator", "T", "--resume");
    const respawn = out.indexOf("**Respawn each in-flight slice**");
    expect(out.indexOf("Then start the watch again: `pnpm prd watch T --wait`")).toBeGreaterThan(respawn);
    expect(ok("orchestrator", "T")).not.toContain("start the watch again");
  });

  it("--resume: reconcile _Status_ with git first, respawn with --continue, review handed-off slices", () => {
    const out = ok("orchestrator", "T", "--resume");
    expect(out).toContain(EVERY_STEP);
    expect(out).toContain(RESUME);
    expect(out).toContain("**Git wins over a stale line**, so correct _Status_ first");
    expect(out).toContain(`git -C ${loops}/T-<n> status --short`);
    expect(out).toContain("pnpm log --oneline prd/T..slice/T/<n>");
    expect(out).toContain("pnpm log --merges --oneline dev..prd/T");
    expect(out).toContain("ListAgents");
    expect(out).toContain("`pnpm prd prompt slice T <n> --continue`");
    expect(out).toContain("**A slice handed off but not merged**");
    expect(out).toContain("git diff --stat prd/T...slice/T/<n>");
    expect(out).toContain("**Follow the landing mode _Status_ records**");
    // It carries on rather than starting from the first wave, and asks for a
    // landing mode only when none is recorded.
    expect(out).not.toContain(ASK_FIRST);
    expect(out).not.toContain(RUN_THROUGH);
    expect(out).not.toContain("then start the first ready wave");
    expect(out).toContain("Start by reconciling _Status_ with git");
    expect(out).toContain("If _Status_ records no landing mode, ask the user for one (_Asking, attended_)");
    // The resume block comes after the standing rules.
    expect(out.indexOf(RESUME)).toBeGreaterThan(out.indexOf(EVERY_STEP));
  });

  it("--resume --auto (either order): the resume block plus the run-through text", () => {
    const a = ok("orchestrator", "T", "--resume", "--auto");
    const b = ok("orchestrator", "T", "--auto", "--resume");
    expect(a).toBe(b);
    expect(a).toContain(RESUME);
    expect(a).toContain(RUN_THROUGH);
    expect(a).toContain("land each green wave yourself");
    expect(a).not.toContain(ASK_FIRST);
    expect(a).not.toContain("If _Status_ records no landing mode");
    expect(a.indexOf(RESUME)).toBeLessThan(a.indexOf(RUN_THROUGH));
    expect(a.trimEnd()).toMatch(/Start by reconciling _Status_ with git .*start the next ready wave\.$/);
  });

  it("keeps _From the user_ in _Status_ as the user's word, fresh and --resume, and finds the backlog by `backlog (<project>)`", () => {
    const FROM_USER =
      "_Status_ keeps a _From the user_ part, first: every directive the user gives (directly, or relayed by the backlog session) goes there as it arrives, each line a quote of the user, dated, never paraphrased";
    for (const args of [[], ["--resume"], ["--auto"]]) {
      const out = ok("orchestrator", "T", ...args);
      expect(out).toContain(FROM_USER);
      expect(out).toContain("drop a line the user has since overridden. Those lines are the user's word");
      const checkIn =
        out.split("\n").find((l) => l.startsWith("- **Check in with the backlog session**")) ?? "";
      expect(checkIn).toMatch(/find it with ListAgents by `backlog \([a-z0-9-]+\)` in its name/);
      // The folder name stays the fallback for a session started before names were qualified.
      expect(checkIn).toMatch(/named after the main checkout's folder, `[a-z0-9-]+-<n>`/);
      expect(checkIn).not.toContain("not its captain");
    }
    const resumed = ok("orchestrator", "T", "--resume");
    const read =
      "1. Read the plan's _Status_, its _From the user_ part first: those lines are the user's word";
    expect(resumed).toContain(read);
    expect(resumed.indexOf(read)).toBeLessThan(resumed.indexOf("**Git wins over a stale line**"));
    expect(ok("orchestrator", "T")).not.toContain(read);
  });

  it("refuses an unknown flag", () => {
    const r = prompt("orchestrator", "T", "--bogus");
    expect(r.code).toBe(1);
    expect(r.err).toContain("--bogus");
  });
});

describe("slice", () => {
  it("plain: the fields line and no continue text", () => {
    const out = ok("slice", "T", "1");
    expect(out).toContain('You are the agent for slice 1 of the "T" PRD.');
    expect(out).toContain("  - Stack: no\n  - Reads: docs/loops.md\n  - Tests: unit\n");
    expect(out).toContain('Check with `pnpm prd check --quick "slice hand-off"`');
    expect(out).toContain("never a bare `pnpm check`");
    expect(out).not.toContain("`pnpm check` still runs everything");
    expect(out).not.toContain(CONTINUE);
    expect(out).toMatch(/Your orchestrator merges it again\.\n\nSlice 1, from plans\/T-plan\.md/);
    expect(out.trimEnd()).toMatch(/----- end$/);
  });

  it("--continue: the slice prompt with its fields, then the continue text, then the slice's text", () => {
    const plain = ok("slice", "T", "2");
    const out = ok("slice", "T", "2", "--continue");
    const rules = plain.slice(0, plain.indexOf("\nSlice 2, from"));
    expect(out.startsWith(rules)).toBe(true);
    expect(out.indexOf(CONTINUE)).toBeLessThan(out.indexOf("\nSlice 2, from"));
    expect(out.endsWith(plain.slice(rules.length))).toBe(true);
    expect(out).toContain("  - Stack: yes\n  - Reads: none\n  - Tests: e2e:invites\n");
    expect(out).toContain("**You're continuing slice 2, not starting it.**");
    expect(out).toContain("`pnpm log --oneline prd/T..HEAD`, `git status`, `git diff prd/T...HEAD`");
    expect(out).toContain("`git diff` (what isn't)");
    expect(out).toContain("Don't start over, and don't redo committed work.");
    expect(out).toContain(
      "If everything is committed and `pnpm prd check` (or `--quick`) passes, don't rebuild",
    );
    expect(out).toContain("write the hand-off");
  });

  it("embeds its own section and the wave's intro, not another slice's text (a fixes plan)", () => {
    for (const out of [ok("slice", "fixes-w", "4"), ok("slice", "fixes-w", "4", "--continue")]) {
      expect(out).toContain("Your slice's section and what it needs from plans/fixes-w-plan.md");
      expect(out).toContain("there's no plans/fixes-w-prd.md: the plan is the whole spec");
      expect(out).toContain("open the whole plan only for a question they leave");
      expect(out).not.toContain("Then read slice 4 in");
      expect(out).toContain(
        "----- plans/fixes-w-plan.md: Wave 2, its intro\nThe second wave's intro: slice 4 goes first.",
      );
      expect(out).toContain("### Slice 4: A new fix (B-40)");
      expect(out).toContain("New fix text.");
      expect(out).toContain("`pnpm prd doc loop`");
      for (const other of ["first wave's intro", "Old fix text", "Slice 5", "Another fix text", "| Slice |"])
        expect(out).not.toContain(other);
    }
  });

  it("embeds the PRD parts it cites and the whole Decisions table, not the uncited parts", () => {
    for (const out of [ok("slice", "V", "1"), ok("slice", "V", "1", "--continue")]) {
      expect(out).toContain("from plans/V-plan.md and plans/V-prd.md are at the end");
      expect(out).toContain("open the whole plan or PRD only for a question they leave");
      expect(out).toContain("----- plans/V-plan.md: _Architectural decisions_\n- **Tooling only:**");
      expect(out).toContain("**Build:** the PRD's _The store_");
      // Every row, cited or not (RISA-1342).
      expect(out).toContain("----- plans/V-prd.md: _Decisions_\n| Decision | Why | Source | Cost |");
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
    const two = ok("slice", "V", "2");
    expect(two).toContain("- **The brief:** prints a short text.");
    expect(two).not.toContain("keeps one file per record");
    expect(two).toContain("| **Quiet rule:** stores are quiet | asked | assumed | low |");
  });

  it("a slice the plan lacks falls back to reading the files", () => {
    const out = ok("slice", "T", "9");
    expect(out).toContain("Then read plans/T-prd.md and slice 9 in plans/T-plan.md, then the docs");
    expect(out).not.toContain("----- end");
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

  it("names only the half of the slice check the config runs (RISA-1381)", () => {
    const without = ok("slice", "T", "1");
    expect(without).toContain(
      "typecheck, lint, format, then every unit test and only the integration and component test files you added or edited (and the tooling tests",
    );
    expect(without).not.toContain("commands.testFile");
    const cfg = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    cfg.commands = { ...cfg.commands, testFile: "echo test file:" };
    const file = join(root, "testfile-config.json");
    writeFileSync(file, JSON.stringify(cfg, null, 2));
    const r = spawnSync("bash", [join(main, "loops/prompt.sh"), "slice", "T", "1"], {
      cwd: main,
      encoding: "utf8",
      env: { ...process.env, RISA_CONFIG: file },
    });
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(r.stdout).toContain(
      "typecheck, lint, format, then the test files your slice's `Check:` field names (`commands.testFile`) (and the tooling tests",
    );
    expect(r.stdout).not.toContain("every unit test");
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
  const xPrompt = (/** @type {string[]} */ ...args) => {
    const r = spawnSync("bash", [join(main, "loops/prompt.sh"), ...args], {
      cwd: main,
      encoding: "utf8",
      env: { ...process.env, RISA_MACHINE_CONFIG: machineFile },
    });
    return { code: r.status, out: r.stdout, err: r.stderr };
  };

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

  it("names the side's worktree, branches, this topic's Risa and the side's formatter", () => {
    const r = xPrompt("slice", "X", "2");
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    const risa = join(main, "bin/risa");
    expect(r.out).toContain(
      `- Your worktree is ${side}/.loops/fixture-X-2, on branch task/fixture-X/2 (from feature/fixture-X).`,
    );
    expect(r.out).toContain(
      `- **This slice is in side, a subproject:** run every Risa command there as \`${risa}\`, this topic's own Risa (plain \`risa\` runs the subproject's pinned release).`,
    );
    expect(r.out).toContain(`Check with \`${risa} check --quick "slice hand-off"\``);
    expect(r.out).toContain("never a bare `npm run verify`");
    expect(r.out).toContain(
      "`npx biome format --write $(git diff --name-only --diff-filter=d feature/fixture-X)`",
    );
    expect(r.out).toContain(
      `\`${risa} job run --label "slice check" --timeout 170 -- ${risa} check --quick "slice hand-off"\``,
    );
    expect(r.out).toContain('merge feature/fixture-X for a fix" feature/fixture-X`');
    expect(r.out).not.toContain("pnpm prd");
    expect(r.out).toContain("Side text.");
    expect(r.out).toContain("`feat(fixture-X): …`, `fix(fixture-X): …`, `test(fixture-X): …`");
    expect(r.out).toContain(`(\`(cd ${main} && pnpm backlog note B-<n> "...")\`)`);
    const cont = xPrompt("slice", "X", "2", "--continue").out;
    expect(cont).toContain("`pnpm log --oneline feature/fixture-X..HEAD`");
    expect(cont).toContain(`If everything is committed and \`${risa} check\``);
  });

  it("a home slice of the same plan names the home's worktree as today", () => {
    const r = xPrompt("slice", "X", "1");
    expect(r.err).toBe("");
    expect(r.out).toContain(`- Your worktree is ${loops}/X-1, on branch slice/X/1 (from prd/X).`);
    expect(r.out).not.toContain("a subproject");
    expect(r.out).toContain('Check with `pnpm prd check --quick "slice hand-off"`');
    expect(r.out).toContain("--diff-filter=d prd/X)");
    expect(r.out).toContain("`feat(X): …`, `fix(X): …`, `test(X): …`");
    expect(r.out).toContain('(`pnpm backlog note B-<n> "..."`)');
    expect(r.out).not.toContain("(cd ");
  });

  it("an unlisted side prints the refusal and exits 1", () => {
    const r = xPrompt("slice", "X", "3");
    expect(r.code).toBe(1);
    expect(r.out).toBe("");
    expect(r.err).toBe(
      `slice: ${machineFile} lists no repo named "nowhere"; add its main checkout to "repos" there: { "path": "<nowhere's main checkout>", "work": true }\n`,
    );
  });
});

describe("sending failures back", () => {
  it("the orchestrator's prompt names the merge check, tier, blame, send-back, late rm and rotation rule", () => {
    const out = ok("orchestrator", "T");
    expect(out).toContain("no local quick check after a merge or dev sync when a CI run follows");
    expect(out).not.toContain('`pnpm prd check --quick "slice <n> merged"`');
    expect(out).toContain("`pnpm prd ci run <tier> --wait`, with the tier");
    expect(out).toContain(
      "the tier `pnpm prd tier` proposes (it prints the tier and why) unless you have a reason",
    );
    expect(out).toContain("run `pnpm prd ci blame`");
    expect(out).toMatch(
      /to the agent whose slice it names \([^)]*\), with the failing tests and the run link/,
    );
    expect(out).toContain("an agent idle past an hour, gets a fresh fix agent in that slice's worktree");
    expect(out).toContain("run `pnpm prd rm T-<n>` then, not at the merge");
    expect(out).toContain("**No rotation while a wave's run is out or a fix is in flight**");
  });

  it("the orchestrator's prompt says a conflict refusal at the queue's head keeps its place (RISA-2280)", () => {
    const out = ok("orchestrator", "T");
    expect(out).toContain("a conflict refusal keeps its place for an hour; any other joins at the back");
    expect(out).not.toContain("land again (it joins at the back)");
  });

  it("the slice's prompt names its own tests, the stack release, the wait and the fix steps", () => {
    const out = ok("slice", "T", "1");
    expect(out).toContain("only the integration and component test files you added or edited");
    expect(out).toContain("run `pnpm prd stack down` before your final message");
    expect(out).toContain("then wait");
    expect(out).toContain("**A fix request is these steps and nothing else:**");
    expect(out).toContain('git merge --no-ff -m "chore(T): merge prd/T for a fix" prd/T');
    expect(out).toContain('-- pnpm prd check --quick "slice fix"`');
  });

  it("the slice's prompt formats the changed files before each check, with the config's formatter (B-608)", () => {
    for (const out of [ok("slice", "T", "1"), ok("slice", "T", "2"), ok("slice", "T", "1", "--continue")]) {
      expect(out).toContain(
        "- **Before each check, format the files you changed and commit what it changes:** `pnpm exec prettier --write --ignore-unknown $(git diff --name-only --diff-filter=d prd/T)`",
      );
    }
  });

  it("the slice's prompt points to the handbook's rule on batching reads and edits (B-873)", () => {
    for (const out of [ok("slice", "T", "1"), ok("slice", "T", "1", "--continue")]) {
      expect(out).toContain(
        "- **Batch your turns:** independent reads, greps, commands and edits go in one turn, and a file under about 400 lines is read whole, not in `sed -n` chunks (your handbook's _Reads and turns_).",
      );
    }
  });
});

describe("waiting on a check", () => {
  it("orchestrator and slice prompts run long work as jobs, never pgrep -f (RISA-913)", () => {
    const orchestrator = ok("orchestrator", "T");
    expect(orchestrator).toContain(
      "runs as a job: `pnpm prd job run --label <what> -- <command>` with `run_in_background`",
    );
    expect(orchestrator).toContain("`pnpm prd job wait <id>` is its one wait from then on");
    expect(orchestrator).toContain("never `pgrep -f`");
    const slice = ok("slice", "T", "1");
    expect(slice).toContain(
      '`pnpm prd job run --label "slice check" --timeout 170 -- pnpm prd check --quick "slice hand-off"`',
    );
    expect(slice).toContain("never `job list`, `tail`, `pnpm prd wait check` or `pgrep -f`");
  });

  it("a resumed orchestrator and a continued slice list their jobs first; a fresh one doesn't (RISA-913)", () => {
    for (const out of [ok("orchestrator", "T", "--resume"), ok("orchestrator", "T", "--resume", "--auto")]) {
      expect(out).toContain(
        "**Jobs first:** run `pnpm prd job list --mine` before running any check or landing again.",
      );
      expect(out).toContain("`pnpm prd job show <id>`");
    }
    expect(ok("slice", "T", "1", "--continue")).toContain(
      "**Jobs first:** run `pnpm prd job list --mine` before running any check again.",
    );
    for (const out of [ok("orchestrator", "T"), ok("slice", "T", "1")])
      expect(out).not.toContain("job list --mine");
  });

  it("a restarted slice reads its mailbox before the don't-rebuild rule; a send-back to an ended headless slice restarts it (RISA-2823)", () => {
    const cont = ok("slice", "T", "1", "--continue");
    const mailbox = cont.indexOf("`pnpm prd messages`", cont.indexOf(CONTINUE));
    expect(mailbox).toBeGreaterThan(-1);
    expect(mailbox).toBeLessThan(cont.indexOf("don't rebuild"));
    const fresh = ok("slice", "T", "1");
    expect(fresh).not.toContain("`pnpm prd messages`");
    expect(fresh).not.toContain("--restart");
    const gate = ok("orchestrator", "T")
      .split("\n")
      .find((l) => l.startsWith("- **The wave gate is a requested CI run:**"));
    expect(gate).toContain("`pnpm prd slice T <n> --restart`");
  });

  it("the orchestrator prompt spawns no agent for a headless slice and restarts it through risa slice (RISA-913)", () => {
    const out = ok("orchestrator", "T");
    expect(out).toContain(
      "When `pnpm prd slice` prints `started headless`, that slice runs in a session of its own: spawn no agent for it.",
    );
    expect(out).toMatch(
      /its nudge is a SendMessage to the name the watch prints.*, its restart `pnpm prd slice T <n> --restart`/,
    );
    expect(out).toContain("**handoff:** read it with `pnpm prd watch T --handoff <n>`");
  });

  it("orchestrator and slice prompts carry the one-wait rule once and name no polling step (RISA-1117)", () => {
    const never =
      "never by polling it with `sleep`, a loop of status calls or a repeated `pnpm prd status`/`gh run view` turn.";
    const orchestrators = [[], ["--auto"], ["--resume"], ["--resume", "--auto"]].map((flags) =>
      ok("orchestrator", "T", ...flags),
    );
    const slices = [ok("slice", "T", "1"), ok("slice", "T", "1", "--continue")];
    for (const out of [...orchestrators, ...slices]) {
      const rule = out.match(/^- \*\*Wait, never poll\.\*\*.*$/gm) ?? [];
      expect(rule).toHaveLength(1);
      expect(rule[0]).toContain(never);
      // Outside the rule: no polling step, and no per-command "in the background" left to fold.
      const rest = out.replace(rule[0], "");
      expect(rest).not.toMatch(/\bsleep\b|gh run view|Bash loop|\bpoll/i);
      expect(rest).not.toMatch(/--wait`? in the background/);
    }
    for (const out of orchestrators) {
      expect(out).toContain(
        "with its one background wait (`run_in_background`; start it again each time it exits, 75 included)",
      );
      expect(out).toContain(
        "A turn woken by nothing new restarts the wait that woke it, if it exited, and ends at once.",
      );
    }
    for (const out of slices) {
      expect(out).toContain(
        "(`pnpm prd job run --timeout 170`, then `pnpm prd job wait <id> --timeout 170` on 75)",
      );
      expect(out).toContain("After your hand-off, a turn woken by nothing new ends at once.");
    }
  });

  it("a slice waits on its check in foreground steps of 170 s and keeps the background for other work (RISA-1669)", () => {
    for (const out of [ok("slice", "T", "1"), ok("slice", "T", "1", "--continue")]) {
      expect(out).toContain(
        'Run it as a job in the foreground, with a Bash timeout of 200000 ms: `pnpm prd job run --label "slice check" --timeout 170 -- pnpm prd check --quick "slice hand-off"`.',
      );
      expect(out).toContain("on 75 run `pnpm prd job wait <id> --timeout 170` the same way");
      // The one run_in_background is for other long commands, not the check.
      const bg = out.split("\n").filter((line) => line.includes("run_in_background"));
      expect(bg).toHaveLength(1);
      expect(bg[0]).toContain(
        "Any other command likely past about 2 minutes runs in the background, `pnpm prd job run --label <what> -- <command>` with `run_in_background`",
      );
      expect(out).not.toMatch(/haiku/i);
      // The fix request's check takes the same foreground form.
      expect(out).toContain(
        '`pnpm prd job run --label "slice check" --timeout 170 -- pnpm prd check --quick "slice fix"` on your own tests, in the foreground as above',
      );
    }
    expect(ok("slice", "T", "1")).not.toContain("job list --mine");
  });

  it("a failed slice check reruns only what its digest names; the resume re-attaches in the foreground (RISA-1669)", () => {
    const out = ok("slice", "T", "1");
    expect(out).toContain(
      "- **After a failed check:** fix what its digest names, rerun only the commands it names (the failing test file, the formatter, the lint), then run the slice check once more. Read `.loops/.check-last.log` only when the digest isn't enough; never re-read the plan, PRD or handbook for a check failure.",
    );
    expect(ok("slice", "T", "1", "--continue")).toContain(
      "with `pnpm prd job wait <id> --timeout 170` in the foreground (a Bash timeout of 200000 ms; again on each 75)",
    );
  });
});

describe("helpers", () => {
  it("the slice prompt hands long exploration to a helper, and check output to none", () => {
    const out = ok("slice", "T", "1");
    expect(out).toContain(
      "**Past about 10 reads into unfamiliar code, hand the exploration to one Explore helper**",
    );
    expect(out).not.toContain("haiku helper");
  });
});

describe("plan and backlog", () => {
  it("are unchanged by the resume work", () => {
    const plan = ok("plan", "T", "B-1", "B-2");
    expect(plan).toContain('You are the planning agent for "T".');
    expect(plan).toContain("(B-1 B-2)");
    expect(plan).toContain("**Decide, then report: no interview.**");
    expect(plan).not.toContain("begin the interview");
    expect(plan).not.toContain(RESUME);
    // The draft's mechanical rules run as a script before the skeptic (RISA-1121).
    expect(plan).toMatch(
      /\*\*Check the draft before its skeptic:\*\* `node \S+\/check-plan\.mjs --plan plans\/T-plan\.md`.*exits 1 on any\./,
    );
    const own = withoutChecklist(plan);
    expect(own.indexOf("check-plan.mjs --plan")).toBeLessThan(own.indexOf("prompt skeptic plan"));
    // One rerun, then a flag judged wrong goes to the skeptic with its reason: no loop.
    expect(plan).toContain(
      "run it once more. A flag still left that you judge wrong, name in the plan for the skeptic with your reason",
    );
    expect(plan).not.toContain("until it prints `plan ok`");
    expect(ok("backlog")).toContain("You are the new backlog/inbox planning agent.");
  });

  it("plan: the skeptic's checklist comes before the writing, and the prompt still runs the skeptic (RISA-1661)", () => {
    const HEAD = "- **Write to this checklist, the one the plan skeptic judges by:**\nWhat to look for:";
    for (const plan of [ok("plan", "T", "B-1"), ok("plan", "T", "--auto", "B-1")]) {
      expect(plan).toContain(HEAD);
      expect(plan.indexOf(HEAD)).toBeLessThan(plan.indexOf(SLICE_SIZE_RULE));
      expect(plan.indexOf(SLICE_SIZE_RULE)).toBeLessThan(plan.indexOf("- Write the PRD as"));
      expect(plan).toContain("prompt skeptic plan --topic T --evidence <file>");
    }
    // The checklist verb failing (no preferences doc beside the config) drops the bullet only.
    const config = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    const file = join(root, "no-checklist.json");
    writeFileSync(file, JSON.stringify(config));
    for (const auto of [[], ["--auto"]]) {
      const r = runGroup("bash", [join(main, "loops/prompt.sh"), "plan", "T", ...auto, "B-1"], {
        cwd: main,
        encoding: "utf8",
        env: { ...process.env, RISA_CONFIG: file },
      });
      expect(r.stderr).toBe("");
      expect(r.status).toBe(0);
      expect(r.stdout).not.toContain("Write to this checklist");
      expect(r.stdout).toContain("- Write the PRD as");
      expect(r.stdout).toContain("prompt skeptic plan --topic T --evidence <file>");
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
    for (const plan of [ok("plan", "T", "B-1"), ok("plan", "T", "--auto", "B-1")]) {
      const cited = [...plan.matchAll(/(?<![\w`])_([A-Z][^_`\n]*)_(?![\w`])/g)].map((m) => m[1]);
      expect(cited).toContain("The plan's shape");
      const missing = [...new Set(cited)].filter((s) => !notHandbook.has(s) && !headings.has(s));
      expect(missing).toEqual([]);
    }
  });

  it("plan: the planner reads its own handbook alone, which carries the triage command (RISA-2088)", () => {
    for (const plan of [ok("plan", "T", "B-1"), ok("plan", "T", "--auto", "B-1")]) {
      expect(plan).toMatch(/Read your handbook \(`[^`]+ doc planner` prints it\)/);
      expect(plan).not.toContain("doc backlog");
    }
    const config = { tool: { prd: "pnpm prd", backlog: "pnpm backlog" } };
    const text = roleDoc("planner", { config, root });
    expect(text).toContain('`pnpm backlog set <id> prd=<topic> status=triaged --note "<why>"`');
    expect(text).not.toContain("doc backlog");
  });

  it("plan: every slice names its model by the slice rules' tests, in the prompt and the handbook (RISA-2117)", () => {
    for (const plan of [ok("plan", "T", "B-1"), ok("plan", "T", "--auto", "B-1")]) {
      expect(plan).toMatch(/`[^`]+ doc slice-rules "Sonnet's four tests"`/);
      expect(plan).toContain("`Opus because: <test number>: <evidence>`");
      expect(plan).not.toContain("only if its Build spells out each edit");
    }
    const text = roleDoc("planner", { config: { tool: { prd: "pnpm prd" } }, root });
    expect(text).toContain(
      `passes all four of the slice rules' tests (\`pnpm prd doc slice-rules "Sonnet's four tests"\``,
    );
    expect(text).toContain("`Opus because: <test number>: <evidence>` line under its fields line");
  });

  it("plan: past the hard context limit the planner rotates itself with a brief (RISA-1405)", () => {
    for (const plan of [ok("plan", "T", "B-1"), ok("plan", "T", "--auto", "B-1")]) {
      expect(plan).toMatch(
        /\*\*Past its hard limit\*\*.*`[^`]+ rotate --self --brief-path` for where to write a brief.*`[^`]+ rotate --self --brief <that file>`/,
      );
      expect(plan).not.toContain("past its hard one hand over as it says");
    }
  });

  it("the headless worktree prompts forbid EnterWorktree and a bare cd, and say cd in every command (m711, RISA-1830)", () => {
    for (const out of [
      ok("plan", "T", "B-1"),
      ok("plan", "T", "--auto", "B-1"),
      ok("slice", "T", "1"),
      ok("orchestrator", "T"),
      ok("orchestrator", "T", "--auto"),
    ]) {
      const line = out.split("\n").find((l) => / worktree is /.test(l)) ?? "";
      expect(line).toContain("Never call the EnterWorktree tool");
      expect(line).toContain("never run a bare `cd`");
      expect(line).toContain("`cd <worktree> && `");
      expect(line).toContain("Read, Edit and Write absolute paths");
    }
  });

  it("plan reads a former id prefix's ids as the current prefix's", () => {
    const config = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    Object.assign(config.backlog, { idPrefix: "RISA", formerIdPrefix: "B", zoneOverflowItem: "RISA-750" });
    const file = join(root, "former-prefix.json");
    writeFileSync(file, JSON.stringify(config));
    const run = (/** @type {string[]} */ ...ids) =>
      spawnSync("bash", [join(main, "loops/prompt.sh"), "plan", "T", ...ids], {
        cwd: main,
        encoding: "utf8",
        env: { ...process.env, RISA_CONFIG: file },
      });
    const r = run("B-1", "RISA-2");
    expect(r.stderr).toBe("");
    expect(r.stdout).toContain("(RISA-1 RISA-2)");
    expect(run("C-1").stderr).toContain("plan takes --auto and RISA-<n> ids, not C-1");
  });

  it("backlog without a dispatcher: as before, it prints start commands for the user", () => {
    const text = guideAll();
    expect(text).not.toContain(".queue");
    expect(text).toContain("the dispatcher: none is running, so nothing starts a topic unless the user does");
    expect(ok("backlog", "--guide", "run")).toContain(
      "The next question: start, queue or wait for each ready PRD.",
    );
    expect(text).toContain("- No dispatcher is running. To run a planned one, never run `pnpm prd start`");
    expect(text).toContain("print the commands as options for the user to run themselves");
    expect(text).toContain(
      "(`pnpm prd plan <topic> --open [B-n …]`: run from your shell, it opens in a background tab)",
    );
    expect(text).not.toContain("moving and holding rows");
  });

  it("backlog with the dispatcher running: deciding is moving and holding rows, and no start commands", () => {
    const lock = join(loops, ".dispatch.lock");
    mkdirSync(loops, { recursive: true });
    writeFileSync(lock, `${process.pid}\n`);
    try {
      const text = guideAll();
      expect(text).toContain(`the dispatcher: it is running (pid ${process.pid})`);
      expect(text).toContain(
        "**The dispatcher is running, so deciding what runs next is moving and holding rows**",
      );
      expect(text).toContain("`pnpm backlog prd move <topic> --first|--before <t>|--after <t>`");
      expect(text).toContain(
        "`pnpm backlog prd set <topic> flags+=hold` to keep it back (`flags-=hold` releases it",
      );
      expect(text).not.toContain("flags=hold");
      expect(text).toContain("**Print no start commands**");
      expect(text).toContain("The next question: move up, hold or leave each topic.");
      expect(text).toContain("leave it to the dispatcher (move it first;");
      expect(text).not.toContain("(`pnpm prd plan <topic> --open [B-n …]`: run from your shell");
      expect(text).not.toContain("No dispatcher is running");
    } finally {
      rmSync(lock);
    }
    // A lock whose pid is gone is no running dispatcher.
    writeFileSync(lock, "999999\n");
    try {
      expect(ok("backlog", "--guide", "run")).toContain("No dispatcher is running");
    } finally {
      rmSync(lock);
    }
  });

  it("plan adds its registry row through pnpm backlog prd and ends with pnpm prd rm", () => {
    const plan = ok("plan", "T");
    expect(plan).toContain("`pnpm backlog prd add T`");
    expect(plan).toContain("`pnpm backlog prd set T after=<topic> hot=<path prefixes>`");
    // rm, run from the worktree, ends the session itself (B-812): it's the last step, after the report.
    expect(plan).toMatch(
      /how to start it, then `pnpm prd rm plan-T`, your last step: run from this worktree, `rm` ends this session/,
    );
    expect(plan).not.toContain("&& pnpm prd end`");
    expect(plan.trimEnd()).toMatch(/Start by summarising[^]*$/);
  });

  it("plain plan: one AskUserQuestion round, a plain landing, and the row set when it exists", () => {
    const plan = ok("plan", "T", "B-1");
    expect(plan).toContain("On `none`, ask in this tab: one AskUserQuestion round of at most four questions");
    expect(plan).not.toContain("pnpm prd ask --topic T --report");
    expect(plan).not.toContain("--force");
    expect(plan).toContain('`pnpm prd land plan/T -m "docs(T): PRD and plan for … (B-<n>, …)"`');
    expect(plan).toMatch(
      /when `pnpm backlog prd list` already has a row for T, set it with `pnpm backlog prd set T/,
    );
    expect(plan).toMatch(/when it has none, add it first with `pnpm backlog prd add T`/);
    expect(plan).toContain("report the decisions you assumed");
  });

  it("both planner prompts explore through at most two Sonnet helpers whose surveys the planner saves as research", () => {
    for (const plan of [ok("plan", "T", "B-1"), ok("plan", "T", "--auto", "B-1")]) {
      expect(plan).toContain(
        "save each yourself with `pnpm prd research append plan-T --from <file>` (or the text; skip it when it fails: no store), never asking a helper to",
      );
      expect(plan).not.toMatch(/and saves it with `pnpm prd research append/);
      expect(plan).toContain('`model: "sonnet"`');
      expect(plan).toContain("at most two");
      expect(plan).toContain("Read only the files the surveys cite");
      expect(plan).toContain("never run yourself as a subagent");
    }
  });

  it("both planner prompts send docs, the preferences file and past PRDs to helpers: Sonnet for lookups, Opus allowed", () => {
    for (const plan of [ok("plan", "T", "B-1"), ok("plan", "T", "--auto", "B-1")]) {
      const line = plan.split("\n").find((l) => l.startsWith("- **Research through helpers")) ?? "";
      expect(line).toContain("code, docs, the preferences file and past PRDs and plans alike");
      expect(line).toContain("only a quick lookup (one known file and line) stays inline");
      expect(line).toContain(
        'on Sonnet (`model: "sonnet"`; the Explore type where you have it) for lookups and surveys',
      );
      expect(line).toContain(
        'Opus (`model: "opus"`) is allowed for research whose answer rests on a long chain of reasoning',
      );
    }
  });

  it("both planner prompts land into a log outside the worktree and show only the Landed line", () => {
    for (const plan of [ok("plan", "T", "B-1"), ok("plan", "T", "--auto", "B-1")]) {
      expect(plan).toContain('land-plan-T.log" 2>&1');
      expect(plan).toContain("`grep '^Landed '");
      expect(plan).toContain("the whole log");
      const log = plan.match(/> "([^"]*land-plan-T\.log)" 2>&1/)?.[1] ?? "";
      expect(log).toBe("${TMPDIR:-/tmp}/land-plan-T.log");
      expect(log).not.toContain(".loops/plan-T/");
    }
  });

  it("both asking paragraphs send a question past a fresh Opus skeptic, then ask or file the decision", () => {
    for (const out of [ok("orchestrator", "T", "--auto"), ok("plan", "T", "--auto", "B-1")]) {
      expect(out).toContain("**A fresh skeptic reads every question first.**");
      expect(out).toContain("`pnpm prd prompt skeptic ask --evidence <file>`");
      expect(out).toContain('`model: "opus"`');
      expect(out).toContain("`pnpm prd skeptic record --kind ask --verdict <decide|ask>");
      expect(out).toContain('--option "<b>" --skeptic <id> --recommend <a> --defaults`');
      expect(out).toContain("`pnpm prd ask --decided --skeptic <id> --topic T");
      expect(out).toContain("with no PushNotification and no wait");
      expect(out).toContain("A `--waits` question is never decided");
      expect(out).toContain("a land `no` or a plan's non-`go` already counts");
    }
    // A terminal the user is watching gets no skeptic unless it files (on live), as an attended planner does.
    for (const out of [ok("orchestrator", "T"), ok("orchestrator", "T", "--resume")]) {
      expect(out.indexOf("**A fresh skeptic reads every question first.**")).toBeGreaterThan(
        out.indexOf("On `live` (the backlog session relays every question to the user)"),
      );
    }
  });

  it("both planner prompts cap a slice at about 4 files, one test file and one running topic's hot file", () => {
    for (const plan of [ok("plan", "T"), ok("plan", "T", "--auto")])
      expect(plan).toContain(
        "**a slice that would change more than about 4 files, need more than one test file (its fields line's `Check:` names the one, and no two slices in a wave share it), or touch another running topic's hot file** (`pnpm backlog prd list`), **is split into slices that each land on their own**",
      );
  });

  it("both planner prompts run one plan pass, a second only after redesign, your call as a card question (RISA-2207, RISA-2677)", () => {
    const fable = ["design-fable", "plan-skeptic-fable", "skeptic-fable"];
    for (const row of [
      undefined,
      "",
      "design",
      "design-fable",
      "plan-skeptic-fable",
      "code-skeptic-fable",
      "skeptic-fable",
    ]) {
      for (const flags of [[], ["--auto"]]) {
        const plan = row === undefined ? ok("plan", "T", ...flags) : planRow(row, ...flags);
        const bullet =
          plan.split("\n").find((l) => l.startsWith("- Then run the handbook's _The skeptic pass_")) ?? "";
        expect(bullet).toContain("**one pass**");
        expect(bullet).toContain("`pnpm prd prompt skeptic plan --topic T --evidence <file>`");
        expect(bullet).toContain(`model: "${fable.includes(row ?? "") ? "fable" : "opus"}"`);
        expect(bullet).toContain(
          "`pnpm prd skeptic record --kind plan --pass 1 --verdict go|findings|redesign",
        );
        // Pass 2 only after a redesign, narrowed by --earlier.
        const redesign = bullet.indexOf("On **redesign**");
        expect(redesign).toBeGreaterThan(0);
        expect(bullet.indexOf("--pass 2")).toBeGreaterThan(redesign);
        expect(bullet.indexOf("--earlier")).toBeGreaterThan(redesign);
        expect(bullet).toContain("`pnpm prd ask --card --waits --topic T");
        expect(bullet).toContain("--skeptic <that plan record's id>");
        expect(bullet).not.toContain("flags+=hold");
        expect(plan).not.toContain("second **send-back**");
        expect(plan).not.toContain("prompt skeptic design");
        // A replan still runs the pass.
        expect(plan).toContain("Run the skeptic pass as usual and land");
      }
    }
  });

  it("attended plan: files past the skeptic while a go-between is live, else one AskUserQuestion round", () => {
    const plan = ok("plan", "T", "B-1");
    const bullet =
      plan.split("\n").find((l) => l.startsWith("- **Decide, then report: no interview.**")) ?? "";
    const check = bullet.indexOf("**First run `pnpm prd asks --go-between`.**");
    const none = bullet.indexOf(
      "On `none`, ask in this tab: one AskUserQuestion round of at most four questions",
    );
    const live = bullet.indexOf(
      "On `live` (the backlog session relays every question to the user), use no AskUserQuestion:",
    );
    expect(check).toBeGreaterThan(0);
    expect(none).toBeGreaterThan(check);
    expect(live).toBeGreaterThan(none);
    const filed = bullet.slice(live);
    expect(filed).toContain("**A fresh skeptic reads every question first.**");
    expect(filed).toContain(
      '`pnpm prd ask --topic T --question "<text>" --option "<a>" --option "<b>" --skeptic <id> --recommend <a> --defaults` (or `--waits`, below)',
    );
    expect(filed).toContain("`pnpm prd ask --decided --skeptic <id> --topic T");
    expect(filed).toContain("send the PushNotification only for the push line it prints, if it printed one");
    expect(filed).toContain("`pnpm prd ask --wait <id>` in the background, with no `--timeout`");
    expect(filed).toContain("--blocks now|soon|no");
    expect(filed).toContain("**When `--wait` exits 76**");
    expect(filed).toContain("Land nothing before `--wait` prints an answer.");
    expect(filed.split("use no AskUserQuestion:")[1]).not.toContain("AskUserQuestion");
  });

  it("plan --auto: questions and the report through pnpm prd ask with a push, never AskUserQuestion", () => {
    for (const plan of [ok("plan", "T", "--auto", "B-1"), ok("plan", "T", "B-1", "--auto")]) {
      expect(plan).toContain('You are the planning agent for "T".');
      expect(plan).toContain("(B-1)");
      // The handbook's skeptic pass, quoted in the checklist bullet, names the attended path.
      expect(withoutChecklist(plan)).not.toContain("AskUserQuestion");
      expect(plan).not.toContain("--force");
      expect(plan).toContain('`pnpm prd ask --topic T --question "<text>"');
      expect(plan).toContain(
        "PushNotification tool yourself (a tool you call, not a command) with the push line, if it printed one",
      );
      expect(plan).toContain("`pnpm prd ask --wait <id>` in the background, with no `--timeout`");
      expect(plan).toContain("**Never put your own recommendation in place of an answer:**");
      // A planner's questions default like any other: --defaults with a recommendation, --waits for the never list.
      expect(plan).toContain("--recommend <a> --defaults` (or `--waits`, below)");
      expect(plan).toContain("Pass `--defaults` on it");
      expect(plan).toContain(
        "Pass `--waits` instead for the questions that never default: money (a paid service too), data loss or a change to existing data, a live deploy (staging or production), a destructive step (deleting unmerged work, a forced push), a new dependency (AGENTS.md: the user's approval), and compliance",
      );
      expect(plan).toContain("The tool, never you, puts the recommendation in place of an answer");
      expect(plan).not.toContain("wait for it however long it takes");
      // After the landing: the report, then rm, which ends the session (B-812).
      const land = plan.indexOf("`pnpm prd land plan/T -m");
      const report = plan.indexOf('`pnpm prd ask --topic T --report "<text>"`');
      const rm = plan.indexOf("`pnpm prd rm plan-T`");
      expect(land).toBeGreaterThan(0);
      expect(report).toBeGreaterThan(land);
      expect(rm).toBeGreaterThan(report);
      expect(plan).toContain("Then `pnpm prd rm plan-T`, your last step: run from this worktree");
      expect(plan).not.toContain("&& pnpm prd end`");
      expect(plan).toContain("`pnpm backlog prd set T flags+=hold`");
      expect(plan).not.toContain("flags=");
    }
    const r = prompt("plan", "T", "--resume");
    expect(r.code).toBe(1);
    expect(r.err).toContain("--auto");
  });

  it("a fixes orchestrator sets its row's hot files and leaves colliding fixes for later", () => {
    const text = ok("orchestrator", "fixes-ui");
    expect(text).toContain("`pnpm backlog prd set fixes-ui hot=<path prefixes>`");
    expect(text).toContain("Leave for a later wave any fix that would touch a running topic's hot files");
    expect(ok("orchestrator", "T")).not.toContain("hot=<path prefixes>");
  });

  it("backlog's hand-off paragraph asks nothing: the brief is the session's call, opening with _From the user_", () => {
    const text = ok("backlog", "--guide", "handoff");
    const bullet = text.split("\n").find((l) => l.startsWith('- **When the user says "hand off"**')) ?? "";
    expect(bullet).toContain("ask nothing: whether to write a brief is your call");
    expect(bullet).not.toContain("AskUserQuestion");
    expect(bullet).not.toContain("**A short brief** (recommended");
    expect(bullet).toContain("at most about 40 lines");
    expect(bullet).toContain("when you have work in hand or the user gave instructions with the hand-off");
    expect(bullet).toContain(
      "Open the brief with a `## From the user` heading when the user gave you any directives",
    );
    expect(bullet).toContain("each line a quote of the user, dated, never paraphrased");
    expect(bullet).toContain("drop a line the user has since overridden");
    expect(bullet).not.toContain("Directives");
    expect(bullet).toContain("`pnpm prd rotate --self --brief-path`");
    expect(bullet).toContain("`pnpm prd rotate --self --brief <that file>`");
    expect(bullet).toContain("for none, `pnpm prd rotate --self`");
  });

  it("a brief with _From the user_ has them carried out before any poll; a plain brief keeps the poll", () => {
    const plain = join(root, "plain-brief.md");
    const quoted = join(root, "quoted-brief.md");
    const legacy = join(root, "legacy-brief.md");
    writeFileSync(
      plain,
      "In hand: a fictional label tidy.\n\n## Next\n\n- Review the fictional export plan.\n",
    );
    writeFileSync(
      quoted,
      '## From the user\n\n- 2026-01-05: "File the fictional export bug, then write its PRD."\n\nIn hand: a fictional label tidy.\n',
    );
    // A brief written before the heading was renamed still counts.
    writeFileSync(
      legacy,
      "In hand: a fictional label tidy.\n\n## Directives\n\n- File the fictional export bug.\n",
    );
    const poll = /ask \*\*one\*\* AskUserQuestion, multi-select/;

    const withQuoted = ok("backlog", "--brief", quoted);
    expect(withQuoted).toContain('- 2026-01-05: "File the fictional export bug, then write its PRD."');
    // The header names the exception and still calls the rest context.
    expect(withQuoted).toContain(
      "It is context, not the user's word, except its _From the user_ lines, which quote the user.",
    );
    expect(withQuoted).toContain("**First, and nothing else:** run `pnpm prd asks --short`");
    expect(withQuoted).toContain(
      "Then, instead of the opening poll, carry out the brief's _From the user_ lines as your first task: they are the user's word, quoted.",
    );
    expect(withQuoted).toContain("Ask no poll of what this session is for.");
    expect(withQuoted).not.toMatch(poll);
    expect(withQuoted).not.toContain("Ask what this session is for first");
    expect(withQuoted.indexOf("`pnpm prd asks --short`")).toBeLessThan(
      withQuoted.indexOf("carry out the brief's _From the user_ lines"),
    );
    expect(withQuoted).not.toContain("_Directives_");

    const withLegacy = ok("backlog", "--brief", legacy);
    // The header names the heading the brief has.
    expect(withLegacy).toContain(
      "It is context, not the user's word, except its _Directives_ lines, which quote the user.",
    );
    expect(withLegacy).not.toContain("except its _From the user_ lines");
    const both = join(root, "both-brief.md");
    writeFileSync(both, '## From the user\n\n- "Fictional."\n\n## Directives\n\n- Fictional.\n');
    expect(ok("backlog", "--brief", both)).toContain(
      "except its _From the user_ or _Directives_ lines, which quote the user.",
    );
    expect(withLegacy).not.toMatch(poll);

    const plainText = ok("backlog", "--brief", plain);
    expect(plainText).toContain("It is context, not the user's word.");
    expect(plainText).not.toContain("except its _From the user_ lines");
    expect(plainText).toMatch(poll);
    expect(plainText).toContain("Ask what this session is for first");
    expect(plainText).not.toContain("_From the user_");
  });

  it("backlog has the request paragraph: a brief, the request, the name, and no tab of its own", () => {
    const text = ok("backlog", "--guide", "session");
    expect(text).toContain("- **When you request one**");
    // session-roles (RISA-2082): the kinds, and who opens each.
    expect(text).toContain("`pnpm prd session request researcher <name> [--brief <file>]`");
    expect(text).toContain("`pnpm prd session request task <name> --brief <file>`");
    expect(text).toContain("only on the user's ask for research");
    expect(text).toContain(
      "are the coordinator's to open while `pnpm prd coordinator` prints `coordinator: live`",
    );
    expect(text).toContain("Never a backlog session for a chore or for research.");
    expect(text).toContain("`pnpm prd session request backlog <name> --brief <file>`");
    expect(text).toContain("`backlog - <name>`");
    const request = text.split("\n").find((l) => l.startsWith("- **When you request one**")) ?? "";
    expect(request).toContain(
      "open it with a `## From the user` heading when the user gave directives for the task: each line a quote of the user, dated, never paraphrased",
    );
  });

  it("backlog relays a directive for a running topic to its orchestrator, quoted and dated", () => {
    const text = guideAll();
    const relay = text.split("\n").find((l) => l.startsWith("- **A directive for a running topic**")) ?? "";
    expect(relay).toMatch(/relay it to that orchestrator with `pnpm prd message \S+ --to prd-<topic>/);
    expect(relay).toContain("as a _From the user_ line: the user's words quoted, dated, never paraphrased");
    expect(relay).toContain("records them in its _Status_ as the user's word");
    expect(text).toContain("Never open a tab yourself");
    expect(text).toContain("`pnpm prd notices`");
  });

  it("backlog reads the open asks and the PRD registry, and leads with what waits on the user", () => {
    const text = ok("backlog", "--guide");
    expect(text).toContain("`pnpm prd asks --relay`");
    expect(text).not.toContain("`pnpm prd asks` (the full text)");
    expect(text).toContain("`pnpm backlog prd list`");
    expect(text).toContain("what waits on the user");
  });

  it("backlog leaves the lane moves to a live tender, and keeps them itself with none", () => {
    const withDispatcher = () => {
      const lock = join(loops, ".dispatch.lock");
      mkdirSync(loops, { recursive: true });
      writeFileSync(lock, `${process.pid}\n`);
      try {
        return guideAll();
      } finally {
        rmSync(lock);
      }
    };
    for (const text of [guideAll(), withDispatcher()]) {
      const lines = text.split("\n");
      const at = lines.findIndex((l) => l.startsWith("- **The tender**"));
      const rule = lines[at] ?? "";
      expect(rule).toContain(
        "while `pnpm prd tend`'s first line says `tender: live`, leave the lane moves to it",
      );
      expect(rule).toContain(
        "no nudges, close-out proposals, dispatcher restarts or priority moves of your own",
      );
      expect(rule).toContain("Read its reports in the catch-up");
      expect(rule).toContain("relay the stall questions it hands over like any other");
      expect(rule).toContain("With `tender: none`, keep the queues moving yourself");
      // Beside the run line, just after it.
      expect(lines[at - 1]).toMatch(/^- (\*\*The dispatcher is running|No dispatcher is running)/);
      // The catch-up: a live tender takes a stall first; with none, the lane actions as today.
      expect(text).toContain(
        'A "looks stuck" ask is a lane check, never stale noise: while a tender is live (its rule: `--guide run`), it handles it first; with none, read that PRD\'s last commit',
      );
      expect(text).toContain("propose closing it out (`pnpm prd rm <topic>`, sent to its session)");
      expect(text).toContain("check the dispatcher's dry run for topics passed over with no free slot");
    }
  });

  it("backlog asks one multi-select question first and loads the guide only after the picks", () => {
    const text = ok("backlog");
    expect(text).toContain("**First, and nothing else:** run `pnpm prd asks --short`");
    expect(text).toMatch(/ask \*\*one\*\* AskUserQuestion, multi-select/);
    expect(text).toContain("**Then collect for the picks only:** run `pnpm prd prompt backlog --guide`");
    expect(text).not.toContain("`pnpm backlog ingest`");
    expect(text).toContain("**Catch up**");
    expect(text).toContain("**Write a PRD**");
    expect(text).toContain("**Decide what to run next**");
    expect(text).toContain("**Triage a new issue or idea**");
    expect(ok("backlog", "--guide")).toContain("Never ask about a task they didn't pick");
  });

  // RISA-1321: the guide every start reads holds only the standing rules and the
  // catch-up's reads; each task's rules are its own part. A fragment of each rule the
  // old one-part guide held (7071 bytes on this fixture, no dispatcher) lands in
  // exactly one part.
  it("backlog's --guide is the catch-up and an index, under half its old size; each task's part holds its rules", () => {
    const OLD_GUIDE_BYTES = 7071;
    const core = ok("backlog", "--guide");
    expect(Buffer.byteLength(core)).toBeLessThan(OLD_GUIDE_BYTES / 2);
    const index = core.trimEnd().split("\n").at(-1) ?? "";
    expect(index).toMatch(/^- \*\*Each task's rules:\*\* .*`pnpm prd prompt backlog --guide <task>`/);
    for (const t of GUIDE_TASKS) {
      expect(index).toContain(`\`${t}\``);
      expect(ok("backlog", "--guide", t)).toMatch(/^# Backlog session guide: /);
    }
    const parts = [core, ...GUIDE_TASKS.map((t) => ok("backlog", "--guide", t))];
    const OLD_RULES = [
      // The catch-up's reads and overview, the triage, the helper and the question rules.
      "reading your handbook (`pnpm prd doc backlog`: the backlog, triage, and _Deciding what's next_) once a pick needs the backlog",
      "`pnpm prd messages` (the peers' messages), `pnpm backlog ingest`, `pnpm backlog list`",
      "the dispatcher: none is running, so nothing starts a topic unless the user does",
      "`pnpm backlog prd list` (the PRD registry: order, after, hot files, flags) and `git log` since the last landing",
      "**Catch up prints an overview** from what it collected, as three short parts",
      "open asks (in `--relay`'s order, each with its age) and any PRD on hold in the registry",
      "propose closing it out (`pnpm prd rm <topic>`, sent to its session)",
      "**Backlog:** nothing new or what ingest filed",
      "**Orchestrators:** each running PRD by what it does",
      "**To triage:** each item you triaged with the topic you proposed and why",
      "Triage every item of status `inbox`, whoever ingested it",
      "one that fits two takes the first that applies in that order, a tie-break for triage only",
      "Hand code and doc research (an answer for the user, a report to check) to a read-only Sonnet helper",
      "only a quick lookup (one known file and line) stays inline. Hand bulk reading (the full backlog, long plans and PRDs) and backlog chores to a haiku helper",
      "Never ask about a task they didn't pick, and don't add unrelated questions (tracker chores, untriaged items) to a poll: do routine chores and say so.",
      // A PRD.
      "ingest, the registry and the waiting items",
      "which topic (your recommendation first), then terminal or inline (below)",
      "- To plan a topic, first ask with AskUserQuestion:",
      // What to run.
      "`pnpm prd status`, the dispatcher and the registry",
      "start, queue or wait for each ready PRD",
      "- No dispatcher is running. To run a planned one",
      "- **The tender** (a session of its own, `tender`)",
      "- **The lanes** (how many PRDs run at once)",
      // A new issue.
      "ingest, and the list to check for a duplicate",
      "ask them to describe it, then file and triage it",
      // Hand off, another session, a directive.
      '- **When the user says "hand off"** (from the phone too), ask nothing',
      "Research worth keeping goes to `pnpm prd research`",
      "- **When you request one**",
      "It posts the outcome as a notice",
      "- **A directive for a running topic**",
      "Tell the user you passed it on.",
    ];
    for (const rule of OLD_RULES) expect(parts.filter((p) => p.includes(rule)).length, rule).toBe(1);
    // A task the guide doesn't have, or two, is refused.
    expect(prompt("backlog", "--guide", "bogus").err).toContain("--guide takes one of prd run issue");
    expect(prompt("backlog", "--guide", "prd", "run").code).not.toBe(0);
  });

  it("the backlog start reads the short status and the counted relay", () => {
    const core = ok("backlog", "--guide");
    expect(core).toContain("`pnpm prd status --short` (what's running)");
    expect(core).toContain("then a count of the reports, which `--relay --reports` reads)");
    expect(core).not.toMatch(/`pnpm prd status`/);
    expect(ok("backlog")).toContain("run `--guide handoff` or `--guide session`");
  });
});

describe("the go-between", () => {
  it("both backlog openings read asks --relay, ask whether the user is free, and relay by the rules", () => {
    const quoted = join(root, "relay-quoted-brief.md");
    writeFileSync(quoted, '## From the user\n\n- 2026-01-05: "File the fictional export bug."\n');
    for (const text of [ok("backlog"), ok("backlog", "--brief", quoted)]) {
      // The relay read comes right after the short line, before the poll or the brief's lines.
      expect(text).toContain("Then read `pnpm prd asks --relay` (the main backlog session only)");
      expect(text.indexOf("`pnpm prd asks --short`")).toBeLessThan(text.indexOf("`pnpm prd asks --relay`"));
      expect(text).toContain(
        "whether the user is free to answer them now: on yes, relay them at once; on no, at the next pause",
      );
      expect(text).toContain(
        "Keep one `pnpm prd asks --watch` running in the background (`run_in_background`)",
      );
      expect(text).toContain("start it again each time it exits");
      expect(text).toContain(
        "Relay each question verbatim in AskUserQuestion: its text, its options in their order, the recommendation marked (a card, or any long text a pick rests on, goes first in a message of its own, as the ask format says); a blocked-now one at once, the rest batched into your next poll.",
      );
      // Marked relayed as soon as it's shown, in any form, before the pick (RISA-1354).
      expect(text).toContain(
        "**Mark each question relayed as soon as you show it, in any form** (AskUserQuestion, a line of text, a digest), before the user picks: `pnpm prd asks --relayed <id>` (`--pushed` too when you pushed it); one you hold back rather than show at once is still pushed as `--relay` marks it, and marked relayed then. Record the user's pick with `pnpm prd answer <id> <option>`.",
      );
      expect(text).not.toContain("`pnpm prd answer <id> <option>`, then `pnpm prd asks --relayed <id>`");
      // The push rule and the console-mode line read as before.
      expect(text).toContain(
        "**Push only a question `--relay` marks push:** send the PushNotification with the push line it prints for it, then `pnpm prd asks --relayed <id> --pushed`; no other push.",
      );
      expect(text).toContain(
        "**Console mode:** while the user writes from the console (a message printed `from the user (console)`, until they type in this tab again), relay each open question as one line naming its id, in normal text, and mark it relayed (`pnpm prd asks --relayed <id>`); send no PushNotification for it.",
      );
      expect(text).toContain("**Push only a question `--relay` marks push:**");
      expect(text).toContain("`pnpm prd asks --relayed <id> --pushed`; no other push");
      expect(text).toContain("or an earlier answer already settles is a one-tap confirm naming that source");
      expect(text).toContain("**Never answer for the user:**");
      expect(text).toContain("a digest for your next pause, never pushed");
      // A stale report is re-checked against the live state; one moved past is dismissed, not passed on.
      const relay = text.split("\n").find((l) => l.startsWith("- **The go-between**")) ?? "";
      expect(relay).toContain(
        "Check a report `--relay --reports` marks stale against `pnpm prd status` and the registry (`pnpm backlog prd list`) before you pass it on: one the state has moved past, dismiss with `pnpm prd asks --done <id>` and don't pass on.",
      );
      // No messages watch: the coordinator reads the mailbox (RISA-1556).
      expect(text).not.toContain("Messages from peers");
      expect(text).not.toContain("messages --wait");
      expect(text).toContain(
        "- **The go-between** (the main backlog session only, never a `backlog - <name>` one)",
      );
    }
    // The coordinator's Asking bullet sends anything for the user through the backlog session (RISA-1747).
    expect(ok("coordinator")).toContain("never as text in this tab");
    // The start settles the undone messages (delivered ones too) before the watch (RISA-2198).
    {
      const text = ok("coordinator");
      const start = text.split("\n").find((l) => l.startsWith("- **The start:**")) ?? "";
      expect(start).toContain("`pnpm prd messages` (oldest first");
      expect(start).toContain("`pnpm prd messages --done <id>`");
      const last = text.trimEnd().split("\n").at(-1) ?? "";
      expect(last.indexOf("undone message")).toBeGreaterThan(-1);
      expect(last.indexOf("undone message")).toBeLessThan(last.indexOf("mailbox watch"));
      expect(text.indexOf("- **The start:**")).toBeLessThan(text.indexOf("messages --wait"));
    }
    // After a brief, the free-to-answer question is its own one AskUserQuestion, before the brief's lines.
    const brief = ok("backlog", "--brief", quoted);
    expect(brief).toContain("With questions open, first ask one AskUserQuestion: whether the user is free");
    expect(brief.indexOf("whether the user is free")).toBeLessThan(
      brief.indexOf("carry out the brief's _From the user_ lines"),
    );
    // The stale re-check is the go-between's alone: the guide carries no go-between rule.
    const guide = ok("backlog", "--guide");
    expect(guide).not.toContain("- **The go-between**");
    expect(guide).not.toContain("marks stale");
    expect(guide).not.toContain("asks --done");
    // Without one, it leads the opening poll.
    expect(ok("backlog")).toContain(
      "With questions open, that AskUserQuestion's first question asks whether the user is free",
    );
  });

  it("an --auto planner and a run-through orchestrator state --blocks and push on --wait's exit 76", () => {
    for (const text of [ok("plan", "T", "--auto", "B-1"), ok("orchestrator", "T", "--auto")]) {
      expect(text).toContain("**State how blocking each question is** with `--blocks now|soon|no`");
      expect(text).toContain(
        "**When `--wait` exits 76** (the backlog session hasn't relayed it in time), send the PushNotification line it printed, then run `--wait <id>` again as it says.",
      );
    }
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
