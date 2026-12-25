// The plan check (plan-check.ts): its budget and rules as functions, and `check-plan.mjs --plan`,
// which hands it the running topics, on throwaway repos with the sample project's config.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { nodeModulesCopy } from "../test-support/node-modules-copy.ts";
import { runAsync } from "../test-support/run-async.ts";
import { removeTemp, runGroup, tempDir } from "../test-support/test-temp.mjs";
import { buildFiles, changedFiles, planBudget, planRules, sliceWaves, workFiles } from "./plan-check.ts";

const CLI = join(import.meta.dirname, "../check-plan.mjs");

/**
 * A throwaway repo at ROOT/main whose sample registry runs beta (hot `web/hot/`, its
 * topic/ worktree) and sample (the plan's own topic), gamma not running; `--plan` reads
 * it with ENV (and from `cwd: main` for a plan in no checkout).
 * @param {string} root
 */
function hotRegistry(root) {
  const main = join(root, "main");
  const git = (/** @type {string[]} */ ...args) =>
    runGroup("git", ["-C", main, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
      encoding: "utf8",
    });
  mkdirSync(join(main, "work/plans"), { recursive: true });
  // The over-budget slice's files are the repo's: only tracked names count.
  mkdirSync(join(main, "web"));
  for (const i of [1, 2, 3, 4, 5]) writeFileSync(join(main, `web/g${i}.js`), "export {};\n");
  // The slices' Check files too: an untracked one is a warning (RISA-3641).
  for (const i of [1, 2, 3]) writeFileSync(join(main, `web/${i}.test.js`), "export {};\n");
  writeFileSync(
    join(main, "work/backlog.md"),
    `# Backlog\n\n## Topics\n\n| PRD | Flags | After | Hot files | Doc and notes |\n| --- | --- | --- | --- | --- |\n| \`beta\` | — | — | \`web/hot/\` | — |\n| \`gamma\` | — | — | \`web/b.js\` | — |\n| \`sample\` | — | — | \`web/\` | — |\n\n## Items\n`,
  );
  runGroup("git", ["init", "-q", "-b", "main", main]);
  git("add", ".");
  git("commit", "-q", "-m", "init");
  git("worktree", "add", "-q", "-b", "topic/beta", join(root, "beta"));
  git("worktree", "add", "-q", "-b", "topic/sample", join(root, "sample"));
  return { main, env: { ...process.env, RISA_CONFIG: SAMPLE_CONFIG } };
}
/** @type {{ root: string, main: string, env: NodeJS.ProcessEnv } | undefined} */
let registry;
/**
 * One hotRegistry the --plan cases share (they only read it; each writes its plan to a
 * folder of its own under ROOT), made on first use and removed after the file.
 */
const sharedRegistry = () => {
  if (registry) return registry;
  const root = tempDir("check-plan-registry-");
  registry = { root, ...hotRegistry(root) };
  return registry;
};
afterAll(() => {
  if (registry) removeTemp(registry.root);
});
/** A fictional plan: `slices` are the slice sections, `status` its Status table's rows. */
const budgetPlan = (/** @type {string} */ slices, status = "") =>
  `# Plan: sample\n\n## Status\n\n${status ? `| Slice | Wave | State | Merge |\n| --- | --- | --- | --- |\n${status}\n` : ""}\n${slices}`;
/** A sample slice; its model mark `model` (a Sonnet slice by default, RISA-2894). */
const slice = (
  /** @type {number} */ n,
  /** @type {string} */ fields,
  files = ["`web/a.js`"],
  model = " · Model: sonnet",
) =>
  `## Slice ${n}: sample\n\nStack: no · Reads: none · Tests: unit${fields}${model}\n\n**Build:** change ${files.join(", ")}.\n\n**Acceptance criteria:**\n\n- Unit test (\`web/z.test.js\`, \`web/y.js\`).\n`;

