// The route record (RISA-1902): what each pass and front command starts, byte for byte,
// through bin/risa, so moving a command out of prd.sh's case (or bin/risa's chain) into
// the route table can't change the file it starts, its arguments or the RISA_* variables
// it gets unseen. A copy of this checkout's bin/, loops/, backlog/ and ci/ in a temp git
// repo, every pass and front entry's file (loops/routes.ts) replaced by a stub that prints
// its path, its arguments and its RISA_* variables; each command run under its name and
// every other spelling, and each of bin/risa's argument-dependent exceptions with the
// arguments that take it. The record was taken from the bash arms before any command
// moved: a slice that moves commands leaves it byte for byte. After a deliberate route
// change only, regenerate it with
// `pnpm exec vitest run --project tooling:unit loops/route-golden.test.mjs -u` and review the diff.
import {
  chmodSync,
  cpSync,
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
import { makeRepo } from "./sample-project/repo.mjs";
import { runGroup, testTempDir } from "./test-temp.mjs";

const HERE = fileURLToPath(new URL("..", import.meta.url));
const GOLDEN = fileURLToPath(new URL("./sample-project/route-golden.txt", import.meta.url));
/** What every command is run with after its word. */
const ARGS = ["alpha", "--beta"];
/** bin/risa's lines that depend on more than the command word (slice 3's list), with the arguments that take them. */
const EXCEPTIONS = [{ word: "db", args: ["migrate", "--db", "x"] }];
/** The commands run at once, each in its own process group. */
const GROUP = 8;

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

/** The pass and front entries, each with the files their stubs replace. */
const STUBBED = routes.filter((r) => r.kind === "pass" || r.kind === "front");

/**
 * A temp root holding `repo`, a git repo with this checkout's bin/, loops/, backlog/ and
 * ci/ and the sample project's config, every pass and front file a stub (FILES: more
 * repo-relative paths to stub with their contents), and `home`, an empty HOME.
 */
function fixture(/** @type {Record<string, string>} */ files = {}) {
  const root = realpathSync(testTempDir("route-golden-"));
  const repo = join(root, "repo");
  makeRepo(repo);
  for (const d of ["bin", "loops", "backlog", "ci"])
    cpSync(join(HERE, d), join(repo, d), { recursive: true, filter: (p) => !p.includes("node_modules") });
  for (const r of STUBBED)
    writeFileSync(join(repo, r.file), r.runner === "script" ? SHELL_STUB(r.file) : NODE_STUB(r.file), {
      mode: 0o755,
    });
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, rel)), { recursive: true });
    writeFileSync(join(repo, rel), text, { mode: 0o755 });
  }
  const home = join(root, "home");
  mkdirSync(home);
  return { root, repo, home };
}

/** The same environment on every machine: no inherited RISA_*, a temp HOME, no machine config, no pin. */
function envFor(/** @type {string} */ home) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("RISA_")));
  return { ...env, HOME: home, RISA_MACHINE_CONFIG: "", RISA_NO_PIN: "1" };
}

/** ARG quoted for bash. */
const quote = (/** @type {string} */ arg) => `'${arg.replaceAll("'", "'\\''")}'`;

/**
 * Runs `bin/risa ARGS…` in F's repo for each of RUNS, GROUP at once (one runGroup each);
 * their codes, stdouts and stderrs, in order, the temp root written as <root>.
 */
function runAll(
  /** @type {{ root: string, repo: string, home: string }} */ f,
  /** @type {string[][]} */ runs,
  /** @type {Record<string, string>} */ extra = {},
) {
  const outs = join(f.root, "outs");
  mkdirSync(outs, { recursive: true });
  const risa = join(f.repo, "bin", "risa");
  const at = (/** @type {string} */ file) =>
    readFileSync(join(outs, file), "utf8").replaceAll(f.root, "<root>");
  const results = [];
  for (let i = 0; i < runs.length; i += GROUP) {
    const group = runs.slice(i, i + GROUP);
    const lines = group.map((args, j) => {
      const to = quote(join(outs, String(i + j)));
      return `(${[risa, ...args].map(quote).join(" ")} >${to}.out 2>${to}.err </dev/null; echo $? >${to}.rc) &`;
    });
    const r = runGroup("bash", ["--norc", "--noprofile", "-c", `${lines.join("\n")}\nwait`], {
      cwd: f.repo,
      encoding: "utf8",
      env: { ...envFor(f.home), ...extra },
      limit: 60,
    });
    if (r.status !== 0) throw new Error(`route record: the group from ${i} failed: ${r.stderr}`);
    group.forEach((_, j) =>
      results.push({ status: Number(at(`${i + j}.rc`)), out: at(`${i + j}.out`), err: at(`${i + j}.err`) }),
    );
  }
  return results;
}

