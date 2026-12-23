import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { boundNamed, cappedImporters, importerTests } from "./importer-tests.ts";
import { runGroup, testTempDir } from "./test-support/test-temp.mjs";

const CLI = join(import.meta.dirname, "importer-tests.ts");

const TESTS = [
  { file: "loops/dispatch.test.mjs", text: 'import { tick } from "./dispatch.mjs";\n' },
  { file: "loops/dispatch/tick.test.mjs", text: 'import { tick } from "./tick.ts";\n' },
  { file: "loops/x.test.mjs", text: 'import { x } from "./x.mjs";\n' },
  { file: "loops/y.test.mjs", text: 'import { y } from "../loops.mjs";\n' },
  { file: "loops/dispatch/x.test.mjs", text: 'import { z } from "./z.ts";\n' },
];

describe("importerTests", () => {
  it("takes a change in a folder as a change to the module named like the folder", () => {
    expect(importerTests(["loops/dispatch/tick.ts"], TESTS)).toEqual([
      "loops/dispatch.test.mjs",
      "loops/dispatch/tick.test.mjs",
    ]);
  });

  it("gives a changed test nothing by the folder rule", () => {
    expect(importerTests(["loops/dispatch/x.test.mjs"], TESTS)).toEqual([]);
  });

  it("reads no folder rule for a file one folder down", () => {
    expect(importerTests(["loops/x.mjs"], TESTS)).toEqual(["loops/x.test.mjs"]);
  });

  it("never names a changed test in its own result", () => {
    expect(importerTests(["loops/dispatch/tick.ts", "loops/dispatch/tick.test.mjs"], TESTS)).toEqual([
      "loops/dispatch.test.mjs",
    ]);
  });
});

// Fixture tests copying modules at runtime (RISA-3085), and one copying none.
const FIXTURES = [
  {
    file: "loops/commands/ls.test.mjs",
    text: 'import { copyBacklog } from "../test-support/test-backlog-files.mjs";\ncopyBacklog(repo, { cli: false });\n',
  },
  {
    file: "loops/landing/pin.test.mjs",
    text: 'import { copyLoops } from "./test-support/test-loops-files.mjs";\ncopyLoops(dir, { roots: ["loops/landing/pin.ts"] });\n',
  },
  {
    file: "loops/arms.test.mjs",
    text: 'import { copyLoops } from "./test-support/test-loops-files.mjs";\ncopyLoops(dir, ["loops/commands/arms.ts"]);\n',
  },
  {
    file: "loops/computed.test.mjs",
    text: 'import { copyLoops } from "./test-support/test-loops-files.mjs";\ncopyLoops(dir, { roots: [`loops/${name}.mjs`] });\ncopyLoops(dir, ROOTS);\n',
  },
  { file: "loops/other.test.mjs", text: 'import { x } from "./x.mjs";\n' },
];

describe("importerTests on fixture copies (RISA-3085)", () => {
  it("picks a test calling copyBacklog for a change to loops/commands/backlog-front.ts", () => {
    expect(importerTests(["loops/commands/backlog-front.ts"], FIXTURES)).toEqual([
      "loops/commands/ls.test.mjs",
    ]);
  });

  it("picks a test calling copyLoops for a change to an entry point it names literally", () => {
    expect(importerTests(["loops/landing/pin.ts"], FIXTURES)).toEqual(["loops/landing/pin.test.mjs"]);
    expect(importerTests(["loops/commands/arms.ts"], FIXTURES)).toEqual(["loops/arms.test.mjs"]);
  });

  it("counts a computed entry point as none", () => {
    expect(importerTests(["loops/computed.mjs"], FIXTURES)).toEqual([]);
    expect(importerTests(["loops/dispatch.mjs"], FIXTURES)).toEqual([]);
  });

  it("reads no copy from a function's definition", () => {
    const def = [
      {
        file: "loops/t.mjs",
        text: 'export function copyBacklog(repo, { roots = ["loops/a.mjs"] } = {}) {}\n',
      },
    ];
    expect(importerTests(["loops/commands/backlog-front.ts", "loops/a.mjs"], def)).toEqual([]);
  });
});