describe("planBudget", () => {
  const over = slice(
    1,
    " · Blocked by: none · Check: web/a.test.js",
    [1, 2, 3, 4, 5, 6].map((i) => `\`web/f${i}.js\``),
  );
  const noCheck = slice(2, " · Blocked by: none");
  const shareA = slice(3, " · Blocked by: none · Check: web/shared.test.js");
  const shareB = slice(4, " · Blocked by: none · Check: web/shared.test.js");
  const overPlan = budgetPlan([over, noCheck, shareA, shareB].join("\n"));

  it("warns once each on a 6-file slice, a slice with no Check, and a Check file shared in a wave", () => {
    const { warnings, wavesFrom } = planBudget(overPlan);
    expect(warnings).toEqual([
      { slice: 1, text: "Build changes 6 files (budget: about 4): split it" },
      { slice: 2, text: "no Check field (its one test file)" },
      { slice: 4, text: "shares its Check file web/shared.test.js with slice 3 in one wave" },
    ]);
    expect(wavesFrom).toContain("Blocked by");
  });

  it("counts a plain Build: paragraph's files, and flags a slice with none (RISA-4278)", () => {
    const plain = over.replace(/\*\*(Build[^*]*)\*\*/, "$1").replace(/\*\*(Acceptance[^*]*)\*\*/, "$1");
    expect(plain).not.toBe(over);
    expect(planBudget(budgetPlan(plain)).warnings).toEqual(planBudget(budgetPlan(over)).warnings);
    const none = budgetPlan(over.replace(/\*\*Build[^*]*\*\*/, "It changes"));
    expect(planRules(none)).toContainEqual({ slice: 1, text: expect.stringContaining("no **Build:**") });
  });

  it("reads a Build past a # line in its fenced block, and ends it at a real heading (RISA-5348)", () => {
    const text =
      "**Build:** run\n\n```\n# a comment\nrisa x\n```\n\nand edit `web/a.js`.\n\n### After\n\n`web/b.js`";
    expect(buildFiles(text)).toEqual(["web/a.js"]);
  });

  it("gives a plan within budget no warning", () => {
    const ok = budgetPlan(
      [1, 2].map((n) => slice(n, ` · Blocked by: none · Check: web/${n}.test.js`)).join("\n"),
    );
    expect(planBudget(ok).warnings).toEqual([]);
  });

  it("warns on a Check naming two test files", () => {
    const two = budgetPlan(slice(1, " · Blocked by: none · Check: web/a.test.js, web/b.test.js"));
    expect(planBudget(two).warnings).toEqual([{ slice: 1, text: "Check names 2 test files, not one" }]);
  });

  it("takes Check: none with Tests: none as no test file on purpose, and warns when Tests names a tier", () => {
    const docs = budgetPlan(
      slice(
        1,
        " · Blocked by: none · Check: none (docs: pnpm format:check, pnpm docs:budget, pnpm docs:headings)",
      ).replace("Tests: unit", "Tests: none"),
    );
    expect(planBudget(docs).warnings).toEqual([]);
    const bare = budgetPlan(
      slice(1, " · Blocked by: none · Check: none").replace("Tests: unit", "Tests: none"),
    );
    expect(planBudget(bare).warnings).toEqual([]);
    const tested = budgetPlan(slice(1, " · Blocked by: none · Check: none (docs only)"));
    expect(planBudget(tested).warnings).toEqual([{ slice: 1, text: "Check names 0 test files, not one" }]);
  });

  it("warns on a prose Check, in place of its file count and tracked-path lines, and lets files, commands and none through (RISA-2154)", () => {
    const proseText = "Check is prose, neither test files nor a command: name the test file (or Check: none)";
    const prose = budgetPlan(
      slice(1, " · Blocked by: none · Check: the land and check-tooling test files you touch"),
    );
    const tracked = new Set(["web/a.js"]);
    expect(planBudget(prose).warnings).toEqual([{ slice: 1, text: proseText }]);
    expect(planBudget(prose, { tracked }).warnings).toEqual([{ slice: 1, text: proseText }]);
    const clean = (/** @type {string} */ check, tests = "unit") =>
      planBudget(
        budgetPlan(
          slice(1, ` · Blocked by: none · Check: ${check}`).replace("Tests: unit", `Tests: ${tests}`),
        ),
      ).warnings.filter((w) => w.text === proseText);
    expect(clean("none (docs only)", "none")).toEqual([]);
    expect(clean("web/a.test.js -t name")).toEqual([]);
    expect(clean("`pnpm x && (pnpm y)`")).toEqual([]);
    expect(clean("web/a.test.js")).toEqual([]);
    for (const check of ["risa types link --check", "pytest -q", "go test ./...", "cargo test"]) {
      expect(clean(check)).toEqual([]);
    }
  });

  it("reads waves from Blocked by, then the Status table, then the slices after the last merged one", () => {
    // Blocked by: slice 4 waits for 3, so they never run at once.
    const chained = budgetPlan([shareA, shareB.replace("Blocked by: none", "Blocked by: 3")].join("\n"));
    expect(planBudget(chained).warnings).toEqual([]);
    // No Blocked by: the Status table's Wave column.
    const [a, b] = [shareA, shareB].map((s) => s.replace(" · Blocked by: none", ""));
    const apart = budgetPlan([a, b].join("\n"), "| 3 | 1 | | |\n| 4 | 2 | | |");
    expect(planBudget(apart)).toEqual({
      warnings: [],
      errors: [],
      wavesFrom: "waves from the Status table's Wave column",
    });
    const together = budgetPlan([a, b].join("\n"), "| 3 | 2 | | |\n| 4 | 2 | | |");
    expect(planBudget(together).warnings).toHaveLength(1);
    // Neither: the slices after the last merged one (slice 2, by its SHA) are one wave.
    const unread = budgetPlan(
      [noCheck, a, b].join("\n"),
      "| 2 | | landed | abc1234 |\n| 3 | | | |\n| 4 | | | |",
    );
    const r = planBudget(unread);
    expect(r.wavesFrom).toBe("one wave: the slices after the last merged one (2)");
    expect(r.warnings.map((w) => w.slice)).toEqual([4]);
  });

  it("skips merged slices, and those a Status table no longer lists (trimmed: landed)", () => {
    const plan = budgetPlan(
      [noCheck, slice(5, " · Blocked by: none · Check: web/5.test.js")].join("\n"),
      "| 5 | 1 | | |",
    );
    expect(planBudget(plan).warnings).toEqual([]);
    expect(planBudget(budgetPlan(noCheck), { merged: new Set([2]) }).warnings).toEqual([]);
  });

  it("reports an unknown Model as an error naming the slice and the allowed models", () => {
    const fields = (/** @type {string} */ model) =>
      budgetPlan(
        [
          slice(1, ` · Blocked by: none · Check: web/1.test.js${model}`),
          slice(2, " · Blocked by: none · Check: web/2.test.js"),
        ].join("\n"),
      );
    const bad = planBudget(fields(" · Model: haiku"));
    expect(bad.errors).toHaveLength(1);
    expect(bad.errors[0].slice).toBe(1);
    expect(bad.errors[0].text).toMatch(/opus/);
    expect(bad.errors[0].text).toMatch(/sonnet/);
    expect(bad.errors[0].text).toContain('"haiku"');
    expect(bad.warnings).toEqual([]);
    expect(planBudget(fields(" · Model: sonnet")).errors).toEqual([]);
    expect(planBudget(fields("")).errors).toEqual([]);
    // --plan's error line for it: the draft case's run ("--plan on a draft in no checkout").
    // A Model sonnet plan's exit 0 is planBudget's no errors above and --plan's clean plan.
  });

  it("counts only the Build paragraph's distinct files", () => {
    expect(
      buildFiles(
        "**Build:** `a.mjs`, `a.mjs`, `fnName`, `b/c.sh`.\nmore `d.md`\n\n**Acceptance criteria:** `e.mjs`",
      ),
    ).toEqual(["a.mjs", "b/c.sh", "d.md"]);
    expect(buildFiles("**What to build:** `x.ts`")).toEqual(["x.ts"]);
  });

  it("counts only the files the Build changes, not those it names as read or imported (RISA-1386)", () => {
    const build = (/** @type {string} */ text) => `**Build:** ${text}\n\n**Acceptance criteria:** \`e.mjs\``;
    expect(
      changedFiles(
        build("Edit `web/a.js` and `web/b.js`; `web/a.js` imports `web/c.js`, `web/d.js` and `web/e.js`."),
      ),
    ).toEqual(["web/a.js", "web/b.js"]);
    expect(changedFiles(build("Read `web/x.js` for the format. Edit `web/y.js`."))).toEqual(["web/y.js"]);
    expect(changedFiles(build("Add `web/n.js`, which reads `web/r.js`."))).toEqual(["web/n.js", "web/r.js"]);
    expect(changedFiles(build("Edit `web/a.js` and leave `web/b/` alone."))).toEqual(["web/a.js"]);

    const imports = [3, 4, 5, 6, 7, 8, 9, 10].map((i) => `\`web/f${i}.js\``).join(", ");
    const wide = budgetPlan(
      `## Slice 1: sample\n\nStack: no · Reads: none · Tests: unit · Blocked by: none · Check: web/1.test.js\n\n**Build:** change \`web/f1.js\` and \`web/f2.js\`. It imports ${imports}.\n\n**Acceptance criteria:**\n\n- Unit test.\n`,
    );
    expect(planBudget(wide).warnings).toEqual([]);
  });

  it("counts a file a change clause only cites, in a parenthetical or as not changed, as no change (RISA-1452)", () => {
    const build = (/** @type {string} */ text) => `**Build:** ${text}\n\n**Acceptance criteria:** \`e.mjs\``;
    // A parenthetical source.
    expect(
      changedFiles(
        build("In `web/a.js`: new `held(facts)`, true when `live(facts)` (imported from `web/live.js`) is."),
      ),
    ).toEqual(["web/a.js"]);
    expect(
      changedFiles(
        build("Update `web/a.js` to create one message (`web/msg.js` `create` on `own`, from the sample)."),
      ),
    ).toEqual(["web/a.js"]);
    expect(changedFiles(build("`web/a.js` gains a call to `create` on `own` (`web/msg.js`)."))).toEqual([
      "web/a.js",
    ]);
    expect(
      changedFiles(
        build("`web/a.js` gains a sender with the names the command's `send` uses (`web/send.js`)."),
      ),
    ).toEqual(["web/a.js"]);
    // A parenthetical naming the file a change word governs still counts.
    expect(changedFiles(build("Update the dispatcher (`web/d.js`) and `web/a.js`."))).toEqual([
      "web/d.js",
      "web/a.js",
    ]);
    expect(changedFiles(build("`web/a.js` gains `f` (new, in `web/f.js`)."))).toEqual([
      "web/a.js",
      "web/f.js",
    ]);
    // A keep-out pointing back at a file named earlier.
    expect(
      changedFiles(
        build(
          "`web/a.js` gains a default, so the dispatcher (`web/d.js`) takes it: the dispatcher is not changed.",
        ),
      ),
    ).toEqual(["web/a.js"]);
    expect(changedFiles(build("Update `web/a.js`; the dispatcher (`web/d.js`) is not changed."))).toEqual([
      "web/a.js",
    ]);
    expect(changedFiles(build("Update `web/a.js`, which `web/d.js` calls; leave that file alone."))).toEqual([
      "web/a.js",
    ]);
    expect(changedFiles(build("Update `web/a.js`; `web/b.js` stays unchanged."))).toEqual(["web/a.js"]);
    // A name that isn't a file kept out takes no file with it.
    expect(changedFiles(build("Update `web/a.js`. `handToUser` is not changed."))).toEqual(["web/a.js"]);
  });

  it("keeps a slice changing four files and citing more within budget, and flags one changing five (RISA-1452)", () => {
    const plan = (/** @type {string} */ build) =>
      budgetPlan(
        `## Slice 1: sample\n\nStack: no · Reads: none · Tests: unit · Blocked by: none · Check: web/1.test.js\n\n**Build:** ${build}\n\n**Acceptance criteria:**\n\n- Unit test.\n`,
      );
    // The shapes of agent-roles-tender's slices 1 and 5 (report m278): two changed, the rest cited.
    const askShape = [
      "In `web/asks.js`: new `heldFor(ask, facts)`, true when `live(facts)` (imported from `web/live.js`) holds;",
      "`relayPlan` takes a `min` option (so the dispatcher (`web/dispatch.js`) takes the default: the dispatcher is not changed).",
      "In `web/ask.js`: when handed, it creates one message in the own mailbox (`web/messages.js` `create` on `own`, with the names the command's `send` uses (`web/message.js`)).",
    ].join(" ");
    expect(changedFiles(plan(askShape))).toEqual(["web/asks.js", "web/ask.js"]);
    const tendShape = [
      "In `web/tend.js`: `gather` sets `reports` to the messages (`web/messages.js` `list` on `own`);",
      "it gains a wait like the coordinator's (see `web/coordinator.sh`), and keeps the clock `web/prompt.test.js` pins: leave that file alone.",
      "Update `web/tend.test.js`.",
    ].join(" ");
    expect(changedFiles(plan(tendShape))).toEqual(["web/tend.js", "web/tend.test.js"]);

    const four = "Update `web/f1.js`, `web/f2.js`, `web/f3.js` and `web/f4.js`";
    const cites = " (imported from `web/c1.js`); `web/f1.js` calls `make` on `own` (`web/c2.js`).";
    expect(changedFiles(plan(four + cites))).toHaveLength(4);
    expect(planBudget(plan(four + cites)).warnings).toEqual([]);
    expect(planBudget(plan(`${four} and \`web/f5.js\`${cites}`)).warnings).toEqual([
      { slice: 1, text: "Build changes 5 files (budget: about 4): split it" },
    ]);
  });

  it("counts only names that are repo files the slice can change (RISA-1452, RISA-1770)", () => {
    const build = (/** @type {string} */ text) => `**Build:** ${text}\n\n**Acceptance criteria:** \`e.mjs\``;
    // Never a file, with no tree.
    expect(
      changedFiles(
        build("Edit `loops/a.mjs`; skip `*.scratch.test.mjs`, `~/.risa/machine.json` and `/etc/x.conf`."),
      ),
    ).toEqual(["loops/a.mjs"]);
    // The tree decides.
    const tracked = new Set(["loops/a.mjs", "vitest.config.mjs"]);
    expect(
      changedFiles(
        build(
          "Edit `loops/a.mjs` and `vitest.config.mjs` to call `lib.sh`, and fail as `loops/land.sh` does.",
        ),
        {
          tracked,
        },
      ),
    ).toEqual(["loops/a.mjs", "vitest.config.mjs"]);
    expect(changedFiles(build("Edit `loops/a.mjs` to source `lib.sh`."))).toEqual(["loops/a.mjs", "lib.sh"]);
    expect(changedFiles(build("Edit `loops/a.mjs` to source `lib.sh`."), { tracked })).toEqual([
      "loops/a.mjs",
    ]);
    expect(changedFiles(build("Edit `loops/a.mjs` and a new `loops/b.mjs`."), { tracked })).toEqual([
      "loops/a.mjs",
      "loops/b.mjs",
    ]);
    // Relative-clause citations.
    expect(changedFiles(build("Edit `loops/a.mjs`, which `loops/c.sh` sources."))).toEqual(["loops/a.mjs"]);
    expect(changedFiles(build("Edit `loops/a.mjs`; `loops/p.test.mjs` already covers it."))).toEqual([
      "loops/a.mjs",
    ]);
  });

  // A prose Check (RISA-2154) is one more of planBudget's warnings ("warns on a prose Check"):
  // this case prints them all.
  it("--plan prints a line per budget warning and how it read the waves, and exits 1; running topics it can't read are one more, named why (RISA-2853)", async () => {
    const dir = tempDir("check-plan-budget-");
    try {
      const file = join(dir, "sample-plan.md");
      writeFileSync(file, overPlan);
      const [r, none] = await Promise.all([
        runAsync("node", [CLI, "--plan", file], { cwd: dir }),
        runAsync("node", [CLI, "--plan", join(dir, "none.md")]),
      ]);
      expect(r.status).toBe(1);
      // Outside a checkout (the plan's and the caller's) the repo's files and the running
      // topics can't be read: a note each, the unread hot files one more to fix.
      const lines = r.stderr.trim().split("\n");
      expect(lines[0]).toMatch(/^note: the budget counted every named file/);
      expect(lines[1]).toMatch(/^note: the running topics' hot files weren't checked/);
      // Why they weren't (RISA-2853): named, no stack; the note is one of the 4 to fix, so a
      // plan clean but for it never says plan ok.
      expect(lines[1]).toContain("not a git repository");
      expect(r.stderr).not.toContain("node:internal");
      expect(lines.slice(2)).toEqual([
        "slice 1: Build changes 6 files (budget: about 4): split it",
        "slice 2: no Check field (its one test file)",
        "slice 4: shares its Check file web/shared.test.js with slice 3 in one wave",
      ]);
      expect(r.stdout).toBe("4 to fix; waves from the slices' Blocked by chains\n");
      expect(none.status).toBe(2);
    } finally {
      removeTemp(dir);
    }
  });
});

