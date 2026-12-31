// `risa check-and-land` (check-and-land.ts) on a real repo, its origin and the topic's worktree,
// with stand-ins for what it starts: `risa` (each subcommand logged, then the case's script of that
// name), the code review and the GitHub tests (a script answering what the case says) and gh.
// The real `risa land` is in planning/builder-topic-run.test.mjs.
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { lineWith } from "../test-support/line-with.ts";
import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { loadConfig, sharedNames } from "../config/config.ts";
import { recordVerdict } from "../review/door.ts";
import { FIXTURE_CONFIG, sampleFoldersConfig } from "../test-support/config-fixture.mjs";
import { scaledWait } from "../test-support/test-limits.mjs";
import { alive, copyFixture, runGroup, runShort, spawnGroup, tempDir } from "../test-support/test-temp.mjs";
import { callerSession } from "../sessions/door.ts";
import { checkAndLand, goalsIn } from "./check-and-land.ts";
import { expectedOf, tookLine } from "./check-prepare.ts";
import { ciListPaths } from "./ci-paths.ts";
import { landingLive } from "./landing-tree.ts";
import { plainDocs } from "./tip-checks.ts";
import { tellClash } from "./trunk-watch.ts";

const CLEAN = `echo '{"state":"clean","findings":[]}'`;

// The stand-in risa: its call logged, then $CASE/<command>.sh when the case wrote one.
const RISA = `#!/usr/bin/env bash
[[ $1 == --no-pin ]] && shift
echo "$*" >> "$CASE/calls"
if [[ -e $CASE/$1.sh ]]; then source "$CASE/$1.sh"; exit $?; fi
case $1 in
  pr) git push -q origin "HEAD:refs/heads/$(git branch --show-current | sed "s,^landing/,,")" && touch "$CASE/pr-open" ;;
  review) ${CLEAN} ;;
esac
`;
const GH = `#!/usr/bin/env bash
case "$1 $2" in
  "repo view") echo o/r ;;
  "pr list") [[ ! -e $CASE/pr-open ]] || echo 7 ;;
esac
`;
// What the real pr.sh asks of GitHub, with no PR open.
const PR_GH = `#!/usr/bin/env bash
case "$1 $2" in
  "repo view") echo o/r ;;
  "pr create") touch "$CASE/pr-open"; echo https://example.test/pr/7 ;;
  "pr list") [[ ! -e $CASE/pr-open ]] || echo 7 ;;
  "pr view") echo https://example.test/pr/7 ;;
  "run list") echo "[]" ;;
esac
`;
// A check that is a file: logged as its own name, then the case's answer, after its wait.
const CHECK = `import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { basename, join } from "node:path";
const name = basename(process.argv[1], ".mjs"), dir = process.env.CASE;
const note = (what) => appendFileSync(join(dir, "calls"), name + " " + what + "\\n");
const said = join(dir, name + ".json");
const { hang, meets, ...answer } = existsSync(said) ? JSON.parse(readFileSync(said, "utf8")) : {};
// Its child is named before it says it started: who waits for the start may end it at once.
if (hang) writeFileSync(join(dir, "kid"), String(spawn("sleep", ["600"], { stdio: "ignore" }).pid));
note("start");
appendFileSync(join(dir, "tips"), process.argv[process.argv.indexOf("--tip") + 1] + "\\n");
if (hang) await new Promise(() => setInterval(() => {}, 1000));
// Ends only once the check named in MEETS has started, or what MEETS says is in the run log.
const told = () => [join(dir, "calls"), process.env.RISA_RUN_LOG].filter(existsSync).map((f) => readFileSync(f, "utf8")).join("");
while (meets && !told().includes(meets)) await new Promise((r) => setTimeout(r, 20));
writeFileSync(process.argv[process.argv.indexOf("--answer") + 1],
  JSON.stringify({ result: "passed", note: "fine", findings: [], others: [], ...answer }));
note("end");
`;
// Whose the static check is, as the case says it; unsaid: this machine's.
const STATIC_BY = `import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
const said = join(process.env.CASE, "static-by.json");
appendFileSync(join(process.env.CASE, "asked-static"), process.argv.slice(2).join(" ") + "\\n");
console.log(existsSync(said) ? readFileSync(said, "utf8") : '{"github":false,"why":"unsaid"}');
`;