// Prompt tests rendering prompts through the shell (RISA-3617), and tests naming a prompt that aren't prompt tests.
const PROMPTS = [
  { file: "loops/coordinator-prompt.test.mjs", text: 'run(["loops/prompt.sh", "coordinator"]);\n' },
  { file: "loops/shared/prompt-text.test.mjs", text: 'readFileSync(join(dir, "shared.md"));\n' },
  { file: "loops/tender-prompt.test.mjs", text: 'run(["loops/prompt.sh", "tender"]); // the coordinator\n' },
  { file: "loops/topic-reads.test.mjs", text: 'import { s } from "./store.mjs";\nrun("backlog-x.md");\n' },
  { file: "loops/coordinator.test.mjs", text: 'run(["loops/prompt.sh", "coordinator"]);\n' },
];

describe("importerTests on prompt files (RISA-3617)", () => {
  it("picks the prompt tests naming a changed prompt file or rendering its kind, and none other", () => {
    expect(importerTests(["loops/roles/words/coordinator.md"], PROMPTS)).toEqual([
      "loops/coordinator-prompt.test.mjs",
    ]);
    expect(importerTests(["loops/roles/words/shared.md"], PROMPTS)).toEqual([
      "loops/shared/prompt-text.test.mjs",
    ]);
    expect(importerTests(["loops/roles/words/backlog.md"], PROMPTS)).toEqual([]);
  });

  it("leaves a change outside loops/roles/words/ to its importers", () => {
    expect(importerTests(["loops/coordinator.md", "loops/store.mjs"], PROMPTS)).toEqual([
      "loops/topic-reads.test.mjs",
    ]);
  });

  it("bounds a prompt file's tests as any file's importers", () => {
    const many = Array.from({ length: 5 }, (_, i) => ({
      file: `loops/p${i}-prompt.test.mjs`,
      text: 'run("coordinator");\n',
    }));
    const r = cappedImporters(["loops/roles/words/coordinator.md"], many, 40, 3, {});
    expect([r.tests.length, r.skipped.length]).toEqual([3, 2]);
  });
});

// A hub with its own test and five more importing it, and a module two tests import.
const HUB = [
  { file: "src/hub.test.mjs", text: 'import { h } from "./hub.mjs";\n' },
  ...["a", "b", "c", "d", "e"].map((n) => ({
    file: `src/${n}.test.mjs`,
    text: 'import { h } from "./hub.mjs";\n',
  })),
  ...["f", "g"].map((n) => ({ file: `src/${n}.test.mjs`, text: 'import { f } from "./few.mjs";\n' })),
];
const SECONDS = {
  "src/hub.test.mjs": 90,
  "src/a.test.mjs": 50,
  "src/b.test.mjs": 1,
  "src/c.test.mjs": 40,
  "src/d.test.mjs": 2,
};

describe("cappedImporters past the bound (RISA-2597)", () => {
  it("keeps a widely imported module's own test and the cheapest importers up to the bound, naming the rest", () => {
    expect(cappedImporters(["src/hub.mjs"], HUB, 40, 3, SECONDS)).toEqual({
      tests: ["src/b.test.mjs", "src/d.test.mjs", "src/hub.test.mjs"],
      dropped: 0,
      skipped: ["src/a.test.mjs", "src/c.test.mjs", "src/e.test.mjs"],
    });
  });

  it("selects as before for a module within the bound, beside a bounded one", () => {
    const r = cappedImporters(["src/few.mjs", "src/hub.mjs"], HUB, 40, 3, SECONDS);
    expect(r.tests).toEqual(expect.arrayContaining(["src/f.test.mjs", "src/g.test.mjs"]));
    expect(r.tests).toHaveLength(5);
  });
});

