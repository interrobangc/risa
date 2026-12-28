// `--help` anywhere on the line prints the subcommand's lines (RISA-1955): for every pair the
// help text names (an entry whose first word is a route word whose help comes from the text,
// and whose second word, or one of its `|`-joined words, is a bare word), `<cmd> <sub> --help`
// and `<cmd> <sub> <arg> --help` through bin/risa exit 0, print only that pair's lines and
// start nothing; a word with no lines prints the command's; a `--` before `--help` runs the
// command as it always did. Sandboxed as help-every.test.mjs: a temp project (the sample
// config, bin/, the loops/ files the routes reach), a temp HOME and machine config, no hub,
// every lines entry's file a stub that logs its start.
import { cpSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { routes } from "./routes.ts";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { useCompileCache } from "../test-support/compile-cache.ts";
import { copyBacklog } from "../test-support/test-backlog-files.mjs";
import { copyLoops } from "../test-support/test-loops-files.mjs";
import { scaledWait } from "../test-support/test-limits.mjs";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";
import { BARE_WORD, commandUsage, shortList, usage } from "./usage.ts";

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
const LINE_WORDS = new Set(LINES.map((r) => r.name));

/** Second words that are bare but name no subcommand, each with its reason. */
const SKIP = {
  "plan no": "prose: the entry reads `plan  no topic: …`",
  "project-check the": "prose: the entry reads `project-check  the project's own data …`",
};

/** Every `<cmd> <sub>` pair the text names for a lines entry, and the skipped ones seen. */
function pairs() {
  const found = new Set();
  for (const line of usage(NAMES).split("\n")) {
    const m = /^ {2,4}(\S+)[ \t]+(\S+)/.exec(line);
    if (!m || !LINE_WORDS.has(m[1])) continue;
    for (const sub of m[2].split("|")) if (BARE_WORD.test(sub)) found.add(`${m[1]} ${sub}`);
  }
  const skipped = [...found].filter((p) => p in SKIP);
  return { list: [...found].filter((p) => !(p in SKIP)).map((p) => p.split(" ")), skipped };
}

const NODE_STUB = (/** @type {string} */ rel) =>
  `import { appendFileSync } from "node:fs";\nappendFileSync(process.env.STUB_LOG, ${JSON.stringify(`started ${rel}\n`)});\n`;
const SHELL_STUB = (/** @type {string} */ rel) =>
  `#!/usr/bin/env bash\necho 'started ${rel}' >>"$STUB_LOG"\n`;

/** A temp root: `repo` (git, the sample config, bin/, the routes' files, every lines entry's a stub), `home`, `machine`. */
function fixture() {
  const root = realpathSync(testTempDir("help-subcommands-"));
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
    extra: shells,
  });
  copyBacklog(repo);
  for (const d of ["bin", "ci"]) cpSync(join(HERE, d), join(repo, d), { recursive: true });
  writeFileSync(join(repo, "risa.json"), readFileSync(SAMPLE_CONFIG, "utf8"));
  writeFileSync(join(repo, ".gitignore"), ".loops/\n");
  const home = join(root, "home");
  mkdirSync(home);
  for (const r of LINES.filter((x) => x.kind === "pass" || x.kind === "front" || x.kind === "ts")) {
    const at = join(repo, r.file);
    mkdirSync(dirname(at), { recursive: true });
    writeFileSync(at, r.runner === "script" ? SHELL_STUB(r.file) : NODE_STUB(r.file), { mode: 0o755 });
  }
  const git = (/** @type {string[]} */ ...a) => runGroup("git", ["-C", repo, ...a], { encoding: "utf8" });
  runGroup("git", ["init", "-q", "-b", NAMES.trunk, repo]);
  git("add", "-A");
  git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "init", "--no-verify");
  const machine = join(home, ".risa", "machine.json");
  mkdirSync(dirname(machine), { recursive: true });
  writeFileSync(machine, JSON.stringify({ repos: [{ path: repo, work: false }] }));
  return { root, repo, home, machine, log: join(root, "stub.log") };
}

const compileCache = useCompileCache();

