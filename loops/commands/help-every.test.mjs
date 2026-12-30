// Every route answers `--help` (RISA-1955): `risa <word> --help` and `-h` through bin/risa for every word
// with its own help and one of each kind without; of the others, whose help the front door prints by one
// rule before it starts anything (cli.ts), the rule is asked for every word and spelling. And `install --help`
// and `db migrate --help` by name, each exiting 0 with its usage on stdout. A temp project
// (the sample config, this checkout's bin/, the loops/ files the front door and the
// own-help commands reach, copyLoops and copyBacklog), a temp HOME, RISA_MACHINE_CONFIG in
// it listing the project, and no hub (RISA_HUB_URL empty).
// An entry whose help comes from the help text ("lines") runs with every lines entry's file
// a stub that logs its start, so a help line that started anything shows in the log. An
// entry keeping its own help runs its real file.
// Then init, config, job and `risa --help` where the config can't help: a project config
// the loader refuses, a machine config that doesn't load, no project config; each prints
// its lines with Risa's default names.
import {
  copyFileSync,
  cpSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { findRoute, helpAsked } from "./route.ts";
import { routes } from "./routes.ts";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { useCompileCache } from "../test-support/compile-cache.ts";
import { copyBacklog } from "../test-support/test-backlog-files.mjs";
import { copyLoops } from "../test-support/test-loops-files.mjs";
import { scaledWait } from "../test-support/test-limits.mjs";
import { copyFixture, runGroup, tempDir } from "../test-support/test-temp.mjs";
import { DEFAULT_NAMES, commandUsage, shortList } from "./usage.ts";

const HERE = fileURLToPath(new URL("../..", import.meta.url));
const GROUP = 8;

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

const LINES = routes.filter((r) => r.help === "lines");
const SELF = routes.filter((r) => r.help === "self");
/** Each route's words: its name and its other spellings. */
const wordsOf = (/** @type {import("./routes.ts").Route} */ r) => [r.name, ...r.spellings];

/** A stub for a lines entry's file: it logs that it started. */
const NODE_STUB = (/** @type {string} */ rel) =>
  `import { appendFileSync } from "node:fs";\nappendFileSync(process.env.STUB_LOG, ${JSON.stringify(`started ${rel}\n`)});\n`;
const SHELL_STUB = (/** @type {string} */ rel) =>
  `#!/usr/bin/env bash\necho 'started ${rel}' >>"$STUB_LOG"\n`;

/**
 * A temp root: `repo` (a git repo with the sample config, bin/, the loops/ and backlog/
 * files the routes reach) and `home`. STUB: every lines entry's file replaced by a stub.
 */
function build(/** @type {boolean} */ stub) {
  const root = realpathSync(tempDir("help-every-base-"));
  const repo = join(root, "repo");
  const files = [...new Set(routes.map((r) => r.file))];
  const shells = readdirSync(join(HERE, "loops")).filter((f) => f.endsWith(".sh") || f.endsWith(".json"));
  copyLoops(repo, {
    roots: [
      ...files.filter((f) => /\.(mjs|ts)$/.test(f)),
      "loops/landing/install.ts",
      "loops/fleet/pin.ts",
      "loops/commands/cli.ts",
      "loops/commands/launch.ts",
    ],
    extra: [
      ...shells,
      ...files.filter((f) => /^loops\/(commands|sessions)\/.*\.sh$/.test(f)).map((f) => f.slice(6)),
    ],
  });
  copyBacklog(repo);
  for (const d of ["bin", "ci"]) cpSync(join(HERE, d), join(repo, d), { recursive: true });
  copyFileSync(SAMPLE_CONFIG, join(repo, "risa.json"));
  writeFileSync(join(repo, ".gitignore"), ".loops/\n");
  const home = join(root, "home");
  mkdirSync(home);
  if (stub) {
    for (const r of LINES.filter((x) => x.kind === "pass" || x.kind === "front" || x.kind === "ts")) {
      const at = join(repo, r.file);
      mkdirSync(dirname(at), { recursive: true });
      writeFileSync(at, r.runner === "script" ? SHELL_STUB(r.file) : NODE_STUB(r.file), { mode: 0o755 });
    }
  }
  const git = (/** @type {string[]} */ ...a) => runGroup("git", ["-C", repo, ...a], { encoding: "utf8" });
  runGroup("git", ["init", "-q", "-b", NAMES.trunk, repo]);
  git("add", "-A");
  git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "init", "--no-verify");
  return root;
}