describe("cappedImporters past the cap (RISA-1576, RISA-2416)", () => {
  const FEW = ["src/f.test.mjs", "src/g.test.mjs"];
  it("keeps importers as many as the cap", () => {
    expect(cappedImporters(["src/few.mjs"], HUB, 2)).toEqual({ tests: FEW, dropped: 0, skipped: [] });
  });

  it("drops a module's importers when they alone pass the cap, another module's staying", () => {
    expect(cappedImporters(["src/few.mjs"], HUB, 1)).toEqual({ tests: [], dropped: 2, skipped: [] });
    expect(cappedImporters(["src/few.mjs", "src/hub.mjs"], HUB, 2)).toEqual({
      tests: FEW,
      dropped: 6,
      skipped: [],
    });
  });

  // RISA-3838: dispatch/pick.mjs has 3 importers; dispatch.mjs, its folder's module, 3 more.
  // caller.test imports both, as dispatch-deaths.test does dispatch-pick.ts and dispatch.mjs.
  const PICK = [
    { file: "src/dispatch/pick.test.mjs", text: 'import "./pick.mjs";\n' },
    { file: "src/dispatch/cheap.test.mjs", text: 'import "./pick.mjs";\n' },
    { file: "src/dispatch/caller.test.mjs", text: 'import "../dispatch.mjs";\nimport "./pick.mjs";\n' },
    ...["a", "b", "c"].map((n) => ({ file: `src/${n}.test.mjs`, text: 'import "./dispatch.mjs";\n' })),
  ];
  it("keeps a file's direct importers when only its folder's module's importers pass the cap", () => {
    const seconds = { "src/dispatch/cheap.test.mjs": 1, "src/dispatch/caller.test.mjs": 40 };
    expect(cappedImporters(["src/dispatch/pick.mjs"], PICK, 4, 2, seconds)).toEqual({
      tests: ["src/dispatch/cheap.test.mjs", "src/dispatch/pick.test.mjs"],
      dropped: 3,
      // the bound keeps the cheapest, not the test running the caller too: CI runs it
      skipped: ["src/dispatch/caller.test.mjs"],
    });
  });
});

// RISA-2628: few.mjs reaches m and both through mid.mjs; hub.mjs reaches v and both through via.mjs.
const MODULES = [
  { file: "src/mid.mjs", text: 'import "./few.mjs";\n' },
  { file: "src/via.mjs", text: 'export * from "./hub.mjs";\n' },
];
const REACH = [
  ...HUB,
  { file: "src/m.test.mjs", text: 'import "./mid.mjs";\n' },
  { file: "src/v.test.mjs", text: 'import "./via.mjs";\n' },
  { file: "src/both.test.mjs", text: 'import "./via.mjs";\nimport "./mid.mjs";\n' },
];

describe("the bound per file (RISA-2628)", () => {
  it("names every test a bounded file reaches past the bound, and none another file keeps within its own", () => {
    expect(cappedImporters(["src/few.mjs", "src/hub.mjs"], REACH, 40, 3, SECONDS, MODULES)).toEqual({
      tests: ["src/b.test.mjs", "src/d.test.mjs", "src/f.test.mjs", "src/g.test.mjs", "src/hub.test.mjs"],
      dropped: 0,
      skipped: ["src/a.test.mjs", "src/c.test.mjs", "src/e.test.mjs", "src/m.test.mjs", "src/v.test.mjs"],
    });
  });

  it("bounds a deleted module's importers among the named tests on their own, beside a script's", () => {
    const gone = ["p", "q"].map((n) => ({
      file: `src/${n}.test.mjs`,
      text: 'import { g } from "./gone.mjs";\n',
    }));
    const runs = ["s1", "s2", "s3", "s4"].map((n) => ({
      file: `loops/${n}.test.mjs`,
      text: "run('loops/run.sh')\n",
    }));
    const named = [...gone, ...runs].map((t) => t.file);
    const seconds = { "src/p.test.mjs": 100, "src/q.test.mjs": 100 };
    expect(boundNamed(["src/gone.mjs", "loops/run.sh"], named, [...gone, ...runs], 3, seconds)).toEqual({
      kept: [
        "loops/s1.test.mjs",
        "loops/s2.test.mjs",
        "loops/s3.test.mjs",
        "src/p.test.mjs",
        "src/q.test.mjs",
      ],
      skipped: ["loops/s4.test.mjs"],
    });
  });
});

// RISA-3381: core.mjs has 3 importing tests and reaches 30 more through link.mjs, t00 the dearest.
const CORE = [
  ...["c1", "c2", "c3"].map((n) => ({ file: `src/${n}.test.mjs`, text: 'import "./core.mjs";\n' })),
  ...Array.from({ length: 30 }, (_, i) => ({
    file: `src/t${String(i).padStart(2, "0")}.test.mjs`,
    text: 'import "./link.mjs";\n',
  })),
];
const LINK = [{ file: "src/link.mjs", text: 'import "./core.mjs";\n' }];
const COST = Object.fromEntries(CORE.map((t, i) => [t.file, 100 - i]));