describe("the route record", () => {
  it("every pass and front command, under each spelling, starts the same file with the same arguments and variables", async () => {
    const f = fixture();
    /** @type {{ word: string, args: string[] }[]} */
    const runs = [];
    for (const r of STUBBED)
      for (const word of [r.name, ...r.spellings]) {
        runs.push({ word, args: ARGS });
        for (const e of EXCEPTIONS.filter((x) => x.word === word)) runs.push({ word, args: e.args });
      }
    const results = runAll(
      f,
      runs.map((r) => [r.word, ...r.args]),
    );
    const blocks = runs.map((run, i) => {
      const { status, out, err } = results[i];
      expect(out, `${run.word} ${run.args.join(" ")}: no stub ran (exit ${status}): ${err}`).toMatch(
        /^file /m,
      );
      return `===== risa ${run.word} ${run.args.join(" ")} (exit ${status})\n${out}`;
    });
    await expect(blocks.join("")).toMatchFileSnapshot(GOLDEN);
  }, 60_000);

  it("land --help prints land's usage lines and starts nothing", () => {
    const [r] = runAll(fixture(), [["land", "--help"]]);
    expect(r.status).toBe(0);
    expect(r.out).toMatch(/^ {4}land /);
    expect(r.out).not.toMatch(/^ {4}status /m);
    expect(r.out).not.toContain("file loops/land.sh");
  });

  it("ready shows the notice board (one gate call) before it starts; doc shows none", () => {
    /** A Node stub that appends its name and arguments to $STUB_LOG. */
    const logNode = (/** @type {string} */ name) =>
      `import { appendFileSync } from "node:fs";\nappendFileSync(process.env.STUB_LOG, ${JSON.stringify(name)} + " " + process.argv.slice(2).join(" ") + "\\n");\n`;
    const f = fixture({
      "loops/notice.mjs": logNode("notice"),
      "loops/doc.mjs": logNode("doc"),
      "loops/ready.sh": `#!/usr/bin/env bash\nprintf 'ready %s\\n' "$*" >>"$STUB_LOG"\n`,
    });
    const logs = ["ready", "doc"].map((word) => {
      const log = join(f.root, `${word}.log`);
      const [r] = runAll(f, [[word, ...ARGS]], { STUB_LOG: log });
      expect(r.status, r.err).toBe(0);
      return readFileSync(log, "utf8").split("\n").filter(Boolean);
    });
    expect(logs[0]).toHaveLength(2);
    expect(logs[0][0]).toMatch(/^notice gate --self/);
    expect(logs[0][1]).toBe("ready alpha --beta");
    expect(logs[1]).toEqual(["doc alpha --beta"]);
  });
});

/**
 * A `node` for F's root that says it is v22 and fails on a `.ts` file (as a Node too old to
 * strip types does), running this one for anything else; its folder, for the PATH.
 */
