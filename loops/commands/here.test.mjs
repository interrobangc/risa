// ./here.ts held to lib.sh (ddd-command-router-1-2, US 4): in one temp repo with a copy of
// loops/, each fixture runs `source loops/shared/lib.sh` and here.ts in the same folder with the
// same environment, and every fact (and every failure's stderr and exit code) must agree.
// The parity test goes when lib.sh does.
import { chmodSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { copyLoops } from "../test-support/test-loops-files.mjs";
import { removeTemp, runGroup, tempDir } from "../test-support/test-temp.mjs";
import { childEnv } from "../test-support/test-env.mjs";

/** git in a process group of its own (runGroup); throws on a non-zero exit, as execFileSync did. */
const gitRun = (/** @type {string[]} */ a) => {
  const r = runGroup("git", a, { encoding: "utf8", limit: 60 });
  if (r.status !== 0) throw new Error(`git ${a.join(" ")}: ${r.status ?? r.signal}\n${r.stderr}`);
  return String(r.stdout);
};
const git = (cwd, ...a) => gitRun(["-C", cwd, ...a]).trim();

const FACTS = [
  "dir",
  "main",
  "loops",
  "env",
  "hereName",
  "nodeDir",
  "topicOf=prd/x",
  "topicOf=slice/x/3",
  "topicOf=x-3",
];

// Each fact, bash's way, printed as here.ts prints several: `== <fact>`, then its lines.
const BASH_FACT = {
  dir: "pwd",
  main: 'p "$main"',
  loops: 'p "$loops"',
  env: 'for v in RISA_MAIN RISA_CONFIG RISA_CONFIG_FOUND RISA_GONE_CWD RISA_SESSIONS_DIR RISA_LANDING_DIR RISA_ASKS_DIR; do printenv "$v" >/dev/null && echo "$v=$(printenv "$v")"; done',
  hereName: 'p "$(here_name)"',
  nodeDir: '_p=$PATH; use_node >/dev/null 2>&1; [[ $PATH == "$_p" ]] || echo "${PATH%%:*}"',
};
const bashFact = (f) => (f.startsWith("topicOf=") ? `p "$(topic_of ${f.slice(8)})"` : BASH_FACT[f]);

let root, main, loops, home, release, machine, env;

/**
 * Runs FACTS both ways in DIR (made gone first when GONE names a folder under it to
 * remove), with ENV's extras; returns [bash, ts], each { out, err, code }.
 */
function both(dir, { extra = {}, facts = FACTS, tool = join(main, "loops"), gone } = {}) {
  const e = { ...env, ...extra };
  for (const [k, v] of Object.entries(extra)) if (v === undefined) delete e[k];
  const enter = gone ? `cd ${JSON.stringify(gone)} && rm -rf ${JSON.stringify(gone)} && ` : "";
  const run = (body) => {
    if (gone) mkdirSync(gone, { recursive: true });
    const r = runGroup("bash", ["-c", enter + body], { cwd: dir, env: e, encoding: "utf8", limit: 60 });
    return { out: r.stdout, err: r.stderr, code: r.status };
  };
  const lib = JSON.stringify(join(tool, "shared/lib.sh"));
  const bash = run(
    `p() { [[ -z $1 ]] || echo "$1"; }; source ${lib} >/dev/null; ` +
      facts.map((f) => (facts.length > 1 ? `echo "== ${f}"; ` : "") + bashFact(f)).join("; "),
  );
  const ts = run(`exec node ${JSON.stringify(join(tool, "commands/here.ts"))} ${facts.join(" ")}`);
  return [bash, ts];
}

const same = (dir, opts) => {
  const [bash, ts] = both(dir, opts);
  expect(bash.code, bash.err).toBe(0);
  expect(ts).toEqual(bash);
  return ts.out;
};

const worktree = (name, branch) => {
  git(main, "worktree", "add", "-q", "-b", branch, join(loops, name));
  return join(loops, name);
};

beforeAll(() => {
  root = realpathSync(tempDir("here-test-"));
  main = join(root, "repo");
  loops = join(main, ".loops");
  home = join(root, "home");
  machine = join(root, "machine.json");
  const nvmBin = join(root, "nvm/versions/node/v22.9.0/bin");
  mkdirSync(nvmBin, { recursive: true });
  mkdirSync(join(root, "outside"), { recursive: true });
  mkdirSync(join(root, "tmp"));
  mkdirSync(home);
  env = childEnv({
    PATH: `${dirname(process.execPath)}:${process.env.PATH}`,
    HOME: home,
    TMPDIR: join(root, "tmp"),
    NVM_DIR: join(root, "nvm"),
    RISA_MACHINE_CONFIG: machine,
    SHLVL: "1",
  });
  gitRun(["init", "-q", "-b", "dev", main]);
  for (const [k, v] of [
    ["user.email", "test@example.com"],
    ["user.name", "Test"],
    ["commit.gpgsign", "false"],
  ])
    git(main, "config", k, v);
  copyLoops(main, { roots: ["loops/commands/here.ts"], extra: ["shared/lib.sh"] });
  writeFileSync(join(main, "risa.json"), readFileSync(FIXTURE_CONFIG, "utf8"));
  writeFileSync(join(main, ".gitignore"), ".loops/\n");
  git(main, "add", "-A");
  git(main, "commit", "-qm", "init");
  writeFileSync(machine, JSON.stringify({ repos: [{ path: main }] }));
  worktree("plan-x", "plan/x");
  worktree("topic", "prd/topic");
  worktree("topic-1", "slice/topic/1");
  mkdirSync(join(loops, "topic-1/sub/deeper"), { recursive: true });
  writeFileSync(join(worktree("plan-nvm", "plan/nvm"), ".nvmrc"), "22\n");
  writeFileSync(join(loops, "plan-x/.nvmrc"), `v${process.versions.node}\n`);
  const both = worktree("both", "plan/both");
  mkdirSync(join(both, ".risa"));
  writeFileSync(join(both, ".risa/config.json"), readFileSync(FIXTURE_CONFIG, "utf8"));
  writeFileSync(join(worktree("badcfg", "plan/badcfg"), "risa.json"), "{ not json\n");
  // An installed copy: loops/ under the temp home's .risa/releases/<version>.
  release = join(home, ".risa/releases/v9.9.9");
  copyLoops(release, { roots: ["loops/commands/here.ts"], extra: ["shared/lib.sh"] });
  writeFileSync(join(release, "risa.json"), readFileSync(FIXTURE_CONFIG, "utf8"));
  return () => removeTemp(root);
});

describe("here.ts against lib.sh", () => {
  it("the main checkout", () => {
    expect(same(main)).toContain(`RISA_CONFIG=${main}/risa.json`);
  });

  it("a .loops/plan-x worktree, its .nvmrc naming this Node", () => {
    expect(same(join(loops, "plan-x"))).toContain("== hereName\nplan-x\n");
  });

  it("a topic's worktree on its prd/ branch, and a slice's on its slice/ branch", () => {
    same(join(loops, "topic"), { facts: [...FACTS, "topicOf=topic"] });
    expect(same(join(loops, "topic-1"), { facts: [...FACTS, "topicOf=topic-1"] })).toContain(
      "== topicOf=topic-1\ntopic\n",
    );
  });

  it("a subfolder of a worktree", () => {
    expect(same(join(loops, "topic-1/sub/deeper"))).toContain("== hereName\ntopic-1\n");
  });

  it("a folder outside any repo, the machine config naming the repo", () => {
    same(join(root, "outside"));
  });

  it("a folder removed after the shell entered it", () => {
    const out = same(join(loops, "topic-1"), { gone: join(loops, "topic-1/gone/inner") });
    expect(out).toContain(`RISA_GONE_CWD=${join(loops, "topic-1/gone/inner")}`);
  });

  it("a RISA_GONE_CWD naming a folder that exists again", () => {
    expect(same(join(loops, "topic"), { extra: { RISA_GONE_CWD: join(root, "outside") } })).not.toContain(
      "RISA_GONE_CWD",
    );
  });

  it("a repo with an .nvmrc nvm has another Node for", () => {
    expect(same(join(loops, "plan-nvm"))).toContain(
      `== nodeDir\n${join(root, "nvm/versions/node/v22.9.0/bin")}\n`,
    );
  });

  it("an installed copy, run for a project the machine config names, and for one it doesn't", () => {
    const tool = join(release, "loops");
    expect(same(join(loops, "topic-1"), { tool })).toContain(`RISA_CONFIG=${loops}/topic-1/risa.json`);
    same(join(loops, "topic-1"), { tool, extra: { RISA_MACHINE_CONFIG: "" } });
    // Under another HOME it is still a release (RISA-5408).
    const other = { RISA_MACHINE_CONFIG: "", HOME: join(root, "outside") };
    expect(same(join(loops, "topic-1"), { tool, extra: other })).toContain(`RISA_MAIN=${main}\n`);
  });

  it("a found RISA_CONFIG inherited from another checkout, and a pinned one", () => {
    const found = { RISA_CONFIG: `${main}/risa.json`, RISA_CONFIG_FOUND: `${main}/risa.json` };
    expect(same(join(loops, "topic-1"), { extra: { ...found, RISA_MACHINE_CONFIG: "" } })).toContain(
      `RISA_CONFIG=${loops}/topic-1/risa.json`,
    );
    expect(same(join(loops, "topic-1"), { extra: { RISA_CONFIG: `${main}/risa.json` } })).toContain(
      `RISA_CONFIG=${main}/risa.json`,
    );
  });

  it("a RISA_SESSIONS_DIR from another project's session gives way; a pin and this repo's own stay", () => {
    const other = join(root, "other");
    mkdirSync(join(other, ".loops/.sessions"), { recursive: true });
    writeFileSync(join(other, "risa.json"), readFileSync(FIXTURE_CONFIG, "utf8"));
    mkdirSync(join(loops, ".sessions"), { recursive: true });
    const sessions = (v, extra = {}) =>
      same(join(loops, "topic-1"), { extra: { RISA_SESSIONS_DIR: v, ...extra } });
    const otherSessions = join(other, ".loops/.sessions");
    expect(sessions(otherSessions)).toContain(`RISA_SESSIONS_DIR=${loops}/.sessions\n`);
    // A temp folder shaped like one, its owner no project: a pin.
    const temp = join(root, "tmp/t1/.loops/.sessions");
    mkdirSync(temp, { recursive: true });
    expect(sessions(temp)).toContain(`RISA_SESSIONS_DIR=${temp}\n`);
    const pin = join(root, "tmp/sessions");
    expect(sessions(pin)).toContain(`RISA_SESSIONS_DIR=${pin}\n`);
    // An unlisted repo (the tool's own repo stands in): nothing found from here, it stays.
    expect(sessions(otherSessions, { RISA_MACHINE_CONFIG: "" })).toContain(
      `RISA_SESSIONS_DIR=${otherSessions}\n`,
    );
    // This repo's own folder by another name (a symlink to the repo) is the same folder.
    symlinkSync(main, join(root, "link"));
    const own = join(root, "link/.loops/.sessions");
    expect(sessions(own)).toContain(`RISA_SESSIONS_DIR=${own}\n`);
  });

  it("every RISA_*_DIR from another project's session gives way: landing journals and asks too (RISA-4213)", () => {
    const other = join(root, "other2");
    mkdirSync(join(other, ".loops"), { recursive: true });
    writeFileSync(join(other, "risa.json"), readFileSync(FIXTURE_CONFIG, "utf8"));
    const extra = {
      RISA_LANDING_DIR: join(other, ".loops/.landing"),
      RISA_ASKS_DIR: join(other, ".loops/.asks"),
    };
    const out = same(join(loops, "topic-1"), { extra });
    expect(out).toContain(`RISA_LANDING_DIR=${loops}/.landing\n`);
    expect(out).toContain(`RISA_ASKS_DIR=${loops}/.asks\n`);
    // A deeper folder under another project's .loops is no project folder: it stays.
    const deep = join(other, ".loops/.landing/sub");
    expect(same(join(loops, "topic-1"), { extra: { RISA_LANDING_DIR: deep } })).toContain(
      `RISA_LANDING_DIR=${deep}\n`,
    );
  });

  it("a RISA_MAIN inherited in a folder outside any repo", () => {
    same(join(root, "outside"), { extra: { RISA_MAIN: main } });
    same(join(root, "outside"), { extra: { RISA_MAIN: main, RISA_MACHINE_CONFIG: "" } });
  });

  it("RISA_MACHINE_CONFIG set empty", () => {
    same(join(loops, "topic-1"), { extra: { RISA_MACHINE_CONFIG: "" } });
  });

  it("a session's worktree, RISA_MAIN inherited, its session named too, starts one git child (RISA-4461, RISA-4482)", () => {
    const stub = join(root, "git-stub");
    mkdirSync(stub, { recursive: true });
    const calls = join(root, "git-calls");
    const real = runGroup("bash", ["-c", "command -v git"], { encoding: "utf8", limit: 60 }).stdout.trim();
    writeFileSync(
      join(stub, "git"),
      `#!/bin/sh\necho "$*" >> ${JSON.stringify(calls)}\nexec ${JSON.stringify(real)} "$@"\n`,
    );
    chmodSync(join(stub, "git"), 0o755);
    const facts = ["main", "env", "hereName", "hereSession"];
    const r = runGroup(process.execPath, [join(main, "loops/commands/here.ts"), ...facts], {
      cwd: join(loops, "topic-1"),
      env: { ...env, PATH: `${stub}:${env.PATH}`, RISA_MAIN: main },
      encoding: "utf8",
      limit: 60,
    });
    expect(r.stderr).toBe("");
    expect(r.stdout).toContain("== hereName\ntopic-1\n== hereSession\nprd-topic\n");
    const started = readFileSync(calls, "utf8").trim().split("\n");
    expect(started, started.join("; ")).toHaveLength(1);
  });

  it("a checkout holding both config forms: the refusal, its lines and code", () => {
    const listed = both(join(loops, "both"), { facts: ["main"] });
    expect(listed[1]).toEqual(listed[0]);
    expect(listed[0].code).toBe(2);
    expect(listed[0].err).toMatch(/^machine\.mjs: .*two project configs/);
    const installed = both(join(loops, "both"), {
      facts: ["main"],
      tool: join(release, "loops"),
      extra: { RISA_MACHINE_CONFIG: "" },
    });
    expect(installed[1]).toEqual(installed[0]);
    expect(installed[0].code).toBe(1);
  });

  it("a machine config that isn't JSON, and a project config that doesn't load", () => {
    const bad = join(root, "bad-machine.json");
    writeFileSync(bad, "{ nope");
    const m = both(main, { facts: ["main"], extra: { RISA_MACHINE_CONFIG: bad } });
    expect(m[1]).toEqual(m[0]);
    expect([m[0].code, m[0].err]).toEqual([2, expect.stringMatching(/^machine config: .*not JSON/)]);
    const c = both(join(loops, "badcfg"), { facts: ["main"] });
    expect(c[1]).toEqual(c[0]);
    expect([c[0].code, c[0].err]).toEqual([
      1,
      expect.stringMatching(/not JSON.*\nlib\.sh: the project config didn't load\n$/s),
    ]);
  });
});
