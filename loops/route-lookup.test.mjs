// How bin/risa and prd.sh find a command's route (RISA-1902), moved from the route record's
// test when its golden went (RISA-2879): bin/risa falls back to nvm's Node 24 when the first
// node can't run the lookup, a nested risa looks its own command up, prd.sh refuses what it
// can't look up or start, `land --help` starts nothing and `ready` shows the notice board
// once first. A temp git repo with the sample config, bin/risa and the loops/ files prd.sh
// reaches (copyLoops), every pass and front entry's file a stub that prints its path,
// arguments and RISA_* variables. Checked by exit code, what ran and data, never wording.
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { routes } from "./routes.ts";
import { SAMPLE_CONFIG } from "./sample-project/repo.mjs";
import { copyLoops } from "./test-support/test-loops-files.mjs";
import { runGroup, testTempDir } from "./test-support/test-temp.mjs";
import { commandUsage } from "./usage.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const ARGS = ["alpha", "--beta"];
const sample = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
/** The help text's names for the sample config. */
const NAMES = {
  prd: sample.tool.prd,
  backlog: sample.tool.backlog,
  idPrefix: `${sample.backlog.idPrefix}-`,
  prdPrefix: sample.branches.prefixes.prd,
  slicePrefix: sample.branches.prefixes.slice,
  planPrefix: sample.branches.prefixes.plan,
  hotfixPrefix: sample.branches.prefixes.hotfix,
  trunk: sample.branches.trunk,
};

/** A stub's lines: its path, its arguments, its RISA_* variables sorted. */
const SHELL_STUB = (/** @type {string} */ rel) => `#!/usr/bin/env bash
printf 'file %s\\n' '${rel}'
for a in "$@"; do printf 'arg %s\\n' "$a"; done
env | grep '^RISA_' | LC_ALL=C sort | sed 's/^/env /'
exit 0
`;
const NODE_STUB = (/** @type {string} */ rel) => `const out = [${JSON.stringify(`file ${rel}`)}];
for (const a of process.argv.slice(2)) out.push(\`arg \${a}\`);
for (const k of Object.keys(process.env).filter((k) => k.startsWith("RISA_")).sort())
  out.push(\`env \${k}=\${process.env[k]}\`);
process.stdout.write(\`\${out.join("\\n")}\\n\`);
`;

/** ARG quoted for bash. */
const quote = (/** @type {string} */ arg) => `'${arg.replaceAll("'", "'\\''")}'`;

/**
 * A temp root holding `repo` (the sample config, bin/risa, the loops/ files prd.sh reaches,
 * every pass and front file a stub; FILES: more repo-relative paths with their contents) and
 * `home`, an empty HOME.
 */
function fixture(/** @type {Record<string, string>} */ files = {}) {
  const root = realpathSync(testTempDir("route-lookup-"));
  const repo = join(root, "repo");
  mkdirSync(join(repo, "bin"), { recursive: true });
  expect(runGroup("git", ["init", "-q", "-b", NAMES.trunk, repo], { limit: 60 }).status).toBe(0);
  copyLoops(repo, { roots: [], extra: ["prd.sh", "shared/lib.sh"] });
  copyFileSync(join(ROOT, "bin/risa"), join(repo, "bin/risa"));
  chmodSync(join(repo, "bin/risa"), 0o755);
  copyFileSync(SAMPLE_CONFIG, join(repo, "risa.json"));
  const write = (/** @type {string} */ rel, /** @type {string} */ text) => {
    mkdirSync(dirname(join(repo, rel)), { recursive: true });
    writeFileSync(join(repo, rel), text, { mode: 0o755 });
  };
  for (const r of routes.filter((x) => x.kind === "pass" || x.kind === "front"))
    write(r.file, r.runner === "script" ? SHELL_STUB(r.file) : NODE_STUB(r.file));
  for (const [rel, text] of Object.entries(files)) write(rel, text);
  const home = join(root, "home");
  mkdirSync(home);
  return { root, repo, home };
}