function oldNode(/** @type {{ root: string }} */ f) {
  const stubs = join(f.root, "stub-bin");
  mkdirSync(stubs, { recursive: true });
  writeFileSync(
    join(stubs, "node"),
    `#!/usr/bin/env bash
case \${1:-} in -v | --version) echo v22.0.0; exit 0 ;; esac
for a in "$@"; do
  case $a in *.ts) echo "stub node: can't run $a" >&2; exit 9 ;; esac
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
    const [doc, research] = runAll(
      f,
      [
        ["doc", "planner"],
        ["research", "alpha"],
      ],
      env,
    );
    expect(doc.status, doc.err).toBe(0);
    expect(doc.out).toMatch(/^file loops\/doc\.mjs\narg planner\n/);
    expect(research.status, research.err).toBe(0);
    expect(research.out).toMatch(/^file loops\/research\.mjs\narg alpha\n/);
  });

  it("exits 1 with the lookup's error and the Node 24 line when nvm has no Node 24", () => {
    const f = fixture();
    const env = { PATH: `${oldNode(f)}:${process.env.PATH}`, NVM_DIR: nvmDir(f, false) };
    const [r] = runAll(f, [["doc", "planner"]], env);
    expect(r.status).toBe(1);
    expect(r.out).not.toMatch(/^file /m);
    expect(r.err).toContain("stub node: can't run");
    expect(r.err.trimEnd().split("\n").at(-1)).toBe(
      "risa: the route lookup needs Node 24 or newer (this is v22.0.0)",
    );
  });

  it("hands a nested risa no route: it looks its own command up and gets the record's variables", () => {
    const f = fixture();
    const risa = join(f.repo, "bin", "risa");
    writeFileSync(
      join(f.repo, "loops", "research.mjs"),
      `import { execFileSync } from "node:child_process";
process.stdout.write(execFileSync(${JSON.stringify(risa)}, ["status", ...process.argv.slice(2)], { encoding: "utf8" }));
`,
    );
    const [nested, direct] = runAll(f, [
      ["research", ...ARGS],
      ["status", ...ARGS],
    ]);
    expect(nested.status, nested.err).toBe(0);
    expect(nested.out).toMatch(/^file loops\/ls\.sh\n/);
    expect(nested.out).toBe(direct.out);
  });
});

describe("prd.sh's route lookup", () => {
  /** `bash loops/prd.sh ARGS…` run directly in F's repo (no bin/risa): its code, stdout and stderr. */
  const runPrd = (
    /** @type {{ root: string, repo: string, home: string }} */ f,
    /** @type {string[]} */ args,
    /** @type {Record<string, string>} */ extra = {},
  ) => {
    const r = runGroup("bash", [join(f.repo, "loops", "prd.sh"), ...args], {
      cwd: f.repo,
      encoding: "utf8",
      env: { ...envFor(f.home), ...extra },
      limit: 30,
    });
    return { status: r.status, out: String(r.stdout), err: String(r.stderr) };
  };

  it("prints the usage on stderr and exits 1 for an unknown word, as before", () => {
    const f = fixture();
    const r = runPrd(f, ["nosuch"]);
    expect(r.status).toBe(1);
    expect(r.out).toBe("");
    const help = runPrd(f, ["help"]);
    expect(help.status).toBe(0);
    expect(r.err).toBe(help.out);
  });

  it("starts a pass command run directly, with no route handed over", () => {
    const r = runPrd(fixture(), ["doc", "planner"]);
    expect(r.status, r.err).toBe(0);
    expect(r.out).toMatch(/^file loops\/doc\.mjs\narg planner\n/);
  });

  it("exits 1 with the lookup's error when the table can't be read, starting nothing", () => {
    const f = fixture();
    chmodSync(join(f.repo, "loops", "routes.ts"), 0o000);
    const r = runPrd(f, ["doc", "planner"]);
    expect(r.status).toBe(1);
    expect(r.out).not.toMatch(/^file /m);
    expect(r.err).toMatch(/routes\.ts/);
  });

  it("refuses a front command run directly, in one line", () => {
    const r = runPrd(fixture(), ["job", "list"]);
    expect(r.status).toBe(1);
    expect(r.out).toBe("");
    expect(r.err).toBe("risa: job runs through bin/risa (risa job)\n");
  });

  it("ends a lookup that fails on an old Node with the Node 24 line", () => {
    const f = fixture();
    const stubs = join(f.root, "stub-bin");
    mkdirSync(stubs);
    writeFileSync(
      join(stubs, "node"),
      `#!/usr/bin/env bash
case \${1:-} in -v | --version) echo v22.0.0; exit 0 ;; esac
for a in "$@"; do
  case $a in
    *.ts) echo "stub node: can't run $a" >&2; exit 9 ;;
    node-dir) exit 1 ;;
  esac
done
exec ${quote(process.execPath)} "$@"
`,
      { mode: 0o755 },
    );
    const r = runPrd(f, ["doc", "planner"], { PATH: `${stubs}:${process.env.PATH}` });
    expect(r.status).toBe(1);
    expect(r.out).not.toMatch(/^file /m);
    expect(r.err).toContain("stub node: can't run");
    expect(r.err.trimEnd().split("\n").at(-1)).toBe(
      "risa: the route lookup needs Node 24 or newer (this is v22.0.0)",
    );
  });
});