/** `bin/risa ARGS…` for each of RUNS in F's repo, GROUP at once: each one's code, stdout, stderr. */
function runAll(/** @type {ReturnType<typeof fixture>} */ f, /** @type {string[][]} */ runs) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith("RISA_") && !["TRUNK", "CDPATH"].includes(k)),
  );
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
      env: {
        ...env,
        HOME: f.home,
        PATH: `${dirname(process.execPath)}:${process.env.PATH}`,
        RISA_MACHINE_CONFIG: f.machine,
        RISA_HUB_URL: "",
        RISA_NO_PIN: "1",
        ...compileCache(f.root),
        STUB_LOG: f.log,
      },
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

/** TEXT is the lines of the pair CMD SUB, one at least, and no other's. */
function onlyIts(/** @type {string} */ text, /** @type {string} */ cmd, /** @type {string} */ sub) {
  const opens = text.split("\n").filter((l) => /^ {2,4}\S/.test(l));
  expect(opens.length, `${cmd} ${sub}`).toBeGreaterThan(0);
  for (const l of opens) {
    const [word, subs = ""] = l.trim().split(/[ \t]+/);
    expect([word, subs.split("|").includes(sub)], `${cmd} ${sub}: only the pair's lines`).toEqual([
      cmd,
      true,
    ]);
  }
}

describe("--help after a subcommand prints its lines", () => {
  const { list, skipped } = pairs();

  it("ci candidate has its own lines, and the short list names cutting and promoting (RISA-3681)", () => {
    const entries = commandUsage(NAMES, "ci", "candidate")
      .split("\n")
      .filter((l) => /^ {2,4}\S/.test(l));
    expect(entries.map((l) => l.trim().split(/[ \t]+/)[1])).toEqual(entries.map(() => "candidate"));
    expect(entries.join("\n")).toMatch(/\bcut\b/);
    const line = shortList(NAMES)
      .split("\n")
      .find((l) => /^\s+ci\b/.test(l));
    expect(line).toMatch(/promote.*candidate|candidate.*promote/);
  });

  it("the skip list names only pairs the text has", () => {
    expect(skipped.sort()).toEqual(Object.keys(SKIP).sort());
    for (const named of [
      ["job", "start"],
      ["research", "append"],
      ["prompt", "skeptic"],
    ])
      expect(list).toContainEqual(named);
  });

  it(
    `each pair, alone and with an argument, starting nothing: ${list.map((p) => p.join(" ")).join(", ")}`,
    () => {
      const f = fixture();
      // Each pair's text; through the front door one pair of each command (help-every has every word).
      for (const [cmd, sub] of list) onlyIts(commandUsage(NAMES, cmd, sub), cmd, sub);
      const runs = [...new Map(list.map((p) => [p[0], p])).values()].map((p) => [...p, "--help"]);
      runs.push([...list[0], "x1", "--help"], ["job", "start", "-h"], ["prompt", "skeptic", "ask", "--help"]);
      for (const res of runAll(f, runs)) {
        const what = res.args.join(" ");
        expect(res.status, `${what}: ${res.err}`).toBe(0);
        expect(res.out, what).toBe(commandUsage(NAMES, res.args[0], res.args[1]));
      }
      expect(logOf(f)).toEqual([]);
    },
    scaledWait(120_000),
  );

  it(
    "only the pair's lines; a word with none prints the command's; `--` before --help runs it",
    () => {
      const f = fixture();
      const [start, rank, run] = runAll(f, [
        ["job", "start", "--help"],
        ["fleet", "rank", "--help"],
        ["job", "run", "--", "echo", "--help"],
      ]);
      expect(start.status, start.err).toBe(0);
      expect(start.out).toMatch(/^ {2,4}job start /);
      expect(start.out).not.toMatch(/job list/);
      expect(rank.status, rank.err).toBe(0);
      expect(rank.out).toBe(commandUsage(NAMES, "fleet"));
      expect(run.out).toBe("");
      expect(logOf(f)).toEqual(["started loops/commands/job-front.ts"]);
    },
    scaledWait(60_000),
  );
});