const git = (dir, ...a) => {
  const r = runShort("git", ["-C", dir, ...a], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${a.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
};
const write = (dir, file, text) => {
  mkdirSync(join(dir, file, ".."), { recursive: true });
  writeFileSync(join(dir, file), text);
};
const commit = (dir, file, text) => {
  write(dir, file, text);
  git(dir, "add", file);
  git(dir, "commit", "-q", "-m", `change ${file}`);
  return git(dir, "rev-parse", "HEAD");
};

let template, at, main, wt, kase, env;
beforeAll(() => {
  // Resolved, as git writes its paths: copyFixture finds them by this name.
  template = realpathSync(tempDir("check-and-land-template-"));
  const r = join(template, "repo");
  mkdirSync(r);
  git(r, "init", "-q", "-b", "dev");
  for (const [k, v] of Object.entries({
    "user.email": "test@example.com",
    "user.name": "Test",
    "commit.gpgsign": "false",
  }))
    git(r, "config", k, v);
  write(r, ".gitignore", ".loops/\n");
  commit(r, ".gitignore", ".loops/\n");
  commit(r, "src/one.txt", "one\n");
  git(template, "init", "-q", "--bare", "-b", "dev", "origin.git");
  git(r, "remote", "add", "origin", join(template, "origin.git"));
  git(r, "push", "-q", "origin", "dev");
  git(r, "worktree", "add", "-q", "-b", "prd/t", join(r, ".loops/t"), "dev");
  commit(join(r, ".loops/t"), "src/two.txt", "two\n");
  for (const [file, text] of Object.entries({
    risa: RISA,
    gh: GH,
    // The project's install in the landing's worktree.
    pnpm: `#!/bin/sh\necho "$PWD $*" >> "$CASE/installs"\n`,
    "review.mjs": CHECK,
    "tests.mjs": CHECK,
    "static-by.mjs": STATIC_BY,
  })) {
    write(template, `bin/${file}`, text);
    chmodSync(join(template, "bin", file), 0o755);
  }
});
beforeEach(() => {
  at = copyFixture(template, "check-and-land-", ["repo"]);
  main = join(at, "repo");
  wt = join(main, ".loops/t");
  kase = join(at, "case");
  mkdirSync(kase);
  writeFileSync(join(kase, "calls"), "");
  env = {
    ...process.env,
    ...{ PATH: `${join(at, "bin")}:${process.env.PATH}`, CASE: kase, TRUNK: "dev" },
    ...{ RISA_CONFIG: FIXTURE_CONFIG, RISA_MACHINE_CONFIG: "", RISA_HUB_URL: "" },
    ...{
      RISA_LEASE_ROOT: join(at, "leases"),
      RISA_SKEPTIC_DIR: join(at, "skeptic"),
      RISA_RUN_LOG: join(at, "run-log.jsonl"),
      RISA_MAIN: main,
    },
  };
});

// A case's stubs go here, never at its end: this runs after a timeout too.
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const tip = () => git(wt, "rev-parse", "HEAD");
const tree = () => join(main, ".loops/.land-t");
/** Nothing of the landing's own worktree is left: no folder, no branch, no mark. */
const gone = () => {
  expect(existsSync(tree())).toBe(false);
  expect(git(main, "for-each-ref", "refs/heads/landing", "refs/risa")).toBe("");
  expect(readdirSync(join(main, ".loops/.landing-trees"))).toEqual([]);
};
/** The case's script for `risa <command>`, or its answer for a check. */
const on = (command, script) => writeFileSync(join(kase, `${command}.sh`), script);
const answers = (check, answer) => writeFileSync(join(kase, `${check}.json`), JSON.stringify(answer));
const FAILED = (where, what) => ({ result: "failed", note: "found", findings: [{ where, what }] });
/** The commands called, by their first word, in order. */
const calls = () =>
  readFileSync(join(kase, "calls"), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => l.split(" ")[0]);
const events = () =>
  readFileSync(env.RISA_RUN_LOG, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
const deps = () => ({
  ...{ dir: wt, main, env, risa: join(at, "bin/risa"), graceMs: 500 },
  ...{ reviewFile: join(at, "bin/review.mjs"), ciFile: join(at, "bin/tests.mjs") },
  staticFile: join(at, "bin/static-by.mjs"),
  ...{
    isBuilder: () => true,
    usersHotfix: () => false,
    goals: () => [],
    orderRefused: () => null,
    takesItems: () => true,
    cutOff: () => false,
    begun: () => {},
  },
});

async function land(args = [], more = {}, what = "t") {
  const lines = [];
  const argv = [what, "-m", "feat(t): two", ...args];
  const code = await checkAndLand(argv, { ...deps(), out: (l) => lines.push(l), ...more });
  return { code, text: lines.join("\n") };
}

/** The fixture's config with HOOKS, each a script of this text, given the worktree and the trunk. */
const hooks = (scripts) => {
  const raw = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  raw.hooks = {};
  for (const [name, text] of Object.entries(scripts)) {
    const file = join(at, `${name}.sh`);
    writeFileSync(file, text);
    raw.hooks[name] = `bash ${file}`;
  }
  env.RISA_CONFIG = join(at, "risa.json");
  writeFileSync(env.RISA_CONFIG, JSON.stringify(raw));
};

describe("before any work, it refuses", () => {
  const refused = async (word, more = {}) => {
    const r = await land([], more);
    expect(r.code).toBe(1);
    expect(r.text).toContain(word);
    expect(calls().filter((c) => c !== "backlog")).toEqual([]);
  };

  it("a topic that isn't a builder's, and a run outside the topic's worktree", async () => {
    await refused("builder", { isBuilder: () => false });
    await refused(wt, { dir: main });
  });

  it("a topic that isn't a builder's names the landing by hand that takes the same orders (RISA-6040)", async () => {
    const r = await land(["--order", "p9", "--local-check", "p7"], { isBuilder: () => false });
    expect(r.code, r.text).toBe(1);
    expect(r.text).toMatch(/ pr t`, then `.* land t --order p9 --local-check p7 /);
    expect(calls().filter((c) => c !== "backlog")).toEqual([]);
  });

  it("a landing cut off midway, naming the resume, and a journal it can't read", async () => {
    await refused("land --resume prd/t", { cutOff: () => true });
    const down = () => {
      throw new Error("the hub is down");
    };
    await refused("the hub is down", { cutOff: down });
  });

  it("uncommitted work and an unsaved plan", async () => {
    on("backlog", "echo 'unsaved: plan'; exit 1");
    await refused("unsaved: plan");
    write(wt, "src/two.txt", "edited\n");
    await refused("uncommitted");
  });
});

describe("a prepare step that fails returns at once", () => {
  const returned = async (check, word) => {
    const r = await land();
    expect(r.code).toBe(1);
    expect(r.text).toContain(word);
    for (const c of ["review", "tests", "pr", "land"]) expect(calls()).not.toContain(c);
    expect(events().map((e) => [e.kind, e.check, e.result, e.attempt])).toEqual([
      ["land-check", check, "failed", 1],
    ]);
  };

  it("commits only GitHub's copy of the branch has, named, before the sync (RISA-6210)", async () => {
    // Pushed, then amended here; the pushed commit is known to GitHub alone.
    const other = join(at, "other");
    git(at, "clone", "-q", join(at, "origin.git"), other);
    for (const [k, v] of [
      ["user.email", "ada@example.com"],
      ["user.name", "Ada"],
      ["commit.gpgsign", "false"],
    ])
      git(other, "config", k, v);
    git(other, "checkout", "-q", "-b", "prd/t");
    const theirs = commit(other, "src/lamp.txt", "lamp\n");
    git(other, "push", "-q", "origin", "prd/t");
    await returned("pushed copy", "change src/lamp.txt");
    expect(calls()).not.toContain("sync");
    // Merged as it says, the same call goes on.
    git(wt, "merge", "-q", "-s", "ours", "--no-edit", theirs);
    const r = await land();
    expect(r.code, r.text).toBe(0);
  });

  it("a sync conflict", async () => {
    on("sync", "echo 'stopped on conflicts' >&2; exit 1");
    await returned("sync", "stopped on conflicts");
  });

  it("a migration clash", async () => {
    commit(main, "db/migrations/0001_trunk.sql", "select 1;\n");
    commit(wt, "db/migrations/0001_branch.sql", "select 2;\n");
    await returned("migrations", "0001_branch.sql");
  });

  it("a failed static check, which is told the branch's own files", async () => {
    on("lease", 'echo "read: $RISA_STATIC_CHANGED"; exit 2');
    await returned("static check", "read: src/two.txt");
  });

  it("changed files that can't be read, before any static check runs", async () => {
    // git's own diff fails for the library's reader alone.
    const real = runGroup("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
    const broken = `#!/bin/sh\ncase " $* " in *" --no-renames "*"...HEAD "*) echo "fatal: no diff" >&2; exit 128 ;; esac\nexec ${real} "$@"\n`;
    writeFileSync(join(at, "bin/git"), broken, { mode: 0o755 });
    await returned("static check", "fatal: no diff");
    expect(calls()).not.toContain("lease");
  });

  it("a static check that rewrote a file", async () => {
    on("lease", "echo tidied > src/two.txt");
    await returned("worktree", "src/two.txt");
  });
});

describe("the checks", () => {
  it("overlap once the code review said go, and every failure, landCheck's and Codex's with its thread too, comes in one report with no landing", async () => {
    // The hook ends only once the tests have begun, and the tests once Codex was asked.
    hooks({
      landCheck: `until grep -q "^tests start" "$CASE/calls"; do sleep 0.1; done; echo 'the map is stale'; exit 1`,
    });
    answers("tests", { ...FAILED("src/two.test.mjs", "expected 2"), meets: "review t --wait" });
    const finding = { path: "src/two.txt", line: 1, priority: "P1", body: "adds twice", threadId: "T_1" };
    on("review", `echo '${JSON.stringify({ state: "findings", findings: [finding] })}'; exit 1`);
    const r = await land();
    expect(r.code).toBe(1);
    expect(r.text).toContain("adds twice");
    expect(r.text).toContain("T_1");
    expect(r.text).toContain("expected 2");
    expect(r.text).toContain("the map is stale");
    expect(calls()).not.toContain("land");
    const checks = events()
      .filter((e) => e.kind === "land-check")
      .map((e) => [e.check, e.result]);
    expect(Object.fromEntries(checks)).toEqual({
      ...{ "code review": "passed", "GitHub tests": "failed", Codex: "failed", landCheck: "failed" },
    });
  });

  /** What reaches GitHub, or runs beside it: none of it before the code review's go. */
  const past = () => readFileSync(join(kase, "calls"), "utf8").match(/^(pr|review t|tests|land)\b/gm) ?? [];

  it("nothing is pushed or asked of GitHub or Codex before the code review's go: one that fails, or gives no answer, ends the call (RISA-6200)", async () => {
    hooks({ landCheck: `touch "$CASE/hooked"` });
    for (const answer of [
      FAILED("src/two.txt:1", "adds twice"),
      { result: "not-run", note: "no reviewer" },
    ]) {
      answers("review", answer);
      const r = await land();
      expect([r.code, past(), existsSync(join(kase, "hooked"))], r.text).toEqual([1, [], false]);
    }
    answers("review", {});
    const r = await land();
    expect(r.code, r.text).toBe(0);
    const order = readFileSync(join(kase, "calls"), "utf8").split("\n");
    expect(order.lastIndexOf("review end")).toBeLessThan(order.findIndex((l) => l.startsWith("pr ")));
    expect(order.findIndex((l) => l.startsWith("pr "))).toBeLessThan(order.indexOf("tests start"));
  });

  it("a PR that can't be opened after the go ends the call, with no test asked for", async () => {
    on("pr", "echo 'GitHub said no' >&2; exit 1");
    const r = await land();
    expect([r.code, calls().includes("tests"), calls().includes("land")], r.text).toEqual([1, false, false]);
    expect(r.text).toContain("GitHub said no");
  });

  it("a `risa pr` that hangs is ended at the time limit, named as still out, with no test asked for (RISA-6214)", async () => {
    on("pr", `echo $$ > "$CASE/kid"; exec sleep 600`);
    const r = await land(["--wait", String(scaledWait(2500) / 60_000)]);
    expect([r.code, calls().includes("tests"), calls().includes("land")], r.text).toEqual([75, false, false]);
    expect(r.text).toContain("pr STILL OUT");
    expect(alive(Number(readFileSync(join(kase, "kid"), "utf8")))).toBe(false);
  });

  it("the tests' own copy that can't be made is their answer, and the other checks finish (RISA-6213)", async () => {
    hooks({ landCheck: `touch "$CASE/hooked"` });
    on("pr", `mkdir -p "${tree()}~review/left"; touch "$CASE/pr-open"`);
    const r = await land();
    expect([r.code, existsSync(join(kase, "hooked")), calls().includes("land")], r.text).toEqual([
      1,
      true,
      false,
    ]);
    expect(r.text).toMatch(/GitHub tests.*copy of \w+ couldn't be made/);
    expect(calls()).toContain("review");
    gone();
  });

  it("what a reviewer left in the worktree is no part of what is pushed", async () => {
    const reviewFile = join(at, "leaves.mjs");
    writeFileSync(
      reviewFile,
      `import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
writeFileSync("left.txt", "left");
execFileSync("git", ["add", "left.txt"]);
execFileSync("git", ["commit", "-qm", "stray"]);
writeFileSync("src/two.txt", "edited");
writeFileSync(process.argv[process.argv.indexOf("--answer") + 1], JSON.stringify({ result: "passed", note: "go", findings: [], others: [] }));
`,
    );
    on("pr", `git status --porcelain > "$CASE/pushed"; git rev-parse HEAD >> "$CASE/pushed"`);
    const r = await land(["--stop-at-ready"], { reviewFile });
    expect(r.code, r.text).toBe(0);
    expect(readFileSync(join(kase, "pushed"), "utf8")).toBe(`${tip()}\n`);
  });

  describe("--review-only (RISA-6200)", () => {
    const asked = async (args = [], more = {}) => {
      const lines = [];
      const argv = ["t", "--review-only", ...args];
      const code = await checkAndLand(argv, { ...deps(), out: (l) => lines.push(l), ...more });
      return { code, text: lines.join("\n") };
    };

    it("runs the code review alone, on the commit as it is, and is no attempt: the landing's report has its time, and its first call is attempt 1", async () => {
      on("sync", "exit 1");
      answers("review", { ...FAILED("src/two.txt:1", "adds twice"), round: 1 });
      const no = await asked();
      expect([no.code, no.text.includes("adds twice")], no.text).toEqual([1, true]);
      answers("review", { round: 2 });
      const go = await asked();
      expect(go.code, go.text).toBe(0);
      expect(go.text).toEqual(lineWith(/^reviewed: prd\/t at /));
      expect([past(), calls().includes("sync"), calls().includes("lease")]).toEqual([[], false, false]);
      expect(events().map((e) => [e.kind, e.check, e.result, e.round, "attempt" in e])).toEqual([
        ["land-review", "code review", "failed", 1, false],
        ["land-review", "code review", "passed", 2, false],
      ]);
      gone();

      on("sync", "true");
      const r = await land();
      expect(r.code, r.text).toBe(0);
      expect(r.text).toMatch(
        /ahead of the landing's calls:\n.*FAILED, round 1.*\n.*passed, round 2.*\n- attempt 1:/,
      );
    });

    it("its go counts for the landing's call on that commit, which asks no second review", async () => {
      recordVerdict(env.RISA_SKEPTIC_DIR, {
        ...{ kind: "code", verdict: "go", why: "holds up", topic: "t", tip: tip(), round: 1 },
      });
      const r = await asked();
      expect(r.code, r.text).toBe(0);
      expect((await land()).code).toBe(0);
      expect(calls().filter((c) => c === "tests")).toHaveLength(2);
      expect(readFileSync(join(kase, "calls"), "utf8")).not.toContain("review start");
    });

    it("refuses work that isn't committed, and what is a landing's alone", async () => {
      for (const args of [["-m", "x"], ["--stop-at-ready"], ["--by-user"], ["--order", "p9"], ["--pr"]])
        expect((await asked(args)).text).toMatch(/^usage:/);
      write(wt, "src/two.txt", "edited\n");
      const r = await asked();
      expect([r.code, r.text.includes("uncommitted")]).toEqual([1, true]);
      expect(calls()).not.toContain("review");
    });

    it("at the time limit it is still out, the reviewer ended", async () => {
      answers("review", { hang: true });
      const r = await asked(["--wait", String(scaledWait(1500) / 60_000)]);
      expect(r.code, r.text).toBe(75);
      expect(alive(Number(readFileSync(join(kase, "kid"), "utf8")))).toBe(false);
    });
  });

  it("Codex's finding below P1 is filed from the first pass and its thread resolved, and the landing's report names one filed on an earlier call (RISA-5125, RISA-5169)", async () => {
    const finding = { path: "src/two.txt", line: 1, priority: "P2", body: "an edge case", threadId: "T_9" };
    const said = JSON.stringify({ state: "findings", findings: [finding], passes: 1 });
    // Its thread resolved, Codex is clean on the next call.
    on(
      "review",
      `[[ $* == *--reply* ]] && { touch "$CASE/resolved"; exit 0; }; [[ -e $CASE/resolved ]] && { echo '{"state":"clean","findings":[]}'; exit 0; }; echo '${said}'; exit 1`,
    );
    on("backlog", `[[ $2 != add ]] || echo "added RISA-77"`);
    const ready = await land(["--stop-at-ready"]);
    expect(ready.code, ready.text).toBe(0);
    expect(ready.text).toEqual(lineWith(/\bfiled as RISA-77\b.*\bresolved\b.*\bP2 an edge case/));
    const asked = readFileSync(join(kase, "calls"), "utf8");
    expect(asked).toContain("review t --reply T_9 Filed as RISA-77");
    expect(asked).toContain("--resolve T_9");
    expect(events().filter((e) => e.kind === "land-late")).toMatchObject([
      { branch: "prd/t", item: "RISA-77", where: "src/two.txt:1", what: "P2 an edge case" },
    ]);
    const landed = await land();
    expect(landed.code, landed.text).toBe(0);
    expect(landed.text).toMatch(/For the landing report, [^]*RISA-77: src\/two\.txt:1: P2 an edge case/);
  });

  it("at the time limit a check still out is named, its children ended, the others reported; Codex's answer stands: its findings, and what it filed before a filing hung (RISA-5167, RISA-5170)", async () => {
    const found = (n, priority) => ({
      path: "src/two.txt",
      line: n,
      priority,
      body: `case ${n}`,
      threadId: `T_${n}`,
    });
    const says = (findings) =>
      on(
        "review",
        `[[ $* == *--reply* ]] && exit 0; echo '${JSON.stringify({ state: "findings", findings, passes: 3 })}'; exit 1`,
      );
    const wait = ["--wait", String(scaledWait(2500) / 60_000)];
    // Another check still out: nothing is filed, and Codex's findings are all in the report.
    says([found(1, "P1"), found(2, "P2")]);
    on("backlog", `[[ $2 != add ]] || echo "added RISA-77"`);
    answers("tests", { hang: true });
    const out = await land(wait);
    expect(out.code).toBe(75);
    expect(out.text).toContain("GitHub tests STILL OUT");
    expect(alive(Number(readFileSync(join(kase, "kid"), "utf8")))).toBe(false);
    expect(out.text).toContain("P1 case 1");
    expect(out.text).toMatch(/P2 case 2 .*NOT FILED: GitHub tests didn't/);
    expect(readFileSync(join(kase, "calls"), "utf8")).not.toContain("backlog add");

    // The second finding's add hangs: the limit ends it, and the first is still named and kept.
    says([found(1, "P2"), found(2, "P3")]);
    on(
      "backlog",
      `[[ $2 == add ]] || exit 0; [[ ! -e $CASE/added ]] || exec sleep 600; touch "$CASE/added"; echo "added RISA-77"`,
    );
    for (const check of ["tests", "review"]) answers(check, {});
    const hung = await land(wait);
    expect(hung.code, hung.text).toBe(1);
    expect(hung.text).toEqual(lineWith(/\bfiled as RISA-77\b.*\bresolved\b.*\bP2 case 1/));
    expect(hung.text).toEqual(lineWith(/\bP3 case 2\b.*\bNOT FILED\b/));
    expect(events().filter((e) => e.kind === "land-late")).toMatchObject([
      { item: "RISA-77", what: "P2 case 1" },
    ]);
    expect(calls()).not.toContain("land");
  });

  it("Codex ending its own wait is still out, in its own words", async () => {
    on("review", `echo "Codex didn't take up the re-review" >&2; exit 75`);
    const r = await land();
    expect(r.code).toBe(75);
    expect(r.text).toMatch(/\bdidn't\b.*re-review/);
  });

  /** Another topic's landing: FILE changed on the trunk and pushed. */
  const lands = (file, text) => {
    commit(main, file, text);
    git(main, "push", "-q", "origin", "dev");
  };

  describe("the trunk moving into a conflict, with a session to tell (RISA-5451)", () => {
    const box = () => join(main, ".loops/.messages-to/prd-t");
    const mail = () =>
      existsSync(box())
        ? readdirSync(box())
            .filter((f) => /^m\d+\.json$/.test(f))
            .map((f) => JSON.parse(readFileSync(join(box(), f), "utf8")).text)
        : [];
    const finding = (n) => ({
      ...{ path: "src/two.txt", line: n, priority: "P2" },
      ...{ body: `case ${n}`, threadId: `T_${n}` },
    });
    const sessions = () => join(at, "sessions");
    /** The builder's session is up: its record, under this process. */
    const up = (more = {}) => {
      const started = new Date(Date.now() - process.uptime() * 1000).toISOString();
      write(
        sessions(),
        "prd-t.json",
        JSON.stringify({ kind: "prd", topic: "t", pid: process.pid, started, ...more }),
      );
    };
    /** The attempt tellClash is told of, its lines in LINES; MORE in its env. */
    const attempt = (lines, more = {}) => {
      const { config } = loadConfig({ path: FIXTURE_CONFIG });
      const a = { ...{ config, main, home: wt, tip: tip(), branch: "prd/t", out: (l) => lines.push(l) } };
      return { ...a, env: { ...env, RISA_SESSIONS_DIR: sessions(), RISA_SESSION_NAME: "prd-t", ...more } };
    };
    /** The landing with Codex finding two small things; TICK runs beside it until it ends. */
    const landWith = async (tick) => {
      up();
      const said = { state: "findings", findings: [finding(1), finding(2)], passes: 3 };
      on("review", `[[ $* == *--reply* ]] && exit 0; echo '${JSON.stringify(said)}'; exit 1`);
      const timer = setInterval(tick, 20);
      try {
        return await land([], {
          env: {
            ...env,
            ...{ RISA_LAND_TRUNK_POLL_MS: "300", RISA_SESSION_NAME: "prd-t" },
            RISA_SESSIONS_DIR: sessions(),
          },
        });
      } finally {
        clearInterval(timer);
      }
    };
    const adds = () =>
      readFileSync(join(kase, "calls"), "utf8")
        .split("\n")
        .filter((l) => l.startsWith("backlog add"));

    it("messages it at once, and the checks finish: one report has both, and nothing is filed", async () => {
      // The trunk moves once the tests have begun, and they answer only once the builder has the message.
      answers("tests", { meets: "builder told" });
      let moved = false;
      const r = await landWith(() => {
        if (!moved && calls().includes("tests")) {
          moved = true;
          lands("src/two.txt", "another two\n");
        }
        if (mail().length) writeFileSync(join(kase, "calls"), "builder told\n", { flag: "a" });
      });
      expect(r.code, r.text).toBe(1);
      expect(mail()).toHaveLength(1);
      expect(mail()[0]).toMatch(/a conflict in src\/two\.txt[^]*risa sync --force/);
      expect(r.text).toMatch(/a conflict in src\/two\.txt/);
      expect(r.text).toContain("GitHub tests: passed");
      expect(r.text).toContain("code review: passed");
      // Every other check passed: the conflict alone keeps Codex's findings from being filed.
      for (const n of [1, 2]) expect(r.text).toMatch(new RegExp(`P2 case ${n} .*NOT FILED: .*\\bcame first`));
      expect(adds()).toEqual([]);
      expect(calls()).not.toContain("land");
    });

    it("coming while the code review runs, that review finishes and nothing after it starts (RISA-6200)", async () => {
      lands("src/two.txt", "another two\n");
      answers("review", { meets: "builder told" });
      const r = await landWith(() => {
        if (mail().length) writeFileSync(join(kase, "calls"), "builder told\n", { flag: "a" });
      });
      expect([r.code, past()], r.text).toEqual([1, []]);
      expect(r.text).toContain("code review: passed");
      expect(r.text).toMatch(/a conflict in src\/two\.txt/);
    });

    it("coming while a late Codex finding is filed ends that filing, and the next never starts", async () => {
      on("backlog", `[[ $2 == add ]] || exit 0; echo $$ > "$CASE/adding"; exec sleep 600`);
      let moved = false;
      const r = await landWith(() => {
        if (!moved && existsSync(join(kase, "adding"))) {
          moved = true;
          lands("src/two.txt", "another two\n");
        }
      });
      expect(r.code, r.text).toBe(1);
      expect(adds()).toHaveLength(1);
      expect(alive(Number(readFileSync(join(kase, "adding"), "utf8")))).toBe(false);
      expect(mail()).toHaveLength(1);
      expect(r.text).toMatch(/P2 case 1 .*NOT FILED: .*\bduring its filing/);
      expect(r.text).toMatch(/P2 case 2 .*NOT FILED: .*\bcame first/);
      expect(readFileSync(join(kase, "calls"), "utf8")).not.toContain("--reply");
    });

    it("a message that only waits for a hub that is down tells nobody", () => {
      const messages = join(main, ".loops/.messages");
      mkdirSync(messages, { recursive: true });
      writeFileSync(join(messages, ".on-hub"), JSON.stringify({ v: 1, project: "fixture", machine: "box" }));
      up();
      const lines = [];
      const a = attempt(lines, { HOME: at, RISA_HUB_URL: "postgres://127.0.0.1:1/none" });
      expect(tellClash(a, { commit: tip(), files: ["src/two.txt"] })).toBe(false);
      expect(lines.join("\n")).toContain("the hub is down");
    });

    it("a session that is down, or can't be judged, isn't told, though the message waits for the next one (RISA-5509)", () => {
      const clash = { commit: tip(), files: ["src/two.txt"] };
      expect(tellClash(attempt([]), clash)).toBe(false);
      expect(mail()).toHaveLength(1);
      // A program this release doesn't know: whether it runs can't be told, and the line says why.
      up({ cli: "nosuch" });
      const lines = [];
      expect(tellClash(attempt(lines), clash)).toBe(false);
      expect(lines.join()).toContain("nosuch");
      up();
      expect(tellClash(attempt([]), clash)).toBe(true);
    });
  });

  it("with no session to tell, the trunk moving into a conflict ends the checks at once, naming the file; a move with none changes nothing (RISA-5195)", async () => {
    const watched = {
      env: { ...env, RISA_LAND_TRUNK_POLL_MS: "300", RISA_SESSION_NAME: "", RISA_SESSION: "" },
    };
    // The tests end only once the watch has judged the trunk another topic moved as the checks started.
    answers("tests", { meets: "trunk judged" });
    let moved = false;
    const out = (l) => {
      if (l.startsWith("check-and-land: the checks") && !moved) {
        moved = true;
        lands("src/four.txt", "four\n");
      }
      if (l.includes("still merges with it"))
        writeFileSync(join(kase, "calls"), "trunk judged\n", { flag: "a" });
    };
    let r = await land([], { ...watched, out });
    expect(r.code, r.text).toBe(0);
    expect(calls()).toContain("land");

    writeFileSync(join(kase, "calls"), "");
    answers("tests", { hang: true });
    commit(wt, "src/five.txt", "five\n");
    // Once the tests run: a conflict before that would keep them from starting.
    let clashed = false;
    const timer = setInterval(() => {
      if (clashed || !existsSync(join(kase, "kid"))) return;
      clashed = true;
      lands("src/two.txt", "another two\n");
    }, 20);
    try {
      r = await land([], watched);
    } finally {
      clearInterval(timer);
    }
    expect(r.code, r.text).toBe(1);
    expect(r.text).toMatch(/dev moved to [0-9a-f]{9} while the checks ran.*a conflict in src\/two\.txt/);
    expect(r.text).toContain("risa sync --force");
    expect(calls()).not.toContain("land");
    expect(alive(Number(readFileSync(join(kase, "kid"), "utf8")))).toBe(false);
  });

  /** Runs CHANGE as the checks start, on the first check's line. */
  const during = (change) => (l) => {
    if (l.startsWith("check-and-land: Codex")) change();
  };

  it("a commit, an edit and a second call made while the checks run: the commit it started on lands, both stay, and the call is refused (RISA-4996)", async () => {
    on("land", `git rev-parse HEAD > "$CASE/landed"; echo "$RISA_LANDING_TREE" >> "$CASE/landed"`);
    const started = tip();
    let own = "";
    let second;
    const r = await land([], {
      out: during(() => {
        second = land();
        own = commit(wt, "src/three.txt", "three\n");
        write(wt, "src/two.txt", "edited\n");
      }),
    });
    expect(r.code).toBe(0);
    expect(readFileSync(join(kase, "landed"), "utf8")).toBe(`${started}\n${tree()}\n`);
    expect(tip()).toBe(own);
    expect(readFileSync(join(wt, "src/two.txt"), "utf8")).toBe("edited\n");
    const other = await second;
    expect(other.code).toBe(1);
    expect(other.text).toContain(`pid ${process.pid}`);
    expect(calls().filter((c) => c === "land")).toHaveLength(1);
    gone();
  });
});

describe("the commit it was started on", () => {
  it("is held before the builder is told to go on: work, edits and a config half written from then on stop nothing", async () => {
    const raw = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    const started_ = commit(wt, "risa.json", JSON.stringify(raw));
    env.RISA_CONFIG = env.RISA_CONFIG_FOUND = join(wt, "risa.json");
    on("land", `git rev-parse HEAD > "$CASE/landed"`);
    on(
      "backlog",
      `[[ $3 == save ]] || ! grep -qs '^{$' ${join(wt, "risa.json")} || { echo 'unsaved: plan'; exit 1; }`,
    );
    let own = "";
    const begun = () => {
      expect([git(main, "rev-parse", "landing/prd/t"), landingLive(main, wt)?.pid]).toEqual([
        started_,
        process.pid,
      ]);
      own = commit(wt, "src/three.txt", "three\n");
      write(wt, "src/two.txt", "edited\n");
      write(wt, "risa.json", "{\n");
    };
    const r = await land([], { begun });
    expect(r.code, r.text).toBe(0);
    expect(readFileSync(join(kase, "landed"), "utf8").trim()).toBe(started_);
    expect(r.text).toContain("saved t's plan");
    expect(tip()).toBe(own);
  });

  it("refused, it never says it has begun, and leaves no hold and no branch of its own", async () => {
    let told = 0;
    const begun = () => void (told += 1);
    const refused = async (more = {}) => {
      expect((await land([], { begun, ...more })).code).toBe(1);
      expect([told, existsSync(tree())]).toEqual([0, false]);
      gone();
    };
    on("backlog", "echo 'unsaved: plan'; exit 1");
    await refused();
    on("backlog", "true");
    await refused({ cutOff: () => true });
    write(wt, "src/two.txt", "edited\n");
    await refused();
  });

  it("whose branch can't be made refuses, with git's reason", async () => {
    // A branch named `landing` leaves no room for `landing/prd/t`.
    git(main, "branch", "landing");
    const r = await land([], { begun: () => expect.unreachable() });
    expect(r.code).toBe(1);
    expect(r.text).toContain("landing/prd/t couldn't be made");
    expect([readdirSync(join(main, ".loops/.landing-trees")), calls()]).toEqual([[], []]);
  });

  it("is what the real pr.sh pushes, the sync's merge and landPrepare's commit in it, and no commit made meanwhile", async () => {
    env.RISA_CONFIG = sampleFoldersConfig(join(at, "config"));
    const raw = JSON.parse(readFileSync(env.RISA_CONFIG, "utf8"));
    raw.hooks = { landPrepare: `bash -c 'echo made > "$1/made.txt"' prepare` };
    writeFileSync(env.RISA_CONFIG, JSON.stringify(raw));
    // The real script finds its repo by the machine's list: unlisted, it is the one this file is in.
    env.RISA_MACHINE_CONFIG = join(at, "machine.json");
    writeFileSync(env.RISA_MACHINE_CONFIG, JSON.stringify({ repos: [{ path: main }] }));
    commit(main, "plans/backlog-archive.md", "# Backlog archive\n\n## Items\n");
    commit(main, "plans/backlog.md", "# Backlog\n\n## PRDs\n\n## Items\n");
    const trunk = commit(main, "src/four.txt", "four\n");
    let own = "";
    on("sync", "git merge -q --no-edit dev");
    on("pr", `shift; exec bash ${join(import.meta.dirname, "pr.sh")} "$@"`);
    write(at, "bin/gh", PR_GH);
    const out = (l) => l === "check-and-land: pr" && (own = commit(wt, "src/three.txt", "three\n"));
    const lines = [];
    const r = await land(["--stop-at-ready"], { out: (l) => void (lines.push(l), out(l)) });
    expect(r.code, lines.join("\n")).toBe(0);
    const pushed = git(main, "ls-remote", "origin", "refs/heads/prd/t").split("\t")[0];
    const has = (sha) =>
      runGroup("git", ["-C", main, "merge-base", "--is-ancestor", sha, pushed]).status === 0;
    expect([has(trunk), has(own)]).toEqual([true, false]);
    expect(git(main, "show", `${pushed}:made.txt`)).toBe("made");
    expect(git(main, "ls-remote", "origin", "refs/heads/landing/*")).toBe("");
  });
});

describe("the project's hooks", () => {
  it("landPrepare's change is one commit, its own commit in it, which the static check, the review and the tests all see, and it lands once with the subject", async () => {
    hooks({
      landPrepare:
        'cd "$1"; echo "made on $2" > made.txt; git add made.txt; git commit -qm own; echo more > more.txt',
    });
    on(
      "land",
      `printf '%s|' "$@" > "$CASE/landed"; git log --format=%s dev.. > "$CASE/log"; ls >> "$CASE/log"`,
    );
    on("lease", "git log -1 --format=static:%s%b >> $CASE/seen; cat made.txt >> $CASE/seen");
    const before = tip();
    const r = await land();
    expect(r.code, r.text).toBe(0);
    expect(git(wt, "rev-list", "--count", `${before}..HEAD`)).toBe("1");
    expect(git(wt, "log", "-1", "--format=%(trailers:key=Risa-Land-Prepare,valueonly)")).toBe("t");
    expect(readFileSync(join(kase, "seen"), "utf8")).toContain("made on dev");
    const given = readFileSync(join(kase, "tips"), "utf8").trim().split("\n");
    expect(given).toEqual([tip(), tip()]);
    const log = readFileSync(join(kase, "log"), "utf8");
    expect(log).toMatch(/what hooks.landPrepare changed[^]*made\.txt\nmore\.txt/);
    expect(log).not.toMatch(/^own$/m);
    expect(readFileSync(join(kase, "landed"), "utf8")).toBe("land|t|-m|feat(t): two|");
    expect(calls().filter((c) => c === "land")).toHaveLength(1);
    expect(r.text).toContain("attempt 1");
  });

  it("a doc over its budget once merged with the trunk, before the static check (RISA-4740)", async () => {
    const hook = join(at, "budget.sh");
    writeFileSync(
      hook,
      `#!/usr/bin/env bash
while (($#)); do [[ $1 != --head ]] || head=$2; [[ $1 != --repo ]] || repo=$2; shift; done
n=$(git -C "$repo" show "$head:guide.md" | wc -c)
((n <= 12)) || { echo "guide.md: $((n)) B, over its 12 B"; exit 1; }
`,
    );
    chmodSync(hook, 0o755);
    hooks({ docBudget: `bash ${hook} "$@"` });
    commit(main, "guide.md", "1\n\n\n\n\n2\n");
    git(wt, "merge", "-q", "dev");
    commit(wt, "guide.md", "1one\n\n\n\n\n2\n");
    commit(main, "guide.md", "1\n\n\n\n\n2two\n");
    const r = await land();
    expect(r.code).toBe(1);
    expect(r.text).toEqual(lineWith(/\bguide\.md\b.*\b14 B\b.*\b12 B\b/));
    expect(calls()).not.toContain("lease");
  });

  it("a plan edited while the checks ran that can't be saved is named, and it lands (RISA-4948, RISA-4996)", async () => {
    on("review", `touch "$CASE/edited"; ${CLEAN}`);
    on("backlog", "[[ $3 == status && ! -e $CASE/edited ]]");
    const kept = await land();
    expect(kept.code, kept.text).toBe(0);
    expect(kept.text).toContain("couldn't be saved");
    expect(calls().at(-1)).toBe("land");
  });

  it("what a static check leaves running is ended with it, so it changes nothing later", async () => {
    const raw = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    env.RISA_CONFIG = join(at, "risa.json");
    writeFileSync(env.RISA_CONFIG, JSON.stringify({ ...raw, hooks: {} }));
    on("lease", 'sleep 600 > /dev/null 2>&1 & echo $! > "$CASE/kid"');
    let leftAtPr;
    const out = (l) => {
      if (l === "check-and-land: pr") leftAtPr = alive(Number(readFileSync(join(kase, "kid"), "utf8")));
    };
    const r = await land(["--stop-at-ready"], { out });
    expect(r.code).toBe(0);
    expect(leftAtPr).toBe(false);
  });

  it("landPrepare's change that can't be committed returns at once with git's reason", async () => {
    hooks({ landPrepare: 'echo made > "$1/made.txt"' });
    const refuse = join(at, "hooks");
    write(refuse, "commit-msg", "#!/bin/sh\necho 'no such scope' >&2; exit 1\n");
    chmodSync(join(refuse, "commit-msg"), 0o755);
    git(main, "config", "core.hooksPath", refuse);
    const r = await land();
    expect(r.code).toBe(1);
    expect(r.text).toContain("no such scope");
    expect(events().map((e) => [e.check, e.result])).toEqual([["landPrepare", "failed"]]);
  });

  it("landPrepare failing returns at once, what it changed and committed kept as a diff, and the builder's worktree as it was", async () => {
    hooks({
      landPrepare:
        'cd "$1"; echo half > made.txt; git add made.txt; git commit -qm own; echo more > more.txt; echo "no generator" >&2; exit 4',
    });
    const before = tip();
    const r = await land();
    expect(r.code).toBe(1);
    expect(r.text).toContain("no generator");
    expect(calls()).toEqual(["backlog", "sync"]);
    expect(tip()).toBe(before);
    expect(git(wt, "status", "--porcelain")).toBe("");
    const diff = readFileSync(/what it changed is in (\S+)/.exec(r.text)?.[1] ?? "", "utf8");
    expect([diff.includes("+half"), diff.includes("+more")]).toEqual([true, true]);
    gone();
  });

  it("landPrepare that never ends is ended at the limit with its children, and named", async () => {
    hooks({ landPrepare: 'sleep 600 & echo $! > "$CASE/kid"; wait' });
    const r = await land(["--wait", String(scaledWait(1500) / 60_000)]);
    expect(r.code).toBe(1);
    expect(r.text).toContain("hooks.landPrepare: still running");
    expect(alive(Number(readFileSync(join(kase, "kid"), "utf8")))).toBe(false);
  });

  it("the code review keeps what is for the next one in the builder's own git folder, which outlives the landing's tree (RISA-5566)", async () => {
    const reviewFile = join(at, "keeps.mjs");
    writeFileSync(
      reviewFile,
      `import { existsSync, readFileSync, writeFileSync } from "node:fs";
const at = (name) => process.argv[process.argv.indexOf(name) + 1];
const note = existsSync(at("--refused")) ? "told: " + readFileSync(at("--refused"), "utf8") : "told nothing";
writeFileSync(at("--refused"), "a line beside the form");
writeFileSync(at("--answer"), JSON.stringify({ result: "not-run", note, findings: [], others: [] }));
`,
    );
    // A check that gives no answer is no pass.
    const first = await land([], { reviewFile });
    expect(first.code).toBe(1);
    expect(first.text).toContain("told nothing");
    expect(calls()).not.toContain("land");
    expect((await land([], { reviewFile })).text).toContain("told: a line beside the form");
    expect(git(wt, "status", "--porcelain")).toBe("");
  });

  it("beside a landCheck that edits, commits and adds files, the tests' tier reads the commit, as the code review before it did, an edit of the builder's is never seen, and the checked commit lands (RISA-5166, RISA-5168)", async () => {
    hooks({
      // One that changes nothing makes no commit.
      landPrepare: "true",
      landCheck: `echo builder > ${join(wt, "src/two.txt")}; cat "$1/src/two.txt" > "$CASE/seen"; git -C "$1" status --porcelain >> "$CASE/seen"
echo edited > "$1/src/two.txt"; git -C "$1" commit -qam stray; echo again > "$1/src/two.txt"; echo new > "$1/new.txt"; touch "$CASE/wrote"`,
    });
    const reviewFile = join(at, "reads.mjs");
    const facts = JSON.stringify(join(import.meta.dirname, "../commands/review-facts.ts"));
    const once = `import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const end = Date.now() + ${scaledWait(20_000)};
while (!existsSync(join(process.env.CASE, "wrote"))) {
  if (Date.now() > end) throw new Error("landCheck never wrote");
  await new Promise((r) => setTimeout(r, 20));
}
`;
    const ciFile = join(at, "tier.mjs");
    writeFileSync(
      ciFile,
      `import { execFileSync } from "node:child_process";
${once}const head = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
const note = "of " + process.env.RISA_LANDING_BRANCH + " at " + head;
writeFileSync(process.argv[process.argv.indexOf("--answer") + 1], JSON.stringify({ result: "passed", note, findings: [], others: [] }));
`,
    );
    writeFileSync(
      reviewFile,
      `import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { repoHere } from ${facts};
const note = "read " + readFileSync(join(repoHere(), "src/two.txt"), "utf8").trim();
writeFileSync(process.argv[process.argv.indexOf("--answer") + 1], JSON.stringify({ result: "passed", note, findings: [], others: [] }));
`,
    );
    on(
      "land",
      `git log -1 --format=%s > "$CASE/landed"; git status --porcelain >> "$CASE/landed"; cat src/two.txt >> "$CASE/landed"`,
    );
    const r = await land([], { reviewFile, ciFile });
    expect(r.code, r.text).toBe(0);
    expect(r.text).toContain("read two");
    expect(r.text).toContain(`of prd/t at ${tip()}`);
    expect(readFileSync(join(kase, "seen"), "utf8")).toBe("two\n");
    expect(readFileSync(join(kase, "landed"), "utf8")).toBe("change src/two.txt\ntwo\n");
    expect(readdirSync(join(main, ".loops")).filter((f) => f.startsWith(".land-"))).toEqual([]);
  });

  it("a hook the trunk brought in is asked of the synced commit", async () => {
    const raw = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    const text = (hooks) => JSON.stringify({ ...raw, hooks });
    commit(main, "risa.json", text({}));
    git(wt, "merge", "-q", "--no-edit", "dev");
    commit(main, "risa.json", text({ landCheck: `touch ${join(kase, "asked")}` }));
    env.RISA_CONFIG = env.RISA_CONFIG_FOUND = join(wt, "risa.json");
    on("sync", "git merge -q --no-edit dev");
    const r = await land(["--stop-at-ready"]);
    expect(r.code, r.text).toBe(0);
    expect(existsSync(join(kase, "asked"))).toBe(true);
  });

  it("a doc over its budget in a commit made meanwhile refuses nothing", async () => {
    const hook = join(at, "budget.sh");
    const script = `while (($#)); do [[ $1 != --head ]] || head=$2; [[ $1 != --repo ]] || repo=$2; shift; done
(($(git -C "$repo" show "$head:guide.md" | wc -c) <= 5)) || { echo "guide.md is over"; exit 1; }
`;
    writeFileSync(hook, script);
    hooks({ docBudget: `bash ${hook} "$@"` });
    commit(wt, "guide.md", "one\n");
    on("sync", `cd ${wt}; echo 'far too long' > guide.md; git commit -qam later`);
    const r = await land();
    expect(r.code, r.text).toBe(0);
  });
});

describe("run again", () => {
  it("a tip already reviewed asks no second review and no second pr: --stop-at-ready doesn't land it, the next call does, on its record's goals, each saying when the record answered none", async () => {
    const reviewed = (goals) =>
      recordVerdict(env.RISA_SKEPTIC_DIR, {
        ...{ kind: "code", verdict: "go", why: "holds up", topic: "t", tip: tip(), round: 1, goals },
      });
    const more = { goals: () => ["it glows"] };
    // A child that gives an older record's blockers back has none either.
    answers("review", FAILED("src/two.txt:1", "adds twice"));
    expect((await land([], more)).text).toMatch(/it glows: NOT ANSWERED/);
    writeFileSync(join(kase, "calls"), "");
    reviewed([]);
    const ready = await land(["--stop-at-ready"], more);
    expect(ready.code, ready.text).toBe(0);
    expect(ready.text).toMatch(/it glows: NOT ANSWERED/);
    expect(calls()).not.toContain("land");
    reviewed([{ n: 1, goal: "it glows", state: "met", evidence: "src/two.txt:1 says so" }]);
    const r = await land([], more);
    expect(r.code, r.text).toBe(0);
    // In the report, and again after the landing.
    expect(r.text.split("src/two.txt:1 says so")).toHaveLength(3);
    expect(readFileSync(join(kase, "calls"), "utf8")).not.toContain("review start");
    // The refused call never came to it.
    expect(calls().filter((c) => c === "pr")).toHaveLength(1);
    expect(calls()).toContain("land");
  });

  it("where GitHub's copy can't be read before the PR step, git's reason is said and the tip is pushed again (RISA-6226)", async () => {
    git(wt, "push", "-q", "origin", "prd/t");
    writeFileSync(join(kase, "pr-open"), "");
    const real = runGroup("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
    const refused = `#!/bin/sh
[ "$1" != ls-remote ] || { echo "fatal: the line is down" >&2; exit 128; }
exec "${real}" "$@"
`;
    writeFileSync(join(at, "bin/git"), refused, { mode: 0o755 });
    const r = await land(["--stop-at-ready"]);
    expect(r.code, r.text).toBe(0);
    expect(r.text).toEqual(lineWith(/the line is down.*pushed again/));
    expect(calls()).toContain("pr");
  });

  it("reads the goals from the skeptic's command, and a failed read is a review not run, never no goals", async () => {
    commit(
      wt,
      "plans/t-prd.md",
      "# t\n\n## Card\n\nAsk a7 · answered: \"Build it\"\n\n> Card: t\n>\n> How we'll know it's solved: it glows; it is quiet\n",
    );
    commit(
      wt,
      "plans/t-plan.md",
      "# Plan\n\n| Part | Title | Wave | State | Merge |\n| - | - | - | - | - |\n| 1 | A | 1 | done | |\n\n## Part 1: A\n",
    );
    expect(goalsIn("t", tip(), { cwd: wt, env })).toEqual(["it glows", "it is quiet"]);
    const goals = (_topic, ...of) => goalsIn("no-such", ...of);
    const r = await land([], { goals });
    expect(r.code).not.toBe(0);
    expect(r.text).toMatch(/no-such's goals can't be read: .*plan at/);
    expect(calls()).not.toContain("land");
  });
});

describe("past round-3 blockers (RISA-4727)", () => {
  const blocked = (round, topic = "t") =>
    recordVerdict(env.RISA_SKEPTIC_DIR, {
      ...{ kind: "code", verdict: "blockers", why: "no", topic, tip: tip(), round },
      findings: [{ level: "blocker", where: "src/two.txt:1", what: "it adds twice" }],
    });
  beforeEach(() => {
    on("land", `printf '%s|' "$@" > "$CASE/landed"`);
    answers("review", { result: "failed", note: "the user's call" });
  });
  const landed = () => readFileSync(join(kase, "landed"), "utf8");

  it("the user's word passes the code review alone, and land is told", async () => {
    blocked(3);
    commit(wt, "src/two.txt", "fixed\n");
    expect((await land()).code).toBe(1);
    answers("tests", FAILED("src/two.test.mjs", "expected 2"));
    expect((await land(["--by-user"])).code).toBe(1);
    answers("tests", {});
    expect(existsSync(join(kase, "landed"))).toBe(false);
    expect((await land(["--by-user"])).code).toBe(0);
    expect(landed()).toBe("land|t|--by-user|-m|feat(t): two|");
  });

  it("with a round left, the word passes nothing", async () => {
    blocked(2);
    commit(wt, "src/two.txt", "fixed\n");
    expect((await land(["--by-user"])).code).toBe(1);
    expect(calls()).toContain("review");
    expect(calls()).not.toContain("land");
  });

  it("a hotfix's land gets the word beside --no-review", async () => {
    wt = join(main, ".loops/hotfix-lamp");
    git(main, "worktree", "add", "-q", "-b", "hotfix/lamp", wt, "dev");
    commit(wt, "src/lamp.txt", "on\n");
    blocked(3, "hotfix-lamp");
    commit(wt, "src/lamp.txt", "steady\n");
    const r = await land(["--by-user"], {}, "hotfix/lamp");
    expect(r.code, r.text).toBe(0);
    expect(landed()).toBe("land|hotfix/lamp|--pr|--no-review|--by-user|-m|feat(t): two|");
  });

  describe("on an order of the user's (RISA-5627)", () => {
    const READERS = { coordinator: null, skeptic: "claude-fable-5-2" };
    const say = (reader, over = {}) =>
      recordVerdict(env.RISA_SKEPTIC_DIR, {
        ...{ kind: "land", verdict: "go", why: "it holds", action: "past-rounds", topic: "t", tip: tip() },
        ...{ reader, model: READERS[reader], ...over },
      });
    const all = () => Object.keys(READERS).map((reader) => say(reader).id);
    const spent = () => {
      blocked(3);
      commit(wt, "src/two.txt", "fixed\n");
    };
    beforeEach(() => {
      on("land", `printf '%s|' "$@" > "$CASE/landed"; printf '%s' "$RISA_LAND_ORDER" > "$CASE/word"`);
      on("ask", `printf '%s|' "$@" > "$CASE/told"`);
    });
    const refused = async (why, more = {}) => {
      const r = await land(["--order", "p9"], more);
      expect(r.code, r.text).toBe(1);
      expect(r.text).toContain(why);
      expect(calls()).not.toContain("land");
    };

    it("lands on both yeses to its tip, as on the user's word, and the report is told the order and each", async () => {
      spent();
      const ids = all();
      const r = await land(["--order", "p9"]);
      expect(r.code, r.text).toBe(0);
      expect(landed()).toBe("land|t|--by-user|-m|feat(t): two|");
      expect(readFileSync(join(kase, "word"), "utf8")).toBe("p9");
      const told = readFileSync(join(kase, "told"), "utf8");
      for (const said of ["prd/t", "order p9", ...ids]) expect(told).toContain(said);
    });

    it("says so when the user couldn't be told of it, and tells them nothing where it didn't land", async () => {
      spent();
      all();
      on("ask", "echo 'the hub is down' >&2; exit 1");
      const r = await land(["--order", "p9"]);
      expect(r.code, r.text).toBe(0);
      expect(r.text).toEqual(lineWith(/^\s*NOT TOLD\b.*\bhub\b/));
      on("ask", "echo 'a9 Queued on this machine'");
      expect((await land(["--order", "p9"])).text).toContain("Queued on this machine");
      on("land", "exit 1");
      expect((await land(["--order", "p9"])).text).not.toMatch(/user's report|TOLD/);
    });

    it("lands a hotfix on both yeses under its own topic, Codex's review passed over only when it is out of credits (RISA-5767)", async () => {
      wt = join(main, ".loops/hotfix-lamp");
      git(main, "worktree", "add", "-q", "-b", "hotfix/lamp", wt, "dev");
      commit(wt, "src/lamp.txt", "on\n");
      blocked(3, "hotfix-lamp");
      commit(wt, "src/lamp.txt", "steady\n");
      const fix = () => land(["--order", "p9"], {}, "hotfix/lamp");
      all();
      const none = await fix();
      expect(none.code, none.text).toBe(1);
      expect(none.text).toContain("no yes from the coordinator");
      for (const reader of Object.keys(READERS)) say(reader, { topic: "hotfix-lamp" });
      const r = await fix();
      expect(r.code, r.text).toBe(0);
      expect(landed()).toBe("land|hotfix/lamp|--pr|--by-user|-m|feat(t): two|");
      expect(readFileSync(join(kase, "word"), "utf8")).toBe("p9");
      expect(readFileSync(join(kase, "told"), "utf8")).toContain("hotfix/lamp");
    });

    it("refuses before any work with a round left, a yes missing or an order that doesn't hold", async () => {
      blocked(2);
      commit(wt, "src/two.txt", "fixed\n");
      await refused("still to run");
      blocked(3);
      commit(wt, "src/two.txt", "fixed again\n");
      say("coordinator");
      await refused("a Fable skeptic");
      say("skeptic");
      await refused("it was dropped", { orderRefused: () => "it was dropped" });
      expect(calls()).not.toContain("tests");
    });

    it("a yes stands past a plain merge of the trunk, never past a commit, docs or tests alone", async () => {
      spent();
      all();
      commit(main, "src/other.txt", "theirs\n");
      git(wt, "merge", "-q", "--no-ff", "-m", "Merge dev", "dev");
      expect((await land(["--order", "p9", "--stop-at-ready"])).code).toBe(0);
      commit(wt, "notes.md", "more\n");
      await refused("no yes from the coordinator");
      // Taken back, the tree is the approved one again, the trunk unmoved since; no merge is on top.
      all();
      commit(wt, "notes.md", "yet more\n");
      git(wt, "revert", "--no-edit", "HEAD");
      await refused("no yes from the coordinator");
    });

    it("a yes stands past the landing's own commit of the trunk's CI list, never past an edit of one (RISA-6126)", async () => {
      spent();
      const [list] = ciListPaths();
      commit(main, list, "RISA-1 theirs\n");
      all();
      git(wt, "checkout", "-q", "dev", "--", list);
      git(wt, "commit", "-qm", "take dev's CI lists");
      const r = await land(["--order", "p9", "--stop-at-ready"]);
      expect(r.code, r.text).toBe(0);
      commit(wt, list, "RISA-2 ours\n");
      await refused("no yes from the coordinator");
      // An empty commit takes no list.
      all();
      git(wt, "commit", "-q", "--allow-empty", "-m", "nothing");
      await refused("no yes from the coordinator");
    });

    it("asks again before it merges: a no, or an order dropped, while the checks ran", async () => {
      blocked(2);
      spent();
      all();
      let asked = 0;
      // An override recorded meanwhile would pass the review: the order named is still what it lands on.
      await refused("it was dropped", {
        orderRefused: () => {
          if (++asked > 1) return "it was dropped";
          recordVerdict(env.RISA_SKEPTIC_DIR, {
            ...{ kind: "code", verdict: "override", why: "RISA-9: filed", topic: "t", tip: tip(), repo: wt },
          });
          return null;
        },
      });
      expect(asked).toBe(2);
      await refused("said no", {
        orderRefused: () => {
          if (++asked === 3) say("skeptic", { verdict: "no" });
          return null;
        },
      });
    });
  });
});

describe("handing back", () => {
  it("--local-check goes to the tests' check and to land, its order asked as one that covers the project (RISA-6077)", async () => {
    on("land", `printf '%s|' "$@" > "$CASE/landed"`);
    // A project whose store goes by another name: an order names it by that one.
    const raw = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    env.RISA_CONFIG = join(at, "risa.json");
    writeFileSync(
      env.RISA_CONFIG,
      JSON.stringify({ ...raw, inbox: { ...raw.inbox, repo: join(at, "inbox"), file: "harbor.md" } }),
    );
    const ciFile = join(at, "told-local.mjs");
    writeFileSync(
      ciFile,
      `import { writeFileSync } from "node:fs";
const args = process.argv.slice(2);
writeFileSync(process.env.CASE + "/told-tests", args.join("|"));
writeFileSync(args[args.indexOf("--answer") + 1], JSON.stringify({ result: "passed", note: "ok", findings: [], others: [] }));
`,
    );
    const asked = [];
    const orderRefused = (order, { standing }) => (asked.push([order, standing]), null);
    const r = await land(["--local-check", "p9"], { ciFile, orderRefused });
    expect(r.code, r.text).toBe(0);
    expect(asked).toEqual([["p9", "harbor"]]);
    expect(readFileSync(join(kase, "told-tests"), "utf8")).toContain(`--local-check|p9|--home|${wt}`);
    expect(readFileSync(join(kase, "landed"), "utf8")).toContain("--local-check|p9|");

    const no = await land(["--local-check", "p9"], { orderRefused: () => "it was dropped" });
    expect(no.code).toBe(1);
    expect(no.text).toContain("it was dropped");
  });

  const syncs = `echo made > made.txt; git add made.txt; git commit -qm "a sync's merge"`;

  it("a failed check moves an idle builder's branch up to the synced commit the static check was asked of, with nothing a check committed, its packages installed again as the lockfile moved; the next call lands from its new commit, with no forced push, its report holding both attempts' times", async () => {
    const before = tip();
    on(
      "sync",
      `[[ -e made.txt ]] || { echo made > made.txt; echo lock > pnpm-lock.yaml; git add made.txt pnpm-lock.yaml; git commit -qm "a sync's merge"; }`,
    );
    hooks({ landCheck: 'git -C "$1" commit -q --allow-empty -m stray' });
    answers("tests", FAILED("ci", "a unit test failed"));
    expect((await land()).code).toBe(1);
    const asked = readFileSync(join(kase, "asked-static"), "utf8");
    expect(asked).toMatch(/--tip [0-9a-f]{40} /);
    expect(asked).not.toContain(before);
    const installs = () => readFileSync(join(kase, "installs"), "utf8").trim().split("\n");
    expect(installs()).toEqual(Array(2).fill(`${tree()} install --frozen-lockfile`));
    expect(git(wt, "log", "-1", "--format=%s")).toBe("a sync's merge");
    expect(git(wt, "rev-parse", "HEAD~1")).toBe(before);
    gone();
    const next = commit(wt, "src/three.txt", "three\n");
    answers("tests", {});
    on("land", `git rev-parse HEAD > "$CASE/landed"`);
    const r = await land();
    expect(r.code, r.text).toBe(0);
    expect(r.text).toContain("attempt 1:");
    expect(r.text).toContain("attempt 2:");
    expect(installs()).toHaveLength(3);
    expect(calls().filter((c) => c === "pr")).toHaveLength(2);
    expect(readFileSync(join(kase, "landed"), "utf8").trim()).toBe(next);
    expect(git(main, "ls-remote", "origin", "refs/heads/prd/t")).toContain(next);
  });

  it("a builder that committed meanwhile keeps its branch, and the next landing holds what the failed one pushed", async () => {
    on("sync", `[[ -e made.txt ]] || { ${syncs}; }`);
    answers("tests", FAILED("ci", "a unit test failed"));
    let own = "";
    const more = {
      out: (l) => l.startsWith("check-and-land: Codex") && (own = commit(wt, "src/three.txt", "3\n")),
    };
    expect((await land([], more)).code).toBe(1);
    expect(tip()).toBe(own);
    const pushed = git(main, "rev-parse", "landing/prd/t");
    answers("tests", {});
    const r = await land();
    expect(r.code, r.text).toBe(0);
    for (const sha of [own, pushed]) expect(git(wt, "merge-base", sha, "HEAD")).toBe(sha);
    gone();
  });
});

it("a code review started in the landing's worktree is told the session of the builder's, known by its folder alone", async () => {
  const sessions = join(at, "sessions");
  const started = new Date(Date.now() - process.uptime() * 1000).toISOString();
  const record = { dir: wt, pid: process.pid, started, kind: "prd", cli: "codex" };
  write(sessions, "prd-t.json", JSON.stringify(record));
  const own = { ...env, RISA_SESSIONS_DIR: sessions };
  const launch = JSON.stringify(join(import.meta.dirname, "../commands/reviewer-launch.ts"));
  // The reviewer's own choice: whose work it checks, asked where the review runs.
  const reviewFile = join(at, "author.mjs");
  writeFileSync(
    reviewFile,
    `import { writeFileSync } from "node:fs";
import { authorsOf } from ${launch};
const note = "by " + authorsOf({ kind: "code", topic: "t" }, process.env).join();
writeFileSync(process.argv[process.argv.indexOf("--answer") + 1],
  JSON.stringify({ result: "passed", note, findings: [], others: [] }));
`,
  );
  for (const name of ["RISA_SESSION", "RISA_SESSION_NAME", "RISA_SESSION_PID", "RISA_NO_SESSION"])
    delete own[name];
  expect(callerSession(main, own, wt)).toBe("prd-t");
  const r = await land(["--stop-at-ready"], { env: own, reviewFile });
  expect(r.code, r.text).toBe(0);
  expect(r.text).toContain("by codex");
});

describe("the static check", () => {
  const leases = () => calls().filter((c) => c === "lease").length;
  const formatted = () =>
    readFileSync(join(kase, "calls"), "utf8")
      .split("\n")
      .filter((l) => l.startsWith("prettier"));
  /** The project's Prettier, as its install would leave it in the landing's worktree. */
  const fakePrettier = () =>
    write(
      join(at, "bin"),
      "pnpm",
      `#!/bin/sh
mkdir -p node_modules/.bin
printf '#!/bin/sh\necho "prettier $*" >> "$CASE/calls"\n[ ! -e "$CASE/unformatted" ]\n' > node_modules/.bin/prettier
chmod +x node_modules/.bin/prettier
`,
    );

  /** In a lease's script: drops its words up to the command's, and fails when no -- parts them. */
  const TO_COMMAND = 'while [ $# -gt 0 ] && [ "$1" != -- ]; do shift; done; [ $# -gt 0 ] || exit 9; shift';

  it("says how long it took, and its wait for a lease alone, however short and of a check that failed too (RISA-5849, RISA-5959)", async () => {
    expect(tookLine("static check", 40, 0)).toMatch(/40 s$/);
    expect(tookLine("static check", 4, 4)).toBe(null);
    // The clock stands still but for two moments: 40 s go by while the branch's changes are read, before
    // the lease is asked for, and 20 s from there to the check's end. Its turn came 4 s after the asking.
    const start = 1_800_000_000;
    const real = runGroup("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
    const slow = `#!/bin/sh
case "$*" in *"diff --name-only --no-renames "*...HEAD) touch "$CASE/own-read" ;; esac
exec "${real}" "$@"
`;
    writeFileSync(join(at, "bin/git"), slow, { mode: 0o755 });
    on(
      "lease",
      `${TO_COMMAND}; : > "$4"
perl -e 'utime ${start + 44}, ${start + 44}, shift' "$4"; touch "$CASE/checked"; exit 2`,
    );
    const past = (/** @type {string} */ mark) => existsSync(join(kase, mark));
    vi.spyOn(Date, "now").mockImplementation(
      () => (start + (past("checked") ? 60 : past("own-read") ? 40 : 0)) * 1000,
    );
    const lines = [];
    // What the step's start is: nothing read the branch's changes before it.
    const early = [];
    const out = (/** @type {string} */ line) => {
      lines.push(line);
      if (line === "check-and-land: static check") early.push(past("own-read"));
    };
    expect((await land([], { out })).code).toBe(1);
    expect(early).toEqual([false]);
    expect(lines.find((l) => l.includes("static check: took"))).toMatch(/took 60 s, 4 s of it waiting/);
  });

  it("leaves its wait out of what a slow look-up of the open PR says of its time (RISA-5960)", async () => {
    git(wt, "push", "-q", "origin", "prd/t");
    writeFileSync(join(kase, "pr-open"), "");
    const slow = GH.replace('"pr list")', '"pr list") touch "$CASE/looked";');
    writeFileSync(join(at, "bin/gh"), slow, { mode: 0o755 });
    // The clock stands still but for the look-up, which takes 40 s. Its turn, by its mark, came a minute
    // after it asked, so any of that wait counted in the look-up's time shows.
    const start = 1_800_000_000;
    on("lease", `${TO_COMMAND}; "$@" && perl -e 'utime ${start + 60}, ${start + 60}, shift' "$4"`);
    vi.spyOn(Date, "now").mockImplementation(
      () => (start + (existsSync(join(kase, "looked")) ? 40 : 0)) * 1000,
    );
    const r = await land(["--stop-at-ready"]);
    expect(r.code, r.text).toBe(0);
    expect(calls()).not.toContain("pr");
    expect(r.text).toEqual(lineWith(/^check-and-land: pr: .*\b40 s$/));
  });

  // RISA-4719
  it("that passed on this tip isn't run again; after a commit, or a failure, it is, its lease told how long it takes by its last runs without their wait (RISA-5869)", async () => {
    on("lease", "exit 1");
    await land(["--stop-at-ready"]);
    // The mark its command makes once its turn has come, put back 100 s: the time is read from that alone.
    on(
      "lease",
      `printf '%s\\n' "$*" >> "$CASE/leased"; ${TO_COMMAND}
[ ! -e "$4" ] || exit 9; "$@"; rc=$?; perl -e 'utime time - 100, time - 100, shift' "$4"; exit $rc`,
    );
    await land(["--stop-at-ready"]);
    expect(leases()).toBe(2);
    const held = events().find((e) => e.kind === "land-static")?.held;
    expect(held).toBeGreaterThanOrEqual(100);
    expect((await land(["--stop-at-ready"])).code).toBe(0);
    expect(leases()).toBe(2);
    commit(wt, "src/two.txt", "more\n");
    await land(["--stop-at-ready"]);
    expect(leases()).toBe(3);
    const [first, second] = readFileSync(join(kase, "leased"), "utf8").split("\n");
    expect(first).not.toContain("--expect");
    expect(second).toContain(`--expect ${held}`);

    const ran = (/** @type {number} */ s, cmd = "x") => ({ kind: "land-static", cmd, held: s });
    expect(expectedOf([ran(900), ...[60, 50, 70, 40, 30].map((s) => ran(s)), ran(800, "y")], "x")).toEqual([
      "--expect",
      "70",
    ]);
  });

  // RISA-5774
  it("is GitHub's where its run makes it, the tests told so and none recorded as passed; isn't run where the builder's worktree records a full check of this tip, whole (RISA-6013); and runs here when whose it is can't be told", async () => {
    const ciFile = join(at, "told.mjs");
    writeFileSync(
      ciFile,
      `import { writeFileSync } from "node:fs";
const note = "static: " + process.argv.includes("--static");
writeFileSync(process.argv[process.argv.indexOf("--answer") + 1], JSON.stringify({ result: "passed", note, findings: [], others: [] }));
`,
    );
    const { checked } = sharedNames(JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8")));
    const recorded = (line) => writeFileSync(join(git(wt, "rev-parse", "--absolute-git-dir"), checked), line);
    answers("static-by", { github: true, why: "the unit run on GitHub makes it" });
    recorded(`${tip()} full dev\n`);
    const passed = await land(["--stop-at-ready"]);
    expect(passed.code, passed.text).toBe(0);
    expect(passed.text).toContain("already passed a full check");
    expect(existsSync(join(kase, "asked-static"))).toBe(false);

    recorded(`${tip()} full --capped\n`);
    // None of it is recorded, so the next call has it all to do again.
    const mark = events().filter((e) => e.kind === "land-static").length;
    on("lease", "exit 1");
    const left = await land(["--stop-at-ready"], { ciFile });
    expect(left.code, left.text).toBe(0);
    expect(left.text).toContain("static: true");
    expect(leases()).toBe(0);
    expect(events().filter((e) => e.kind === "land-static")).toHaveLength(mark);

    on("lease", "exit 0");
    writeFileSync(join(kase, "static-by.json"), "no answer");
    const here = await land(["--stop-at-ready"], { ciFile });
    expect(here.code, here.text).toBe(0);
    expect(here.text).toContain("can't be told");
    expect(here.text).toContain("static: false");
    expect(leases()).toBe(1);
  });

  it("is only the docs' format once a tip that passed it has nothing but docs since; code beside them, or tooling's docs, run it whole (RISA-5751)", async () => {
    fakePrettier();
    commit(wt, ".gitignore", ".loops/\nnode_modules/\n");
    commit(wt, "notes.md", "gone soon\n");
    expect((await land(["--stop-at-ready"])).code).toBe(0);
    expect(leases()).toBe(1);

    git(wt, "rm", "-q", "notes.md");
    commit(wt, "docs/garden.md", "one\n");
    writeFileSync(join(kase, "unformatted"), "");
    const bad = await land(["--stop-at-ready"]);
    expect([bad.code, bad.text.includes("static.log")]).toEqual([1, true]);
    rmSync(join(kase, "unformatted"));
    expect((await land(["--stop-at-ready"])).code).toBe(0);
    const once = "prettier --check --ignore-unknown docs/garden.md";
    expect(formatted()).toEqual([once, once]);
    expect(leases()).toBe(1);

    write(wt, "docs/garden.md", "two\n");
    git(wt, "add", "docs/garden.md");
    commit(wt, "src/two.txt", "more\n");
    await land(["--stop-at-ready"]);
    expect(leases()).toBe(2);
    expect(formatted()).toHaveLength(2);
    const plain = (/** @type {string[]} */ ...files) => plainDocs(files, env, wt);
    expect(plain("docs/garden.md", "notes.md")).toBe(true);
    for (const own of ["loops/docs/garden.md", "CHANGELOG.md", "src/two.txt"])
      expect(plain("docs/garden.md", own), own).toBe(false);
  });
});

describe("a hotfix", () => {
  beforeEach(() => {
    wt = join(main, ".loops/hotfix-lamp");
    git(main, "worktree", "add", "-q", "-b", "hotfix/lamp", wt, "dev");
    commit(wt, "src/lamp.txt", "on\n");
    on("land", `printf '%s|' "$@" > "$CASE/landed"`);
  });
  const landed = () =>
    existsSync(join(kase, "landed"))
      ? readFileSync(join(kase, "landed"), "utf8").split("|").slice(1, -1)
      : null;
  const fix = (args = [], more = {}) => land(args, more, "hotfix/lamp");
  const go = () =>
    recordVerdict(env.RISA_SKEPTIC_DIR, {
      ...{ kind: "code", verdict: "go", why: "holds up", topic: "hotfix-lamp", tip: tip(), round: 1 },
    });

  it("an agent's lands through its PR in one call, with no plan and no builder's row asked for", async () => {
    const r = await fix([], { isBuilder: () => false });
    expect(r.code, r.text).toBe(0);
    expect(landed()).toEqual(["hotfix/lamp", "--pr", "-m", "feat(t): two"]);
    expect(calls()).not.toContain("backlog");
    expect(calls().filter((c) => c === "land")).toHaveLength(1);
  });

  it("the user's stops at ready, its code review knowing it for a hotfix in the landing's worktree; with --pr it lands, with no second review and no second pr", async () => {
    const facts = JSON.stringify(join(import.meta.dirname, "../commands/review-facts.ts"));
    const config = JSON.stringify(join(import.meta.dirname, "../config/config.ts"));
    const reviewFile = join(at, "knows.mjs");
    writeFileSync(
      reviewFile,
      `import { writeFileSync } from "node:fs";
import { isHotfix } from ${facts};
import { loadConfig } from ${config};
const note = "a hotfix: " + isHotfix(process.argv[2], loadConfig().config);
writeFileSync(process.argv[process.argv.indexOf("--answer") + 1],
  JSON.stringify({ result: "passed", note, findings: [], others: [] }));
`,
    );
    const users = { usersHotfix: () => true, reviewFile };
    const first = await fix([], users);
    expect(first.code, first.text).toBe(0);
    expect(first.text).toContain("a hotfix: true");
    expect(first.text).toContain("--pr");
    expect(landed()).toBeNull();
    // In the copy it reads beside a landCheck too, which is on no branch.
    hooks({ landCheck: "true" });
    const ready = await fix(["--pr", "--stop-at-ready"], users);
    expect(ready.code, ready.text).toBe(0);
    expect(ready.text).toContain("a hotfix: true");
    expect(landed()).toBeNull();
    go();
    writeFileSync(join(kase, "calls"), "");
    const r = await fix(["--pr"], users);
    expect(r.code, r.text).toBe(0);
    expect(r.text).not.toContain("a hotfix: true");
    expect(landed()).toContain("--pr");
    expect(calls()).not.toContain("pr");
  });

  it("blockers of its code review stop it, though Codex is clean; its second attempt counts as the second, and lands with --no-review where Codex is out of credits, and only then", async () => {
    answers("review", FAILED("src/lamp.txt:1", "it flickers"));
    const r = await fix();
    expect(r.code).toBe(1);
    expect(r.text).toContain("it flickers");
    expect(landed()).toBeNull();
    answers("review", {});
    commit(wt, "src/lamp.txt", "steady\n");
    on("review", `echo '{"state":"out-of-credits","findings":[]}'; exit 4`);
    const fixed = await fix();
    expect(fixed.code, fixed.text).toBe(0);
    expect([...new Set(events().map((e) => e.attempt))]).toEqual([1, 2]);
    expect(landed()).toContain("--no-review");
    expect(fixed.text).toContain("Codex: no review");
    expect(fixed.text).not.toContain("Codex: passed");
    on("review", `echo '{"state":"no-environment","findings":[]}'; exit 5`);
    on("land", `printf '%s|' "$@" > "$CASE/landed"; exit 3`);
    expect((await fix()).code).toBe(3);
    expect(landed()).not.toContain("--no-review");
    on("review", `echo '{"state":"not-needed"}'`);
    expect((await fix()).text).toContain("Codex: not asked");
  });

  it("is refused outside its worktree, and --pr on a topic", async () => {
    expect((await fix([], { dir: main })).code).toBe(1);
    const topic = await land(["--pr"], { dir: join(main, ".loops/t") });
    expect(topic.code).toBe(1);
    expect(calls()).toEqual([]);
  });
});

describe("the small findings", () => {
  /** A go recorded on the tip, with a follow-up for each of WHAT. */
  const reviewed = (...what) =>
    recordVerdict(env.RISA_SKEPTIC_DIR, {
      ...{ kind: "code", verdict: "go", why: "holds up", topic: "t", tip: tip(), round: 1 },
      findings: what.map((w, i) => ({ level: "follow-up", where: `src/two.txt:${i + 1}`, what: w })),
    }).id;
  const adds = () =>
    readFileSync(join(kase, "calls"), "utf8")
      .split("\n")
      .filter((l) => l.startsWith("backlog add"));

  it("are filed once landed, but those --fixed named on an earlier call; a refused landing files none", async () => {
    const id = reviewed("a long name", "a stray file");
    const ready = await land(["--stop-at-ready", "--fixed", `${id}.1`]);
    expect(ready.code, ready.text).toBe(0);
    expect(ready.text).toContain(`${id}.2`);
    expect(ready.text).not.toContain(`${id}.1 `);
    on("land", "exit 3");
    expect((await land()).code).toBe(3);
    expect(adds()).toEqual([]);
    on("land", "exit 0");
    // Named again with the same command, it is taken as before.
    expect((await land(["--fixed", `${id}.1`])).code).toBe(0);
    expect(adds()).toHaveLength(1);
    expect(adds()[0]).toContain("a stray file --prd t");
  });

  it("of the urgent topic go to the project's bug topic, else to triage: none is urgent (RISA-5863)", async () => {
    wt = join(main, ".loops/fixes-urgent");
    git(main, "worktree", "add", "-q", "-b", "prd/fixes-urgent", wt, "dev");
    commit(wt, "src/two.txt", "two\n");
    recordVerdict(env.RISA_SKEPTIC_DIR, {
      ...{ kind: "code", verdict: "go", why: "holds up", topic: "fixes-urgent", tip: tip(), round: 1 },
      findings: [{ level: "follow-up", where: "src/two.txt:1", what: "a stray file" }],
    });
    const rows = JSON.stringify([{ topic: "fixes-bug", flags: ["standing"] }]);
    on("backlog", `[[ $2 != prd ]] || echo '${rows}'`);
    expect((await land([], {}, "fixes-urgent")).code).toBe(0);
    on("backlog", `[[ $2 != prd ]] || echo '[]'`);
    expect((await land([], {}, "fixes-urgent")).code).toBe(0);
    expect(adds()).toHaveLength(2);
    expect(adds()[0]).toContain("a stray file --prd fixes-bug");
    expect(adds()[1]).not.toContain("--prd");
  });

  it("of a topic that landed whole go to the bug topic, as nothing is built there again (RISA-6291)", async () => {
    reviewed("a long name");
    const rows = JSON.stringify([{ topic: "fixes-bug", flags: ["standing"] }]);
    on("backlog", `[[ $2 != prd ]] || echo '${rows}'`);
    expect((await land([], { takesItems: () => false })).code).toBe(0);
    expect(adds()).toHaveLength(1);
    expect(adds()[0]).toContain("a long name --prd fixes-bug");
  });

  it("are filed too when land merged and then ended non-zero, with its exit code", async () => {
    reviewed("a long name");
    const end = JSON.stringify({ kind: "land-end", branch: "prd/t", landed: true, exit: 5 });
    on("land", `echo '${end}' >> "$RISA_RUN_LOG"; exit 5`);
    expect((await land()).code).toBe(5);
    expect(adds()).toHaveLength(1);
    expect(adds()[0]).toContain("--prd t");
  });

  it("go to the inbox when land merged and stopped short, so its resume can still close the topic", async () => {
    reviewed("a long name");
    const end = JSON.stringify({ kind: "land-end", branch: "prd/t", landed: true, exit: 1 });
    on("land", `echo '${end}' >> "$RISA_RUN_LOG"; exit 1`);
    const cutOff = () => calls().includes("land");
    expect((await land([], { cutOff })).code).toBe(1);
    expect(adds()).toHaveLength(1);
    expect(adds()[0]).not.toContain("--prd");
  });

  it("of Codex that land itself filed are in the report too, though the landing's end follows them (RISA-6054)", async () => {
    const filed = { kind: "land-late", branch: "prd/t", item: "LAMP-7", where: "src/two.txt:1", what: "dim" };
    const end = { kind: "land-end", branch: "prd/t", landed: true, exit: 0 };
    const lines = [filed, end].map((e) => JSON.stringify(e)).join("\n");
    on("land", `echo '${lines}' >> "$RISA_RUN_LOG"`);
    expect((await land()).text).toMatch(/LAMP-7: src\/two\.txt:1: dim/);
  });

  it("that can't be filed leave the landing's exit code, and are named", async () => {
    reviewed("a long name");
    on("backlog", '[[ $2 != add ]] || { echo "the hub said no" >&2; exit 1; }');
    const r = await land();
    expect(r.code).toBe(0);
    expect(r.text).toMatch(/NOT FILED \(the hub said no\).*a long name/);
  });

  it("an unknown id, and a mark that can't be kept, are refused before any work", async () => {
    const id = reviewed("a long name");
    const unknown = await land(["--fixed", `${id}.1,${id}.9`]);
    expect(unknown.code).toBe(1);
    expect(unknown.text).toContain(`${id}.9`);
    env.RISA_RUN_LOG = at;
    expect((await land(["--fixed", `${id}.1`])).code).toBe(1);
    expect(calls()).not.toContain("sync");
  });
});

/** The command as a process of its own in the builder's worktree, with ENV. */
function started(env_ = env) {
  const driver = join(at, "driver.mjs");
  writeFileSync(
    driver,
    `import { runAsProcess } from ${JSON.stringify(join(import.meta.dirname, "check-and-land.ts"))};
const d = JSON.parse(process.argv[2]);
await runAsProcess(["t", "-m", "feat: t"], { ...d, env: process.env, isBuilder: () => true, usersHotfix: () => false, goals: () => [], takesItems: () => true, cutOff: () => false, begun: () => {}, out: (l) => console.log(l) });\n`,
  );
  const o = { cwd: wt, env: env_, stdio: ["ignore", "pipe", "inherit"] };
  const child = spawnGroup(process.execPath, [driver, JSON.stringify(deps())], o);
  let said = "";
  child.stdout.on("data", (d) => (said += d));
  const ended = new Promise((resolve) => child.on("exit", resolve));
  return { child, ended, said: () => said };
}
const comes = async (file) => {
  const until = Date.now() + scaledWait(30_000);
  while (!existsSync(join(kase, file))) {
    if (Date.now() > until) throw new Error(`no ${file}`);
    await new Promise((r) => setTimeout(r, 50));
  }
};

it("an interrupt ends the children it started, then exits", async () => {
  answers("tests", { hang: true });
  const { child, ended } = started();
  await comes("kid");
  const kid = Number(readFileSync(join(kase, "kid"), "utf8"));
  expect(alive(kid)).toBe(true);
  child.kill("SIGTERM");
  expect(await ended).toBe(143);
  expect(alive(kid)).toBe(false);
  expect(calls()).not.toContain("land");
  gone();
});

it("killed outright, it leaves its worktree and its checks; the next call ends and clears them, and lands", async () => {
  answers("tests", { hang: true });
  const { child, ended } = started();
  await comes("kid");
  const kid = Number(readFileSync(join(kase, "kid"), "utf8"));
  child.kill("SIGKILL");
  await ended;
  expect([alive(kid), existsSync(tree())]).toEqual([true, true]);
  answers("tests", {});
  const r = await land();
  expect(r.code, r.text).toBe(0);
  expect(alive(kid)).toBe(false);
  expect(calls()).toContain("land");
  gone();
});

it("a commit the builder took back while a landing that added nothing ran is in no later one", async () => {
  const secret = commit(wt, "src/secret.txt", "secret\n");
  // Before the pull request holds it.
  on("lease", "exit 1");
  const begun = () => {
    git(wt, "reset", "-q", "--hard", "HEAD~1");
    commit(wt, "src/three.txt", "three\n");
  };
  expect((await land([], { begun })).code).toBe(1);
  gone();
  on("lease", "true");
  on("land", `git rev-list HEAD > "$CASE/landed"`);
  const r = await land();
  expect(r.code, r.text).toBe(0);
  expect(readFileSync(join(kase, "landed"), "utf8")).not.toContain(secret);
});

it("killed while landCheck runs, what the hook had committed is in no later landing", async () => {
  hooks({ landCheck: 'git -C "$1" commit -q --allow-empty -m stray; echo $$ > "$CASE/kid"; sleep 600' });
  const { child, ended } = started();
  await comes("kid");
  child.kill("SIGKILL");
  await ended;
  hooks({ landCheck: "true" });
  on("land", `git log --format=%s > "$CASE/landed"`);
  const r = await land();
  expect(r.code, r.text).toBe(0);
  expect(readFileSync(join(kase, "landed"), "utf8")).not.toContain("stray");
  gone();
});

it("a found config is the commit's: an edit of the builder's to its hooks meanwhile changes nothing", async () => {
  const raw = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  const config = (landCheck) => JSON.stringify({ ...raw, hooks: { landCheck } });
  commit(wt, "risa.json", config(`touch ${join(kase, "checked")}`));
  // Asked by the sync, before the hook starts.
  const edited = join(at, "edited.json");
  writeFileSync(edited, config("exit 1"));
  on("sync", `cp ${edited} ${join(wt, "risa.json")}`);
  const found = join(wt, "risa.json");
  const { ended, said } = started({ ...env, RISA_CONFIG: found, RISA_CONFIG_FOUND: found });
  expect(await ended, said()).toBe(0);
  expect(existsSync(join(kase, "checked"))).toBe(true);
  expect(calls()).toContain("land");
});