describe("planRules and --plan before the skeptic", () => {
  const running = [{ topic: "beta", hot: ["web/hot/", "web/x"] }];
  const noBlock = slice(1, " · Check: web/1.test.js");
  const hot = slice(2, " · Blocked by: none · Check: web/2.test.js", ["`web/hot/h.js`", "`web/b.js`"]);
  const over = slice(
    3,
    " · Blocked by: none · Check: web/3.test.js",
    [1, 2, 3, 4, 5].map((i) => `\`web/g${i}.js\``),
  );
  const clean = slice(4, " · Blocked by: 3 · Check: web/4.test.js", ["`web/xy.js`"]);

  it("flags a slice with no Blocked by and one naming a running topic's hot file", () => {
    expect(planRules(budgetPlan([noBlock, hot, over, clean].join("\n")), { running })).toEqual([
      { slice: 1, text: "no Blocked by field (`Blocked by: none` when it waits for nothing)" },
      {
        slice: 2,
        text: "names web/hot/h.js, under beta's hot files (web/hot/): wait for a later wave, or, when this topic starts only after beta, give its row after=beta and check again",
      },
      // A hot entry is a path prefix: web/x covers web/xy.js.
      {
        slice: 4,
        text: "names web/xy.js, under beta's hot files (web/x): wait for a later wave, or, when this topic starts only after beta, give its row after=beta and check again",
      },
    ]);
    expect(planRules(budgetPlan(clean), { running: [] })).toEqual([]);
  });

  it("doesn't count a hot file named only in a sentence keeping the slice out of it", () => {
    const docsHot = [{ topic: "usage-aware-drain", hot: ["loops/docs"] }];
    // fixes-perf's slice 3, its Build's last sentence as the plan has it.
    const keepOut = slice(1, " · Blocked by: none · Check: web/1.test.js", [
      "`loops/check-plan.mjs`",
    ]).replace(
      "change `loops/check-plan.mjs`.",
      "change `loops/check-plan.mjs`. Leave `loops/docs/` alone (usage-aware-drain's hot files): the prompt carries the new step; say in the hand-off which line of `loops/docs/planner.md` should follow later.",
    );
    expect(planRules(budgetPlan(keepOut), { running: docsHot })).toEqual([]);
    for (const words of ["Don't touch", "Stay out of", "keep out of", "It's OFF-LIMITS:"])
      expect(
        planRules(budgetPlan(keepOut.replace("Leave `loops/docs/` alone", `${words} \`loops/docs/\``)), {
          running: docsHot,
        }),
      ).toEqual([]);
    // A plain mention in the Build still counts.
    const plain = slice(1, " · Blocked by: none · Check: web/1.test.js", ["`loops/docs/planner.md`"]);
    expect(planRules(budgetPlan(plain), { running: docsHot })).toEqual([
      {
        slice: 1,
        text: "names loops/docs/planner.md, under usage-aware-drain's hot files (loops/docs): wait for a later wave, or, when this topic starts only after usage-aware-drain, give its row after=usage-aware-drain and check again",
      },
    ]);
    expect(planRules(budgetPlan(noBlock), { merged: new Set([1]) })).toEqual([]);
  });

  it("flags a `vitest -u <file>` command with the right form, and passes the file-first and --update forms (RISA-2844)", () => {
    const runs = (/** @type {string} */ cmd) =>
      budgetPlan(
        slice(1, " · Blocked by: none · Check: web/1.test.js").replace(
          "**Acceptance criteria:**",
          `Refresh its record with \`${cmd}\`.\n\n**Acceptance criteria:**`,
        ),
      );
    expect(planRules(runs("pnpm exec vitest run -u web/1.test.js"))).toEqual([
      {
        slice: 1,
        text: "runs `vitest … -u web/1.test.js`: Vitest reads web/1.test.js as -u's value and updates the whole suite; write `vitest run web/1.test.js --update` (or the file before -u)",
      },
    ]);
    for (const ok of [
      "pnpm exec vitest run web/1.test.js -u",
      "pnpm exec vitest run --update web/1.test.js",
      "pnpm exec vitest run -u --project unit web/1.test.js",
      "vitest run -u <file>",
      "vitest run a.test.js -u && git diff",
      "vitest run a.test.js -u; echo",
      "vitest run a.test.js -u || echo -u x",
    ])
      expect(planRules(runs(ok))).toEqual([]);
  });

  it("refuses an unmarked slice and an Opus one without its proof, and keeps a proved one (RISA-2894)", () => {
    const marked = (/** @type {number} */ n, /** @type {string} */ model) =>
      slice(n, " · Blocked by: none · Check: web/" + n + ".test.js", ["`web/a.js`"], model);
    const plan = budgetPlan(
      [
        marked(1, ""),
        marked(2, " · Model: opus"),
        marked(3, " · Model: opus").replace("Model: opus\n", "Model: opus\nOpus because: it feels big\n"),
        marked(4, " · Model: opus").replace(
          "Model: opus\n",
          "Model: opus\nOpus because: 2, 4: touches `loops/land.mjs`, landing and merges\n",
        ),
        marked(5, " · Model: sonnet"),
        marked(6, " · Model: haiku"),
      ].join("\n"),
    );
    const texts = planRules(plan).map((r) => `${r.slice}: ${r.text.split(" (")[0]}`);
    expect(texts).toEqual([
      "1: no Model field",
      "2: Model: opus with no `Opus because: <test number>: <evidence>`",
      "3: its `Opus because:` line names no test number and evidence: write `Opus because: <test number>: <evidence>`",
    ]);
    // Only --plan's rules carry it: planBudget (anchors, on running plans) doesn't.
    expect(planBudget(plan).errors).toEqual([
      { slice: 6, text: 'Model must be opus or sonnet, not "haiku"' },
    ]);
  });

  it("gives a standing topic's clash the wave rule, not an After that never closes (RISA-1737)", () => {
    const plan = budgetPlan(hot);
    const [standing] = planRules(plan, { running: [{ ...running[0], standing: true }] });
    expect(standing.slice).toBe(2);
    expect(standing.text).not.toContain("after=");
    expect(standing.text).toContain("in a wave no beta slice edits that file");
    expect(planRules(plan, { running: [{ ...running[0], standing: false }] })[0].text).toContain(
      "after=beta",
    );
  });

  it("drops only the keep-out clause's files, not the rest of its sentence (RISA-1136)", () => {
    const build = (/** @type {string} */ text) =>
      `## Slice 1: x\n\n**Build:** ${text}\n\n**Acceptance criteria:**\n\n- y\n`;
    expect(workFiles(build("Edit `a.mjs` and leave `b/` alone."))).toEqual(["a.mjs"]);
    expect(workFiles(build("Leave `b/` alone, then edit `a.mjs`."))).toEqual(["a.mjs"]);
    expect(workFiles(build("Edit `a.mjs` but don't touch `b/` or `c.mjs`."))).toEqual(["a.mjs"]);
    // A sentence that only keeps out still drops its files, a list's "and" included.
    expect(workFiles(build("Leave `b/` and `c.mjs` alone."))).toEqual([]);
    expect(workFiles(build("Leave the docs and `b/` alone: `c.mjs` follows later."))).toEqual([]);
    expect(workFiles(build("Stay out of `b/`. Edit `a.mjs`."))).toEqual(["a.mjs"]);
  });

  // Never it.concurrent: nodeModulesCopy's temp dir goes with the test the global
  // onTestFinished picks, which may be the other one, while the door still reads it.
  it("--plan reads the running topics as prd list does: a line each and exit 1, the same through its door under node_modules, where Node strips no types; a clean plan exits 0", async () => {
    // beta runs, gamma doesn't, and sample (the plan's own topic) is never its own blocker.
    const { main, env } = sharedRegistry();
    const file = join(main, "work/plans/sample-plan.md");
    // The clean plan in a folder of its own, its name the same: all three runs go at once.
    const cleanFile = join(main, "work/plans/clean/sample-plan.md");
    mkdirSync(dirname(cleanFile), { recursive: true });
    const run = (script = CLI, plan = file) => runAsync("node", [script, "--plan", plan], { env });

    writeFileSync(file, budgetPlan([noBlock, hot, over].join("\n")));
    writeFileSync(cleanFile, budgetPlan(slice(1, " · Blocked by: none · Check: web/1.test.js")));
    const copy = nodeModulesCopy(["loops/check-plan.mjs", "loops/commands/backlog-front.ts"]);
    const [r, door, clean] = await Promise.all([
      run(),
      run(join(copy, "loops/check-plan.mjs")),
      run(CLI, cleanFile),
    ]);
    expect(r.status).toBe(1);
    expect(r.stderr.trim().split("\n")).toEqual([
      "slice 1: no Blocked by field (`Blocked by: none` when it waits for nothing)",
      "slice 2: names web/hot/h.js, under beta's hot files (web/hot/): wait for a later wave, or, when this topic starts only after beta, give its row after=beta and check again",
      "slice 3: Build changes 5 files (budget: about 4): split it",
    ]);
    expect(r.stdout).toBe("3 to fix; one wave: the slices after the last merged one (none merged)\n");
    expect(door).toEqual(r);

    expect(clean).toMatchObject({
      status: 0,
      stderr: "",
      stdout: "plan ok; waves from the slices' Blocked by chains\n",
    });
  });

  // One run: its slice 1's unknown Model is an error line naming the allowed models
  // (planBudget's "reports an unknown Model …").
  it("--plan on a draft in no checkout reads the running topics from its caller's (RISA-2853, RISA-3292), and names an unknown Model as an error", async () => {
    const { root, main, env } = sharedRegistry();
    const file = join(root, "drafts", "sample-plan.md");
    mkdirSync(dirname(file), { recursive: true });
    const haiku = slice(1, " · Blocked by: none · Check: web/1.test.js", undefined, " · Model: haiku");
    writeFileSync(file, budgetPlan([haiku, hot].join("\n")));
    const r = await runAsync("node", [CLI, "--plan", file], { cwd: main, env });
    expect(r.stderr).not.toContain("weren't checked");
    expect(r.stderr).toContain("slice 2: names web/hot/h.js, under beta's hot files (web/hot/)");
    expect(r.stderr).toMatch(/^error: slice 1: .*opus.*sonnet.*"haiku"/m);
    expect(r.status).toBe(1);
  });
});