/** The stubbed root and the real one, each built once. @type {Map<boolean, string>} */
const built = new Map();

/** A case's copy of the built root, with `machine`, a machine config listing its repo. CONFIG: the project config's text (null: none). */
function fixture(
  /** @type {{ stub?: boolean, config?: string | null }} */ { stub = false, config = undefined } = {},
) {
  const from = built.get(stub) ?? build(stub);
  built.set(stub, from);
  const root = copyFixture(from, "help-every-", ["repo"]);
  const [repo, home] = [join(root, "repo"), join(root, "home")];
  if (config === null) rmSync(join(repo, "risa.json"));
  else if (config !== undefined) writeFileSync(join(repo, "risa.json"), config);
  const machine = join(home, ".risa", "machine.json");
  mkdirSync(dirname(machine), { recursive: true });
  writeFileSync(machine, JSON.stringify({ repos: [{ path: repo, work: false }] }));
  return { root, repo, home, machine, log: join(root, "stub.log") };
}

const compileCache = useCompileCache();

/** The environment: no inherited RISA_*, the temp HOME and machine config, no hub, no pin. */
function envFor(
  /** @type {ReturnType<typeof fixture>} */ f,
  /** @type {Record<string, string>} */ extra = {},
) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith("RISA_") && !["TRUNK", "CDPATH"].includes(k)),
  );
  return {
    ...env,
    HOME: f.home,
    PATH: `${dirname(process.execPath)}:${process.env.PATH}`,
    RISA_MACHINE_CONFIG: f.machine,
    RISA_HUB_URL: "",
    RISA_NO_PIN: "1",
    STUB_LOG: f.log,
    ...compileCache(f.root),
    ...extra,
  };
}

/** `bin/risa ARGS…` for each of RUNS in F's repo, GROUP at once: each one's code, stdout, stderr. */
function runAll(
  /** @type {ReturnType<typeof fixture>} */ f,
  /** @type {string[][]} */ runs,
  /** @type {Record<string, string>} */ extra = {},
) {
  const outs = join(f.root, "outs");
  rmSync(outs, { recursive: true, force: true });
  mkdirSync(outs);
  const quote = (/** @type {string} */ a) => `'${a.replaceAll("'", "'\\''")}'`;
  const risa = join(f.repo, "bin", "risa");
  const results = [];
  for (let i = 0; i < runs.length; i += GROUP) {
    const group = runs.slice(i, i + GROUP);
    const lines = group.map((args, j) => {
      const to = quote(join(outs, String(i + j)));
      return `(/bin/bash ${[risa, ...args].map(quote).join(" ")} >${to}.out 2>${to}.err </dev/null; echo $? >${to}.rc) &`;
    });
    const r = runGroup("/bin/bash", ["--norc", "--noprofile", "-c", `${lines.join("\n")}\nwait`], {
      cwd: f.repo,
      encoding: "utf8",
      env: envFor(f, extra),
      limit: 90,
    });
    if (r.status !== 0) throw new Error(`the group from ${i} failed: ${r.stderr}`);
    const at = (/** @type {string} */ file) => readFileSync(join(outs, file), "utf8");
    group.forEach((args, j) =>
      results.push({
        args,
        status: Number(at(`${i + j}.rc`)),
        out: at(`${i + j}.out`),
        err: at(`${i + j}.err`),
      }),
    );
  }
  return results;
}