/** The same environment on every machine: no inherited RISA_*, a temp HOME, no machine config, no pin. */
function envFor(/** @type {string} */ home) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("RISA_")));
  return { ...env, HOME: home, RISA_MACHINE_CONFIG: "", RISA_NO_PIN: "1" };
}

/** CMD ARGS… in F's repo with EXTRA over envFor: code, stdout, stderr. */
function start(
  /** @type {{ repo: string, home: string }} */ f,
  /** @type {string} */ cmd,
  /** @type {string[]} */ args,
  /** @type {Record<string, string>} */ extra = {},
) {
  const r = runGroup(cmd, args, {
    cwd: f.repo,
    encoding: "utf8",
    env: { ...envFor(f.home), ...extra },
    limit: 30,
  });
  return { status: r.status, out: String(r.stdout), err: String(r.stderr) };
}

/** `bin/risa ARGS…` in F's repo. */
const risa = (
  /** @type {{ repo: string, home: string }} */ f,
  /** @type {string[]} */ args,
  /** @type {Record<string, string>} */ extra = {},
) => start(f, join(f.repo, "bin", "risa"), args, extra);

/** `bash loops/prd.sh ARGS…` in F's repo, no bin/risa. */
const prd = (
  /** @type {{ repo: string, home: string }} */ f,
  /** @type {string[]} */ args,
  /** @type {Record<string, string>} */ extra = {},
) => start(f, "bash", [join(f.repo, "loops", "prd.sh"), ...args], extra);

/** The stub lines a run printed: `file`, then its `arg`s. */
const ran = (/** @type {string} */ out) => out.split("\n").filter((l) => /^(file|arg) /.test(l));

/**
 * A `node` in F's root that says it is v22 and fails on a `.ts` file (as a Node too old to
 * strip types does), running this one for anything else (CASES: more case arms); its folder.
 */
function oldNode(/** @type {{ root: string }} */ f, /** @type {string} */ cases = "") {
  const stubs = join(f.root, "stub-bin");
  mkdirSync(stubs, { recursive: true });
  writeFileSync(
    join(stubs, "node"),
    `#!/usr/bin/env bash
case \${1:-} in -v | --version) echo v22.0.0; exit 0 ;; esac
for a in "$@"; do
  case $a in
    *.ts) echo "stub node: can't run $a" >&2; exit 9 ;;
    ${cases}
  esac
done
exec ${quote(process.execPath)} "$@"
`,
    { mode: 0o755 },
  );
  return stubs;
}

/** An nvm folder in F's root: with HAS, one Node 24 (this one); without, none. */
function nvmDir(/** @type {{ root: string }} */ f, /** @type {boolean} */ has) {
  const dir = join(f.root, has ? "nvm" : "nvm-empty");
  const bin = join(dir, "versions", "node", "v24.0.0", "bin");
  mkdirSync(has ? bin : join(dir, "versions", "node"), { recursive: true });
  if (has) symlinkSync(process.execPath, join(bin, "node"));
  return dir;
}