describe("sliceWaves on Blocked by chains", () => {
  /** @param {[number, number[]][]} rows */
  const slices = (rows) => rows.map(([n, blockedBy]) => ({ n, blockedBy, given: ["blocked by"] }));
  const waves = (/** @type {[number, number[]][]} */ rows, merged = new Set()) =>
    Object.fromEntries(sliceWaves("", slices(rows), merged).waves);

  it("gives a wide 20-wave plan, each slice blocked by the whole wave before, its waves (RISA-1224)", () => {
    /** @type {[number, number[]][]} */
    const rows = [];
    const width = 4;
    for (let w = 0; w < 20; w++)
      for (let i = 0; i < width; i++)
        rows.push([
          w * width + i + 1,
          w ? Array.from({ length: width }, (_, j) => (w - 1) * width + j + 1) : [],
        ]);
    const got = waves(rows);
    for (const [n] of rows) expect(got[n]).toBe(String(Math.floor((n - 1) / width) + 1));
  });

  it("keeps today's waves: merged blockers drop out, the longest chain counts", () => {
    expect(
      waves(
        [
          [2, [1]],
          [3, [2]],
          [4, [2, 3]],
          [5, []],
        ],
        new Set([1]),
      ),
    ).toEqual({
      2: "1",
      3: "2",
      4: "3",
      5: "1",
    });
  });

  it("ends on a Blocked by cycle and counts it as before", () => {
    expect(
      waves([
        [1, [2]],
        [2, [1]],
        [3, [2]],
        [4, [3]],
      ]),
    ).toEqual({ 1: "3", 2: "3", 3: "4", 4: "5" });
  });
});

