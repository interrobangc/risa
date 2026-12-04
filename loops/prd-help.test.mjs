// `prd.sh help` lists `report` and `research`, which bin/risa routes before prd.sh.
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { SAMPLE_CONFIG, makeRepo } from "./sample-project/repo.mjs";
import { routes } from "./routes.ts";
import { runGroup, testTempDir } from "./test-temp.mjs";
import { commandUsage, usage } from "./usage.ts";

const PRD_SH = new URL("./prd.sh", import.meta.url).pathname;

describe("prd.sh help", () => {
  const out = spawnSync("bash", [PRD_SH, "help"], { encoding: "utf8" }).stdout;
  it("prints a report line", () => {
    expect(out).toMatch(/^ {4}report "<what>"/m);
  });
  it("the review line names --reply (RISA-1596)", () => {
    expect(out).toMatch(/^ {4}review <topic\|branch> .*--reply <threadId> <text>/m);
  });
  it("prints a research line", () => {
    expect(out).toMatch(/^ {4}research list/m);
    expect(out).toMatch(/^ {4}research append <topic>/m);
  });
});

// `<command> --help` and an unknown command (RISA-1902), in a temp copy of this checkout
// whose account, lease and doc files are stubs that log their arguments to $STUB_LOG.
const HERE = fileURLToPath(new URL("..", import.meta.url));
const STUBS = {
  "loops/account.mjs": `import { appendFileSync } from "node:fs";\nappendFileSync(process.env.STUB_LOG, "account " + process.argv.slice(2).join(" ") + "\\n");\n`,
  "loops/doc.mjs": `import { appendFileSync } from "node:fs";\nappendFileSync(process.env.STUB_LOG, "doc " + process.argv.slice(2).join(" ") + "\\n");\n`,
  "loops/lease-run.sh": `#!/usr/bin/env bash\nprintf 'lease %s\\n' "$*" >>"$STUB_LOG"\n`,
};

/** A temp repo with this checkout's bin/, loops/, backlog/ and ci/, STUBS in place; its paths. */
function stubbed() {
  const root = realpathSync(testTempDir("prd-help-"));
  const repo = join(root, "repo");
  makeRepo(repo);
  for (const d of ["bin", "loops", "backlog", "ci"])
    cpSync(join(HERE, d), join(repo, d), { recursive: true, filter: (p) => !p.includes("node_modules") });
  for (const [rel, text] of Object.entries(STUBS)) writeFileSync(join(repo, rel), text, { mode: 0o755 });
  const home = join(root, "home");
  mkdirSync(home);
  const log = join(root, "stub.log");
  writeFileSync(log, "");
  return { repo, home, log };
}

/** FILE (repo-relative) run with ARGS in F's repo: its code, stdout and stderr. */
function run(
  /** @type {ReturnType<typeof stubbed>} */ f,
  /** @type {string} */ file,
  /** @type {string[]} */ args,
) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("RISA_")));
  const r = runGroup("bash", [join(f.repo, file), ...args], {
    cwd: f.repo,
    encoding: "utf8",
    env: { ...env, HOME: f.home, RISA_MACHINE_CONFIG: "", RISA_NO_PIN: "1", STUB_LOG: f.log },
    limit: 30,
  });
  return { status: r.status, out: String(r.stdout), err: String(r.stderr) };
}

describe("prd.sh <command> --help and an unknown command", () => {
  it("account --help and lease --help print their usage lines and start nothing; doc gets --help itself", () => {
    const f = stubbed();
    const account = run(f, "loops/prd.sh", ["account", "--help"]);
    expect(account.status, account.err).toBe(0);
    expect(account.out).toMatch(/^ {4}account /);
    expect(account.out).not.toMatch(/^ {4}status /m);
    const lease = run(f, "loops/prd.sh", ["lease", "--help"]);
    expect(lease.status, lease.err).toBe(0);
    expect(lease.out).toMatch(/^ {4}lease run /);
    expect(readFileSync(f.log, "utf8")).toBe("");
    const doc = run(f, "loops/prd.sh", ["doc", "--help"]);
    expect(doc.status, doc.err).toBe(0);
    expect(readFileSync(f.log, "utf8")).toBe("doc --help\n");
  });

  it("an unknown command gets one line naming the nearest, through prd.sh and bin/risa", () => {
    const f = stubbed();
    for (const file of ["loops/prd.sh", "bin/risa"]) {
      const r = run(f, file, ["dco"]);
      expect(r.status).toBe(1);
      expect(r.out).toBe("");
      expect(r.err).toBe("risa: unknown command 'dco' (nearest: doc); risa help lists them\n");
    }
  });

  it("no word prints the usage, as help does", () => {
    const f = stubbed();
    const none = run(f, "loops/prd.sh", []);
    expect(none.status).toBe(0);
    expect(none.out).toBe(run(f, "loops/prd.sh", ["help"]).out);
    expect(none.out).toMatch(/^ {4}report "<what>"/m);
  });
});

// The help text, byte for byte (ddd-command-router-1-2): `help` in the sample project, and
// in a copy whose config changes each of the eight names the text prints, with TRUNK set
// to a ninth that wins over the config's trunk. Taken from prd.sh's heredoc before the
// text moved to loops/usage.ts; after a deliberate help change only, regenerate with
// `pnpm exec vitest run --project tooling:unit loops/prd-help.test.mjs -u` and review the diff.
const GOLDEN = fileURLToPath(new URL("./sample-project/usage-golden.txt", import.meta.url));
const NAMES_GOLDEN = fileURLToPath(new URL("./sample-project/usage-names-golden.txt", import.meta.url));
/** The changed config's eight names, and TRUNK's value. */
const CHANGED = {
  tool: { prd: "acme", backlog: "acme queue" },
  idPrefix: "ACM",
  prefixes: { prd: "feat/", slice: "piece/", plan: "sketch/", hotfix: "patch/" },
  trunk: "stem",
  TRUNK: "mainline",
};

