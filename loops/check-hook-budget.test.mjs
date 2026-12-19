// check-hook.sh's doc budget step (hooks.docBudget), and `risa check` running it before the lease.
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { sampleData } from "./sample-project/repo.mjs";
import { hookBox, makeRepo, named } from "./test-support/check-hook-fixture.ts";
import { BASE, scaledWait } from "./test-support/test-limits.mjs";
import { runGroup, runShort } from "./test-support/test-temp.mjs";

const { hook, root } = hookBox("check-hook.sh");

// A whole `risa check` takes 14-18 s on a Mac at a load of 8-12, and over twice that when it slows, so
// its cases get three times a case's limit, and its group three quarters of that in whole seconds. Both
// are scaled once, as the file loads: a load rising later never takes the group's past the case's.
const CASE_LIMIT = scaledWait(3 * BASE.testTimeout);
const LIMIT = Math.floor((CASE_LIMIT * 3) / 4 / 1000);

describe("a slice check runs the doc budget as land does (RISA-1512)", () => {
  // A sample repo whose docBudget hook stands in for a project's: in land mode it
  // measures docs/ at --head against <base>, a 20 B budget, and exits 1 for a doc
  // over it and bigger than at the base, naming it; a doc over and not grown only
  // warns. Slice 1 grows docs/x.md past it; slice 2 leaves docs/big.md, already
  // over, as it was.
  const BUDGET = [
    "#!/bin/sh",
    'echo "$*" >> budget-calls',
    'base=$2 head=$4 code=0 cap="${STUB_BUDGET:-20}"',
    'for f in $(git ls-tree -r --name-only "$head" docs); do',
    '  size=$(git cat-file -s "$head:$f"); was=$(git cat-file -s "$base:$f" 2>/dev/null || echo 0)',
    '  [ "$size" -gt "$cap" ] || continue',
    '  if [ "$size" -gt "$was" ]; then echo "$f: $size B, over its $cap B (was $was B)" >&2; code=1',
    '  else echo "doc budget: $f: $size B, over its $cap B (a warning: not grown)"; fi',
    "done",
    "exit ${STUB_BUDGET_EXIT:-$code}",
    "",
  ].join("\n");
  let dir, base;
  const git = (...a) => runShort("git", ["-C", dir, ...a], { encoding: "utf8" });
  const setHook = (cmd) => {
    const cfg = JSON.parse(readFileSync(join(dir, "risa.json"), "utf8"));
    if (cmd) cfg.hooks.docBudget = cmd;
    else delete cfg.hooks.docBudget;
    writeFileSync(join(dir, "risa.json"), JSON.stringify(cfg));
  };
  beforeAll(() => {
    dir = join(root, "budget");
    makeRepo(dir, {
      files: {
        ...sampleData(),
        "budget.sh": BUDGET,
        "docs/x.md": "# X\n",
        "docs/big.md": "# Big\n\nAlready over its budget.\n",
      },
    });
    writeFileSync(join(dir, ".git/info/exclude"), "budget-calls\n", { flag: "a" });
    setHook("sh budget.sh");
    git("add", "-A");
    git("commit", "-qm", "config");
    base = git("rev-parse", "HEAD").stdout.trim();
    git("checkout", "-q", "-B", "part/t/1", base);
    writeFileSync(join(dir, "docs/x.md"), "# X\n\nGrown past its budget here.\n");
    // a non-Markdown file too: a docs-only slice runs no check hook (RISA-3670)
    writeFileSync(join(dir, "code.txt"), "1\n");
    git("add", "-A");
    git("commit", "-qm", "slice 1");
    git("checkout", "-q", "-B", "part/t/2", base);
    writeFileSync(join(dir, "docs/x.md"), "# X, a\n");
    // a non-Markdown file too: a docs-only slice runs no check hook (RISA-3670)
    writeFileSync(join(dir, "code.txt"), "2\n");
    git("add", "-A");
    git("commit", "-qm", "slice 2");
  });
  const on = (n, mode = "slice", extra = {}, ref = `part/t/${n}`) => {
    git("checkout", "-q", ref);
    rmSync(join(dir, "budget-calls"), { force: true });
    return hook([mode, base, "0"], extra, dir, dir);
  };
  const calls = () =>
    existsSync(join(dir, "budget-calls")) ? readFileSync(join(dir, "budget-calls"), "utf8").trim() : "";

  it("fails a slice that grows a doc past its budget, naming the doc, as its first step", () => {
    const r = on(1);
    expect(r.status).toBe(1);
    expect(r.step).toBe("budget");
    expect(named(r.err)).toContain("docs/x.md");
    expect(r.sample).toBeNull();
    expect(r.times).toEqual([]);
    expect(calls()).toBe(`land ${base} --head ${git("rev-parse", "part/t/1").stdout.trim()} --repo ${dir}`);
  });

  // RISA-2657: the wave's merged slices can grow a doc past it that no slice did alone.
  it("fails a quick check on a prd branch that grows a doc past its budget, measured from the check's base", () => {
    git("branch", "-f", "topic/t", "part/t/1");
    const r = on(1, "quick", {}, "topic/t");
    expect(r.status).toBe(1);
    expect(r.step).toBe("budget");
    expect(named(r.err)).toContain("docs/x.md");
    expect(r.sample).toBeNull();
    git("checkout", "-q", "part/t/2");
    git("branch", "-f", "topic/t", "part/t/2");
    const ok = on(2, "quick", {}, "topic/t");
    expect(ok.status, ok.err).toBe(0);
    expect(ok.sample?.[0]).toBe("quick");
  });

  // RISA-3445: `risa check` runs --budget before the lease, and the check inside it skips the step.
  it("--budget runs the budget step alone, and a check after its pass runs none", () => {
    git("checkout", "-q", "part/t/1");
    expect(hook(["--budget", "slice", base, "0"], {}, dir, dir)).toMatchObject({ status: 1, sample: null });
    const pass = on(2, "slice", { RISA_CHECK_BUDGET_DONE: "1" });
    expect(pass.sample?.[0]).toBe("slice");
    expect(calls()).toBe("");
    git("checkout", "-q", "part/t/2");
    expect(hook(["--budget", "slice", base, "0"], {}, dir, dir)).toMatchObject({ status: 0, sample: null });
  });

  it("only warns for a doc already over that the slice didn't grow, and runs the check", () => {
    const r = on(2);
    expect(r.status, r.err).toBe(0);
    expect(r.sample?.[0]).toBe("slice");
  });

  // A breach exits 1; a hook that didn't run exits with its own code, never 1.
  it("fails on a hook that didn't run with its code, telling it from a breach", () => {
    const r = on(2, "slice", { STUB_BUDGET_EXIT: "3" });
    expect(r.status).toBe(3);
    expect(r.step).toBe("budget");
    expect(r.sample).toBeNull();
  });

  it("fails on a hook killed by a signal as a failed run, not a breach (RISA-2683)", () => {
    setHook("kill -TERM $$;:");
    try {
      const r = on(1);
      expect(r.step).toBe("budget");
      expect(r.status).toBe(143);
    } finally {
      setHook("sh budget.sh");
    }
  });

  it("runs no budget in a quick or full check, nor with no docBudget hook", () => {
    expect(on(1, "quick")).toMatchObject({ status: 0 });
    expect(calls()).toBe("");
    setHook(null);
    try {
      const r = on(1);
      expect(r.status, r.err).toBe(0);
      expect(r.sample?.[0]).toBe("slice");
      expect(calls()).toBe("");
    } finally {
      setHook("sh budget.sh");
    }
  });
});