describe("bin/risa's route lookup", () => {
  it("finds nvm's Node 24 when the first node can't run the lookup, and starts the command", () => {
    const f = fixture();
    const env = { PATH: `${oldNode(f)}:${process.env.PATH}`, NVM_DIR: nvmDir(f, true) };
    const doc = risa(f, ["doc", "planner"], env);
    expect(doc.status, doc.err).toBe(0);
    expect(ran(doc.out)).toEqual(["file loops/doc.mjs", "arg planner"]);
    const research = risa(f, ["research", "alpha"], env);
    expect(research.status, research.err).toBe(0);
    expect(ran(research.out)).toEqual(["file loops/sessions/research.ts", "arg alpha"]);
  });

  it("exits 1 starting nothing, naming the old Node's version, when nvm has no Node 24", () => {
    const f = fixture();
    const r = risa(f, ["doc", "planner"], {
      PATH: `${oldNode(f)}:${process.env.PATH}`,
      NVM_DIR: nvmDir(f, false),
    });
    expect(r.status).toBe(1);
    expect(ran(r.out)).toEqual([]);
    expect(r.err).toContain("v22.0.0");
  });

  it("hands a nested risa no route: it looks its own command up and gets the same variables", () => {
    const f = fixture();
    writeFileSync(
      join(f.repo, "loops", "sessions", "research.ts"),
      `import { execFileSync } from "node:child_process";
process.stdout.write(execFileSync(${JSON.stringify(join(f.repo, "bin", "risa"))}, ["status", ...process.argv.slice(2)], { encoding: "utf8" }));
`,
    );
    const nested = risa(f, ["research", ...ARGS]);
    const direct = risa(f, ["status", ...ARGS]);
    expect(nested.status, nested.err).toBe(0);
    expect(ran(nested.out)).toEqual(["file loops/ls.sh", ...ARGS.map((a) => `arg ${a}`)]);
    expect(nested.out).toBe(direct.out);
  });

  it("land --help prints land's usage lines and starts nothing", () => {
    const r = risa(fixture(), ["land", "--help"]);
    expect(r.status, r.err).toBe(0);
    expect(r.out).toBe(commandUsage(NAMES, "land"));
  });

  it("ready shows the notice board (one gate call) before it starts; doc shows none", () => {
    /** A Node stub that appends its name and arguments to $STUB_LOG. */
    const logNode = (/** @type {string} */ name) =>
      `import { appendFileSync } from "node:fs";\nappendFileSync(process.env.STUB_LOG, ${JSON.stringify(name)} + " " + process.argv.slice(2).join(" ") + "\\n");\n`;
    const f = fixture({
      "loops/notice.mjs": logNode("notice"),
      "loops/doc.mjs": logNode("doc"),
      "loops/landing/ready.sh": `#!/usr/bin/env bash\nprintf 'ready %s\\n' "$*" >>"$STUB_LOG"\n`,
    });
    const logs = ["ready", "doc"].map((word) => {
      const log = join(f.root, `${word}.log`);
      const r = risa(f, [word, ...ARGS], { STUB_LOG: log });
      expect(r.status, r.err).toBe(0);
      return readFileSync(log, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => l.split(" "));
    });
    expect(logs[0]).toHaveLength(2);
    expect(logs[0][0].slice(0, 3)).toEqual(["notice", "gate", "--self"]);
    expect(logs[0][1]).toEqual(["ready", ...ARGS]);
    expect(logs[1]).toEqual([["doc", ...ARGS]]);
  });
});

describe("prd.sh's route lookup", () => {
  it("starts a pass command run directly, with no route handed over", () => {
    const r = prd(fixture(), ["doc", "planner"]);
    expect(r.status, r.err).toBe(0);
    expect(ran(r.out)).toEqual(["file loops/doc.mjs", "arg planner"]);
  });

  it("exits 1 starting nothing when the table can't be read", () => {
    const f = fixture();
    chmodSync(join(f.repo, "loops", "routes.ts"), 0o000);
    const r = prd(f, ["doc", "planner"]);
    expect(r.status).toBe(1);
    expect(ran(r.out)).toEqual([]);
    expect(r.err).not.toBe("");
  });

  it("refuses a front command run directly, starting nothing", () => {
    const r = prd(fixture(), ["job", "list"]);
    expect(r.status).toBe(1);
    expect(r.out).toBe("");
    expect(r.err.trimEnd().split("\n")).toHaveLength(1);
  });

  it("exits 1 starting nothing, naming the old Node's version, when the lookup fails on it", () => {
    const f = fixture();
    const r = prd(f, ["doc", "planner"], {
      PATH: `${oldNode(f, "node-dir) exit 1 ;;")}:${process.env.PATH}`,
    });
    expect(r.status).toBe(1);
    expect(ran(r.out)).toEqual([]);
    expect(r.err).toContain("v22.0.0");
  });
});