/** A sample repo (CONFIG: another config file) and an empty HOME; its paths. */
function sample(/** @type {string | undefined} */ config) {
  const root = realpathSync(testTempDir("prd-help-sample-"));
  const repo = join(root, "repo");
  makeRepo(repo, config ? { config } : {});
  const home = join(root, "home");
  mkdirSync(home);
  return { root, repo, home };
}

/** The sample config with CHANGED's names, written in a temp folder; its path. */
function changedConfig() {
  const c = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
  c.tool = { ...c.tool, ...CHANGED.tool };
  c.backlog.idPrefix = CHANGED.idPrefix;
  c.branches.prefixes = CHANGED.prefixes;
  c.branches.trunk = CHANGED.trunk;
  const dir = realpathSync(testTempDir("prd-help-config-"));
  const file = join(dir, "risa.json");
  writeFileSync(file, `${JSON.stringify(c, null, 2)}\n`);
  return file;
}

/** `prd.sh ARGS` in S's repo, no RISA_* or TRUNK inherited (EXTRA: more variables). */
function inSample(
  /** @type {ReturnType<typeof sample>} */ s,
  /** @type {string[]} */ args,
  /** @type {Record<string, string>} */ extra = {},
) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith("RISA_") && k !== "TRUNK"),
  );
  const r = runGroup("bash", [join(s.repo, "loops/prd.sh"), ...args], {
    cwd: s.repo,
    encoding: "utf8",
    env: { ...env, HOME: s.home, RISA_MACHINE_CONFIG: "", RISA_NO_PIN: "1", ...extra },
    limit: 30,
  });
  return { status: r.status, out: String(r.stdout), err: String(r.stderr) };
}

describe("the help text, byte for byte", () => {
  it("help prints the golden text in the sample project", async () => {
    const r = inSample(sample(), ["help"]);
    expect(r.status, r.err).toBe(0);
    await expect(r.out).toMatchFileSnapshot(GOLDEN);
  });

  it("help prints the changed config's names and TRUNK's value, not the config's trunk", async () => {
    const r = inSample(sample(changedConfig()), ["help"], { TRUNK: CHANGED.TRUNK });
    expect(r.status, r.err).toBe(0);
    expect(r.out).toContain(CHANGED.TRUNK);
    expect(r.out).not.toMatch(new RegExp(`\\b${CHANGED.trunk}\\b`));
    await expect(r.out).toMatchFileSnapshot(NAMES_GOLDEN);
  });
});

/** The sample project's eight names, as lib.sh reads them from its config. */
const SAMPLE_NAMES = {
  prd: "risa",
  backlog: "risa backlog",
  idPrefix: "SAM-",
  prdPrefix: "topic/",
  slicePrefix: "part/",
  planPrefix: "draft/",
  hotfixPrefix: "quick/",
  trunk: "main",
};

/** `prd.sh <word> --help` for each of WORDS in S's repo, eight at once; each one's code, stdout and stderr. */
function helpAll(/** @type {ReturnType<typeof sample>} */ s, /** @type {string[]} */ words) {
  const outs = join(s.root, "outs");
  mkdirSync(outs, { recursive: true });
  const prd = join(s.repo, "loops/prd.sh");
  const at = (/** @type {string} */ file) => readFileSync(join(outs, file), "utf8");
  const results = [];
  for (let i = 0; i < words.length; i += 8) {
    const lines = words
      .slice(i, i + 8)
      .map(
        (w, j) =>
          `(bash '${prd}' '${w}' --help >${outs}/${i + j}.out 2>${outs}/${i + j}.err </dev/null; echo $? >${outs}/${i + j}.rc) &`,
      );
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([k]) => !k.startsWith("RISA_") && k !== "TRUNK"),
    );
    const r = runGroup("bash", ["--norc", "--noprofile", "-c", `${lines.join("\n")}\nwait`], {
      cwd: s.repo,
      encoding: "utf8",
      env: { ...env, HOME: s.home, RISA_MACHINE_CONFIG: "", RISA_NO_PIN: "1" },
      limit: 60,
    });
    expect(r.status, String(r.stderr)).toBe(0);
    for (let j = i; j < Math.min(i + 8, words.length); j++)
      results.push({ status: Number(at(`${j}.rc`)), out: at(`${j}.out`), err: at(`${j}.err`) });
  }
  return results;
}

describe("<command> --help, by the help-text module", () => {
  it("prints commandUsage's lines for every lines entry, ls status's and testdb test-db's", () => {
    const words = routes.filter((r) => r.help === "lines").map((r) => r.name);
    expect(words.length).toBeGreaterThan(0);
    const all = usage(SAMPLE_NAMES);
    const got = helpAll(sample(), [...words, "ls", "testdb"]);
    const problems = [];
    words.forEach((w, i) => {
      const r = got[i];
      const want = commandUsage(SAMPLE_NAMES, w);
      if (r?.status !== 0 || r.out !== want) problems.push(`${w}: exit ${r?.status}, ${r?.err}`);
      if (!want.trim() || want === all) problems.push(`${w}: commandUsage gives no lines of its own`);
    });
    expect(problems).toEqual([]);
    const [ls, testdb] = got.slice(words.length);
    expect(ls?.out).toBe(commandUsage(SAMPLE_NAMES, "status"));
    expect(testdb?.out).toBe(commandUsage(SAMPLE_NAMES, "test-db"));
  });
});