// RISA-3445: `risa check` runs the doc budget before it takes the check lease, so a
// breach fails at once with every check slot held, never after a queue, and still logs
// its line. A sample repo with the docBudget stub above (20 B), a prd worktree's slice
// worktree (.loops/x-1, part/x/1) growing docs/x.md past it; its one check slot held
// by a lease.sh hold. A take marks itself in the lease's .waiting folder before its first
// try and drops only its own mark, so the folder, removed once the slot is held, is back if any came.
describe("the doc budget before the check lease (RISA-3445)", { timeout: CASE_LIMIT }, () => {
  const BUDGET = [
    "#!/bin/sh",
    "base=$2 head=$4 code=0",
    'for f in $(git ls-tree -r --name-only "$head" docs); do',
    '  size=$(git cat-file -s "$head:$f"); was=$(git cat-file -s "$base:$f" 2>/dev/null || echo 0)',
    '  if [ "$size" -gt 20 ] && [ "$size" -gt "$was" ]; then echo "$f: $size B, over its 20 B" >&2; code=1',
    '  elif [ "$size" -gt 20 ]; then echo "$f: $size B, over its 20 B (a warning)"; fi',
    "done",
    "exit $code",
    "",
  ].join("\n");
  let main, slice, at;
  const g = (cwd, ...a) => {
    const r = runShort("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@t", ...a], {
      encoding: "utf8",
    });
    if (r.status !== 0) throw new Error(`git ${a.join(" ")}: ${r.stderr}`);
    return r.stdout;
  };
  beforeAll(() => {
    at = join(root, "budget-lease");
    main = join(at, "main");
    makeRepo(main, { files: { ...sampleData(), "budget.sh": BUDGET, "docs/x.md": "# X\n" } });
    const cfg = JSON.parse(readFileSync(join(main, "risa.json"), "utf8"));
    cfg.hooks.docBudget = "sh budget.sh";
    writeFileSync(join(main, "risa.json"), `${JSON.stringify(cfg, null, 2)}\n`);
    g(main, "commit", "-qam", "the doc budget");
    slice = join(main, ".loops/x-1");
    g(main, "branch", "topic/x");
    g(main, "worktree", "add", "-q", "-b", "part/x/1", slice, "topic/x");
    writeFileSync(join(slice, "docs/x.md"), "# X\n\nGrown past its budget here.\n");
    g(slice, "commit", "-qam", "slice 1");
  });
  const { RISA_CONFIG: _c, RISA_CONFIG_FOUND: _f, RISA_MAIN: _m, ...base } = process.env;

  it("fails a slice growing a doc past its budget with the lease held by another process and nothing queued", () => {
    const leases = join(at, "leases");
    const waiting = join(leases, "check/.waiting");
    const script = [
      `(sleep ${2 * LIMIT} | bash "${join(main, "loops/lease.sh")}" hold check --label holder > "${at}/held") > /dev/null 2>&1 &`,
      `until grep -q '^lease ' "${at}/held" 2>/dev/null; do sleep 0.05; done`,
      `rm -rf "${waiting}"`,
      `node "${join(main, "loops/commands/cli.ts")}" check --quick "budget"`,
    ].join("\n");
    const r = runGroup("bash", ["-c", script], {
      cwd: slice,
      encoding: "utf8",
      limit: LIMIT,
      env: {
        ...base,
        NODE_COMPILE_CACHE: join(at, "node-compile-cache"),
        RISA_MACHINE_CONFIG: "",
        RISA_CHECK_LOG: join(at, "log"),
        RISA_LEASE_ROOT: leases,
        RISA_CHECK_SLOTS: "1",
        RISA_CHECK_SHORT_SLOTS: "0",
        RISA_CHECK_WAIT: "5",
        RISA_LOAD_GATE: "off",
        RISA_CHECK_POLL: "0.02",
        RISA_CHECK_LIMIT: "",
        RISA_CHECK_SILENCE: "",
        RISA_CHECK_BUDGET_LOAD: "1",
        RISA_CLOCK_FILE: "",
      },
    });
    expect(r.status, r.stderr).toBe(1);
    expect(named(r.stdout + r.stderr)).toContain("docs/x.md");
    expect(existsSync(waiting)).toBe(false);
    // Its line in the check log: exit 1, failed at the budget step.
    const line = readFileSync(join(at, "log"), "utf8").trimEnd().split("\n").at(-1).split("\t");
    expect([line[8], line[12]]).toEqual(["1", "budget"]);
  });

  // RISA-3690: the check skips the budget step after its pass, so it prints the pass's lines.
  it("shows a passing budget's warning lines in the check's output", () => {
    const warn = join(main, ".loops/x-2");
    writeFileSync(join(main, "docs/big.md"), "# Big\n\nAlready over its budget.\n");
    g(main, "add", "docs/big.md");
    g(main, "commit", "-qm", "a doc already over");
    g(main, "branch", "topic/y");
    g(main, "worktree", "add", "-q", "-b", "part/y/2", warn, "topic/y");
    writeFileSync(join(warn, "code.txt"), "1\n");
    g(warn, "add", "code.txt");
    g(warn, "commit", "-qm", "slice 2");
    const r = runGroup("node", [join(main, "loops/commands/cli.ts"), "check", "--quick", "warns"], {
      cwd: warn,
      encoding: "utf8",
      limit: LIMIT,
      env: {
        ...base,
        NODE_COMPILE_CACHE: join(at, "node-compile-cache"),
        RISA_MACHINE_CONFIG: "",
        RISA_CHECK_LOG: join(at, "log-warn"),
        RISA_LEASE_ROOT: join(at, "leases-warn"),
        RISA_LOAD_GATE: "off",
        RISA_CHECK_LIMIT: "",
        RISA_CHECK_SILENCE: "",
        RISA_CLOCK_FILE: "",
      },
    });
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(named(r.stdout)).toContain("docs/big.md");
  });
});