describe("the bound over a file's whole reach (RISA-3381)", () => {
  it("keeps a file's importers and the cheapest of the tests reaching it through others up to the bound, naming the rest", () => {
    expect(cappedImporters(["src/core.mjs"], CORE, 40, 12, COST, LINK)).toEqual({
      tests: ["src/c1.test.mjs", "src/c2.test.mjs", "src/c3.test.mjs"],
      dropped: 0,
      skipped: Array.from({ length: 21 }, (_, i) => `src/t${String(i).padStart(2, "0")}.test.mjs`),
    });
  });

  it("keeps a file's whole reach within the bound", () => {
    expect(cappedImporters(["src/core.mjs"], CORE, 40, 33, COST, LINK).skipped).toEqual([]);
  });
});

/** A committed repo holding HUB and src/hub.mjs, with ci/test-times.json's TIMES when given. @param {string | null} times */
function hubRepo(times) {
  const repo = testTempDir("importer-tests-");
  mkdirSync(join(repo, "src"), { recursive: true });
  mkdirSync(join(repo, "ci"), { recursive: true });
  if (times !== null) writeFileSync(join(repo, "ci/test-times.json"), times);
  writeFileSync(join(repo, "src/hub.mjs"), "export const h = 1;\n");
  for (const t of HUB) writeFileSync(join(repo, t.file), t.text);
  const git = (/** @type {string[]} */ ...a) =>
    expect(runGroup("git", ["-C", repo, ...a], { limit: 30 }).status).toBe(0);
  git("init", "-q", "-b", "main");
  git("add", "-A");
  git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "base");
  const run = (/** @type {string[]} */ args, /** @type {string} */ input) =>
    runGroup(process.execPath, [CLI, "--repo", repo, ...args], { input, encoding: "utf8", limit: 30 });
  return { git, run, repo };
}