describe("--plan's Check file rules (RISA-3641, RISA-3654)", () => {
  it("warns on a Check file the repo doesn't track, naming the tracked one of its name", () => {
    const tracked = new Set(["web/a.js", "web/land.test.js", "web/b.test.js"]);
    const plan = budgetPlan(
      [
        slice(1, " · Blocked by: none · Check: web/sub/land.test.js"),
        slice(2, " · Blocked by: none · Check: web/gone.test.js"),
        slice(3, " · Blocked by: none · Check: web/n1.test.js (new)"),
        slice(4, " · Blocked by: none · Check: web/n2.test.js", ["`web/a.js`; adds `web/n2.test.js`"]),
        slice(5, " · Blocked by: none · Check: web/b.test.js"),
        slice(6, " · Blocked by: none · Repo: side · Check: web/side.test.js"),
      ].join("\n"),
    );
    const untracked = (/** @type {{ text: string }[]} */ ws) =>
      ws.filter((w) => w.text.includes("doesn't track"));
    const got = untracked(planBudget(plan, { tracked }).warnings);
    expect(got.map((w) => w.slice)).toEqual([1, 2]);
    expect(got[0].text).toContain("web/sub/land.test.js");
    expect(got[0].text).toContain("(web/land.test.js does)");
    expect(got[1].text).not.toContain(" does)");
    expect(untracked(planBudget(plan).warnings)).toEqual([]);
  });

  it("warns when two slices of one wave both create the same new file (RISA-3722)", () => {
    const tracked = new Set(["web/a.js", "web/1.test.js", "web/2.test.js"]);
    const two = (
      /** @type {string[]} */ a,
      /** @type {string[]} */ b,
      blocked = "none",
      checks = ["web/1.test.js", "web/2.test.js"],
    ) =>
      budgetPlan(
        [
          slice(1, ` · Blocked by: none · Check: ${checks[0]}`, a),
          slice(2, ` · Blocked by: ${blocked} · Check: ${checks[1]}`, b),
        ].join("\n"),
      );
    const creates = (/** @type {string} */ plan, opts = { tracked }) =>
      planBudget(plan, opts).warnings.filter((w) => w.text.startsWith("creates "));
    const adds = ["`web/a.js`; adds `loops/x/new-mod.ts`"];
    const got = creates(two(adds, adds));
    expect(got).toHaveLength(1);
    expect(got[0].slice).toBe(2);
    expect(got[0].text).toMatch(/^creates loops\/x\/new-mod\.ts, which slice 1 also creates/);
    // A later wave, a tracked file edited, or two different new files: no line.
    expect(creates(two(adds, adds, "1"))).toEqual([]);
    expect(creates(two(["`web/a.js`"], ["`web/a.js`"]))).toEqual([]);
    expect(creates(two(adds, ["`web/a.js`; adds `loops/x/other.ts`"]))).toEqual([]);
    // A Check file marked (new) in both: the new-file line beside the shared-Check one.
    const both = two(["`web/a.js`"], ["`web/a.js`"], "none", ["web/n.test.js (new)", "web/n.test.js (new)"]);
    expect(creates(both).map((w) => [w.slice, w.text.split(",")[0]])).toEqual([[2, "creates web/n.test.js"]]);
    expect(planBudget(both, { tracked }).warnings.some((w) => w.text.startsWith("shares its Check"))).toBe(
      true,
    );
    // Without tracked, no new-file line.
    expect(creates(two(adds, adds), {})).toEqual([]);
  });

  it("flags a Check file under a running topic's hot files, whatever the model, once per file", () => {
    const running = [{ topic: "beta", hot: ["web/hot/"] }];
    const hotLines = (/** @type {string} */ s, run = running) =>
      planRules(budgetPlan(s), { running: run }).filter((r) => r.text.includes("hot files"));
    const fields = " · Blocked by: none · Check: web/hot/h.test.js";
    const sonnet = slice(1, fields);
    const opus = slice(
      1,
      fields,
      undefined,
      " · Model: opus\nOpus because: 2: it touches `web/hot/h.test.js`",
    );
    expect(hotLines(sonnet).map((r) => r.text.split(",")[0])).toEqual(["names web/hot/h.test.js"]);
    expect(hotLines(opus)).toHaveLength(1);
    expect(hotLines(slice(1, fields, ["`web/hot/h.test.js`"]))).toHaveLength(1);
    expect(hotLines(sonnet, [])).toEqual([]);
  });
});