/** F's stub log as lines ([] when nothing started). */
const logOf = (/** @type {ReturnType<typeof fixture>} */ f) => {
  try {
    return readFileSync(f.log, "utf8").split("\n").filter(Boolean);
  } catch {
    return [];
  }
};

const FLAGS = ["--help", "-h"];

describe("every route answers --help and -h", () => {
  const lineWords = LINES.flatMap(wordsOf);
  /** One word of each kind of route. */
  const ofEachKind = new Map(LINES.map((r) => [`${r.kind} ${r.runner}`, r.name])).values();

  it(
    `help from the help text, starting nothing: ${lineWords.join(", ")}`,
    () => {
      for (const word of lineWords)
        for (const flag of FLAGS) {
          const route = findRoute(word);
          expect(route && helpAsked(route, [flag]), `${word} ${flag}`).toBe(true);
        }
      const f = fixture({ stub: true });
      const runs = [...ofEachKind].flatMap((word) => FLAGS.map((flag) => [word, flag]));
      for (const res of runAll(f, runs)) {
        const word = res.args[0];
        const what = `${word} ${res.args[1]}`;
        expect(res.status, `${what}: ${res.err}`).toBe(0);
        expect(res.out, what).toBe(commandUsage(NAMES, word));
      }
      expect(logOf(f)).toEqual([]);
    },
    scaledWait(120_000),
  );

  it(
    "install --help and db migrate --help, by name, start nothing",
    () => {
      const f = fixture({ stub: true });
      const [install, installH, db, dbH] = runAll(f, [
        ["install", "--help"],
        ["install", "-h"],
        ["db", "migrate", "--help"],
        ["db", "migrate", "-h"],
      ]);
      for (const r of [install, installH]) {
        expect(r.status, r.err).toBe(0);
        expect(r.out).toMatch(/^risa install <version>/);
      }
      for (const r of [db, dbH]) {
        expect(r.status, r.err).toBe(0);
        expect(r.out).toBe(commandUsage(NAMES, "db", "migrate"));
      }
      expect(logOf(f)).toEqual([]);
    },
    scaledWait(60_000),
  );

  const selfCases = SELF.flatMap((r) => wordsOf(r));
  it(
    `own help, from the real file: ${selfCases.join(", ")}`,
    () => {
      const f = fixture();
      const runs = selfCases.flatMap((word) => FLAGS.map((flag) => [word, flag]));
      for (const res of runAll(f, runs)) {
        const what = res.args.join(" ");
        expect(res.status, `${what}: ${res.err}`).toBe(0);
        expect(res.out.trim(), `${what}: no usage on stdout`).not.toBe("");
      }
    },
    scaledWait(120_000),
  );
});

describe("help needs no working config", () => {
  const WORDS = ["init", "config", "job"];
  /** Each word's --help, and risa --help, in F with EXTRA: each prints its default-named lines. */
  const expectDefaults = (/** @type {ReturnType<typeof fixture>} */ f, extra = {}) => {
    const runs = [...WORDS.map((w) => [w, "--help"]), ["--help"]];
    for (const res of runAll(f, runs, extra)) {
      const what = res.args.join(" ");
      expect(res.status, `${what}: ${res.err}`).toBe(0);
      expect(res.out, what).toBe(
        res.args[0] === "--help" ? shortList(DEFAULT_NAMES) : commandUsage(DEFAULT_NAMES, res.args[0]),
      );
    }
    expect(logOf(f)).toEqual([]);
  };

  it(
    "a project config the loader refuses",
    () => {
      expectDefaults(fixture({ stub: true, config: JSON.stringify({ ...sample, unknownKey: 1 }) }));
    },
    scaledWait(60_000),
  );

  it(
    "a machine config that doesn't load",
    () => {
      const f = fixture({ stub: true });
      writeFileSync(f.machine, "{ not json");
      expectDefaults(f);
    },
    scaledWait(60_000),
  );

  it(
    "no project config",
    () => {
      expectDefaults(fixture({ stub: true, config: null }));
    },
    scaledWait(60_000),
  );
});