describe("the CLI", () => {
  it("prints the test importing the module named like a changed file's folder", () => {
    const repo = testTempDir("importer-tests-");
    mkdirSync(join(repo, "loops/dispatch"), { recursive: true });
    writeFileSync(join(repo, "loops/dispatch.mjs"), "export const tick = 1;\n");
    writeFileSync(join(repo, "loops/dispatch/tick.ts"), "export const t = 1;\n");
    writeFileSync(join(repo, "loops/dispatch.test.mjs"), 'import { tick } from "./dispatch.mjs";\n');
    writeFileSync(join(repo, "loops/other.test.mjs"), 'import { o } from "./other.mjs";\n');
    expect(runGroup("git", ["-C", repo, "init", "-q"], { limit: 30 }).status).toBe(0);
    expect(runGroup("git", ["-C", repo, "add", "-A"], { limit: 30 }).status).toBe(0);
    const r = runGroup(process.execPath, [CLI, "--repo", repo], {
      input: "loops/dispatch/tick.ts\n",
      encoding: "utf8",
      limit: 30,
    });
    expect(r.status).toBe(0);
    expect(r.stdout.trim()).toBe("loops/dispatch.test.mjs");
  });

  it("bounds by the repo's test times (RISA-2597)", () => {
    const { run } = hubRepo(JSON.stringify({ files: SECONDS }));
    const bounded = run(
      ["--cap", "40", "--bound", "3", "--named", "src/a.test.mjs src/hub.test.mjs"],
      "src/hub.mjs\n",
    );
    expect(bounded.status).toBe(0);
    expect(bounded.stdout.split("\n").slice(0, 5)).toEqual([
      "src/b.test.mjs src/d.test.mjs src/hub.test.mjs",
      "0",
      "src/a.test.mjs src/c.test.mjs src/e.test.mjs",
      "src/a.test.mjs src/hub.test.mjs",
      "",
    ]);
  });

  it("bounds a pure move's 30 test followers as any changed file's importers, its own test and a test changing more staying (RISA-3535)", () => {
    const { git, run, repo } = hubRepo(JSON.stringify({ files: {} }));
    const followers = Array.from({ length: 30 }, (_, i) => `src/t${String(i).padStart(2, "0")}.test.mjs`);
    const move = (/** @type {string} */ extra) => `import { h } from "./lib/hub.mjs";\n${extra}`;
    for (const t of followers) writeFileSync(join(repo, t), 'import { h } from "./hub.mjs";\n');
    git("add", "-A");
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "followers");
    git("checkout", "-qb", "move");
    mkdirSync(join(repo, "src/lib"));
    git("mv", "src/hub.mjs", "src/lib/hub.mjs");
    for (const t of [...followers, ...HUB.filter((h) => h.text.includes("hub")).map((h) => h.file)])
      writeFileSync(join(repo, t), move(""));
    writeFileSync(join(repo, "src/a.test.mjs"), move("h();\n"));
    git("add", "-A");
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "move");
    const changed = runGroup("git", ["-C", repo, "diff", "--name-only", "--no-renames", "main...HEAD"], {
      encoding: "utf8",
      limit: 30,
    }).stdout;
    const moves = run(["--moves", "main"], changed);
    expect(moves.status, moves.stderr).toBe(0);
    const own = moves.stdout.trim().split("\n");
    expect(own).toEqual(["src/a.test.mjs", "src/hub.test.mjs", "src/lib/hub.mjs"]);
    const bounded = run(["--cap", "40", "--bound", "3"], `${own.join("\n")}\n`);
    expect(bounded.status, bounded.stderr).toBe(0);
    const [kept, , skipped] = bounded.stdout.split("\n").map((l) => l.split(" ").filter(Boolean));
    expect(kept).toHaveLength(3);
    expect([...(kept ?? []), ...(skipped ?? [])].sort()).toEqual(
      [...followers, ...["b", "c", "d", "e"].map((n) => `src/${n}.test.mjs`)].sort(),
    );
  });

  it("fails a move whose dropped follower imports a missing relative path, naming it (RISA-3628)", () => {
    const { git, run, repo } = hubRepo(null);
    const commit = (/** @type {string} */ message) => {
      git("add", "-A");
      git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", message);
    };
    // An import written in a string is a fixture's, not the follower's.
    const fixture = `const text = 'import "./gone.mjs";';\n`;
    const load = (/** @type {string} */ path) => `const h = await import("${path}");\n`;
    writeFileSync(join(repo, "src/a.test.mjs"), `import { h } from "./hub.mjs";\n${fixture}`);
    writeFileSync(join(repo, "src/b.test.mjs"), load("./hub.mjs"));
    commit("followers");
    git("checkout", "-qb", "move");
    mkdirSync(join(repo, "src/lib"));
    git("mv", "src/hub.mjs", "src/lib/hub.mjs");
    writeFileSync(join(repo, "src/a.test.mjs"), `import { h } from "./lib/hub";\n${fixture}`);
    writeFileSync(join(repo, "src/b.test.mjs"), load("./lbi/hub.mjs"));
    commit("move");
    const r = run(["--moves", "main"], "src/hub.mjs\nsrc/lib/hub.mjs\nsrc/a.test.mjs\nsrc/b.test.mjs\n");
    expect(r.status, r.stderr).toBe(3);
    expect(r.stdout.trim()).toBe("src/lib/hub.mjs");
    expect(r.stderr.trim().split("\n")).toEqual([expect.stringContaining("src/b.test.mjs")]);
    expect(r.stderr).toContain('"./lbi/hub.mjs"');
    expect(r.stderr).toContain("tried src/lbi/hub.mjs");
  });

  it("passes a diff with no moves through unchanged on a valid base (RISA-2617)", () => {
    const { git, run, repo } = hubRepo(null);
    git("checkout", "-qb", "edit");
    writeFileSync(join(repo, "src/hub.mjs"), "export const h = 2;\n");
    writeFileSync(join(repo, "src/a.test.mjs"), 'import { h } from "./hub.mjs";\nh;\n');
    git("add", "-A");
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "edit");
    const r = run(["--moves", "main"], "src/a.test.mjs\nsrc/hub.mjs\n");
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr).toBe("");
    expect(r.stdout.trim().split("\n").sort()).toEqual(["src/a.test.mjs", "src/hub.mjs"]);
  });

  it("exits 2 naming the base on a ref git can't read (RISA-2617)", () => {
    const r = hubRepo(null).run(["--moves", "no-such-ref"], "src/hub.mjs\n");
    expect(r.status).toBe(2);
    expect(r.stdout).toBe("");
    expect(r.stderr).toContain("can't read the moves");
    expect(r.stderr).toContain("no-such-ref");
  });

  it.each([
    ["missing", null],
    ["unreadable", "{"],
  ])("says once that ci/test-times.json is %s and still bounds, by name (RISA-2628)", (_, times) => {
    const r = hubRepo(times).run(["--cap", "40", "--bound", "3"], "src/hub.mjs\n");
    expect(r.status).toBe(0);
    expect(r.stderr.trim().split("\n")).toEqual([expect.stringContaining("ci/test-times.json")]);
    expect(r.stdout.split("\n")[0]).toBe("src/a.test.mjs src/b.test.mjs src/hub.test.mjs");
  });
});
