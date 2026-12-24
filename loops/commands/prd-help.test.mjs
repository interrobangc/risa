// The help text and `risa help`'s short list (loops/commands/usage.ts), `<command> --help`, and an
// unknown command.
import { copyFileSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { SAMPLE_CONFIG, makeRepo } from "../sample-project/repo.mjs";
import { routes } from "./routes.ts";
import { copyBacklog } from "../test-support/test-backlog-files.mjs";
import { copyLoops } from "../test-support/test-loops-files.mjs";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";
import { commandUsage, shortList, summaries, usage } from "./usage.ts";
import { JOB_USAGE } from "../jobs/door.ts";

// `<command> --help` and an unknown command (RISA-1902), in a temp copy of this checkout
// whose account, lease and doc files are stubs that log their arguments to $STUB_LOG.
const HERE = fileURLToPath(new URL("../..", import.meta.url));
const STUBS = {
  "loops/commands/account-front.ts": `import { appendFileSync } from "node:fs";\nappendFileSync(process.env.STUB_LOG, "account " + process.argv.slice(2).join(" ") + "\\n");\n`,
  "loops/roles/doc.ts": `import { appendFileSync } from "node:fs";\nappendFileSync(process.env.STUB_LOG, "doc " + process.argv.slice(2).join(" ") + "\\n");\n`,
  "loops/lease-run.sh": `#!/usr/bin/env bash\nprintf 'lease %s\\n' "$*" >>"$STUB_LOG"\n`,
};

/**
 * A temp repo (makeRepo copies loops/) with this checkout's bin/risa, the backlog/ and ci/
 * modules the front door and its launcher reach (RISA-1978: never whole trees), STUBS in
 * place; its paths.
 */
function stubbed() {
  const root = realpathSync(testTempDir("prd-help-"));
  const repo = join(root, "repo");
  makeRepo(repo);
  mkdirSync(join(repo, "bin"));
  copyFileSync(join(HERE, "bin/risa"), join(repo, "bin/risa"));
  copyLoops(repo, { roots: ["loops/commands/cli.ts", "loops/commands/launch.ts"] });
  copyBacklog(repo);
  for (const [rel, text] of Object.entries(STUBS)) writeFileSync(join(repo, rel), text, { mode: 0o755 });
  const home = join(root, "home");
  mkdirSync(home);
  const log = join(root, "stub.log");
  writeFileSync(log, "");
  return { repo, home, log };
}

/** FILE (repo-relative; a .ts file on this Node, else bash) run with ARGS in F's repo: its code, stdout and stderr. */
function run(
  /** @type {ReturnType<typeof stubbed>} */ f,
  /** @type {string} */ file,
  /** @type {string[]} */ args,
) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("RISA_")));
  const start = file.endsWith(".ts") ? process.execPath : "bash";
  const r = runGroup(start, [join(f.repo, file), ...args], {
    cwd: f.repo,
    encoding: "utf8",
    env: { ...env, HOME: f.home, RISA_MACHINE_CONFIG: "", RISA_NO_PIN: "1", STUB_LOG: f.log },
    limit: 30,
  });
  return { status: r.status, out: String(r.stdout), err: String(r.stderr) };
}

describe("the front door's <command> --help and an unknown command", () => {
  it("runs on a copy of the modules it reaches, never a whole tree with its tests (RISA-1978)", () => {
    const { repo } = stubbed();
    const files = readdirSync(repo, { recursive: true, encoding: "utf8" }).filter(
      (f) => !f.startsWith(".git"),
    );
    expect(files.filter((f) => f.includes(".test."))).toEqual([]);
    expect(files).toEqual(expect.arrayContaining(["bin/risa", "loops/commands/backlog-front.ts"]));
  });

  it("account --help and lease --help print their usage lines and start nothing; doc gets --help itself", () => {
    const f = stubbed();
    const account = run(f, "loops/commands/cli.ts", ["account", "--help"]);
    expect(account.status, account.err).toBe(0);
    expect(account.out).toBe(commandUsage(SAMPLE_NAMES, "account"));
    const lease = run(f, "loops/commands/cli.ts", ["lease", "--help"]);
    expect(lease.status, lease.err).toBe(0);
    expect(lease.out).toBe(commandUsage(SAMPLE_NAMES, "lease"));
    expect(readFileSync(f.log, "utf8")).toBe("");
    const doc = run(f, "loops/commands/cli.ts", ["doc", "--help"]);
    expect(doc.status, doc.err).toBe(0);
    expect(readFileSync(f.log, "utf8")).toBe("doc --help\n");
  });

  it("an unknown command gets one line naming the nearest, through the front door and bin/risa", () => {
    const f = stubbed();
    for (const file of ["loops/commands/cli.ts", "bin/risa"]) {
      const r = run(f, file, ["dco"]);
      expect(r.status).toBe(1);
      expect(r.out).toBe("");
      expect(r.err).toBe("risa: unknown command 'dco' (nearest: doc); risa help lists them\n");
    }
  });

  it("no word prints the usage, as help does", () => {
    const f = stubbed();
    const none = run(f, "loops/commands/cli.ts", []);
    expect(none.status).toBe(0);
    expect(none.out).toBe(run(f, "loops/commands/cli.ts", ["help"]).out);
  });
});

// `help` in a copy of the sample project whose config changes each of the eight names the
// text prints, with TRUNK set to a ninth that wins over the config's trunk.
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

/** `node loops/commands/cli.ts ARGS` in S's repo, no RISA_* or TRUNK inherited (EXTRA: more variables). */
function inSample(
  /** @type {ReturnType<typeof sample>} */ s,
  /** @type {string[]} */ args,
  /** @type {Record<string, string>} */ extra = {},
) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith("RISA_") && k !== "TRUNK"),
  );
  const r = runGroup(process.execPath, [join(s.repo, "loops/commands/cli.ts"), ...args], {
    cwd: s.repo,
    encoding: "utf8",
    env: { ...env, HOME: s.home, RISA_MACHINE_CONFIG: "", RISA_NO_PIN: "1", ...extra },
    limit: 30,
  });
  return { status: r.status, out: String(r.stdout), err: String(r.stderr) };
}

describe("help with a changed config", () => {
  it("prints TRUNK's value, not the config's trunk", () => {
    const r = inSample(sample(changedConfig()), ["help"], { TRUNK: CHANGED.TRUNK });
    expect(r.status, r.err).toBe(0);
    expect(r.out).toContain(CHANGED.TRUNK);
    expect(r.out).not.toMatch(new RegExp(`\\b${CHANGED.trunk}\\b`));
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

/** `node loops/commands/cli.ts <word> --help` for each of WORDS in S's repo, eight at once; each one's code, stdout and stderr. */
function helpAll(/** @type {ReturnType<typeof sample>} */ s, /** @type {string[]} */ words) {
  const outs = join(s.root, "outs");
  mkdirSync(outs, { recursive: true });
  const front = join(s.repo, "loops/commands/cli.ts");
  const at = (/** @type {string} */ file) => readFileSync(join(outs, file), "utf8");
  const results = [];
  for (let i = 0; i < words.length; i += 8) {
    const lines = words
      .slice(i, i + 8)
      .map(
        (w, j) =>
          `('${process.execPath}' '${front}' '${w}' --help >${outs}/${i + j}.out 2>${outs}/${i + j}.err </dev/null; echo $? >${outs}/${i + j}.rc) &`,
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

// The short list and no line lost (ddd-command-router-1-5 slice 2, RISA-1955).
const ALL = usage(SAMPLE_NAMES);
const WORDS = routes.flatMap((r) => [r.name, ...r.spellings]);

/** Each subcommand word and --flag of a usage string: alternatives split on | outside brackets and on lines. */
function usageWords(/** @type {string} */ text, /** @type {string} */ command) {
  const words = new Set(text.match(/--[a-z][a-z-]*/g) ?? []);
  let bare = text;
  while (/\[[^[\]]*\]/.test(bare)) bare = bare.replace(/\[[^[\]]*\]/g, "");
  let owner = command;
  for (const alt of bare.split(/[|\n]/)) {
    const toks = alt
      .trim()
      .replace(/^usage:\s*/, "")
      .split(/\s+/);
    if (toks[0] === "risa" || toks[0]?.startsWith("${")) toks.shift();
    if (toks[0] === command || toks[0] === "init" || toks[0] === "config") owner = toks.shift() ?? owner;
    if (owner === command && toks[0] && /^[a-z][a-z-]*$/.test(toks[0])) words.add(toks[0]);
  }
  return [...words];
}

/** FILE's (repo-relative) `USAGE` string as written, or the line matching RE. */
function usageIn(
  /** @type {string} */ file,
  /** @type {RegExp} */ re = /const USAGE =\s*(['"`])([\s\S]*?)\1;/,
) {
  const m = re.exec(readFileSync(join(HERE, file), "utf8"));
  if (!m) throw new Error(`${file}: no usage found`);
  return m[2] ?? m[0];
}

describe("the short list", () => {
  const list = shortList(SAMPLE_NAMES);

  it("has one summary per route word, and one line per command in the list", () => {
    const names = routes.map((r) => r.name).sort();
    const sums = summaries(SAMPLE_NAMES);
    expect(Object.keys(sums).sort()).toEqual(names);
    expect(names.filter((n) => !sums[n]?.trim())).toEqual([]);
    const listed = list
      .split("\n")
      .filter((l) => /^ {4}\S/.test(l))
      .map((l) => l.trim().split(" ")[0]);
    expect([...listed].sort()).toEqual(names);
  });

  it("loses no line: each line of the text is in the list or some command's lines", () => {
    const printed = new Set(list.split("\n"));
    for (const w of WORDS) {
      const lines = commandUsage(SAMPLE_NAMES, w);
      if (lines !== ALL) for (const l of lines.split("\n")) printed.add(l);
    }
    expect(ALL.split("\n").filter((l) => !printed.has(l))).toEqual([]);
  });

  it("gives the ten commands moving onto the help text every subcommand and flag their files print", () => {
    const sources = {
      job: `${usageIn("loops/commands/job-front.ts")} | ${JOB_USAGE}`,
      research: usageIn("loops/sessions/research.ts"),
      types: usageIn("loops/config/types-link.ts"),
      report: usageIn("loops/attention/report.ts"),
      workspace: usageIn("loops/fleet/workspace.ts"),
      end: usageIn("loops/sessions/end-session.sh", /usage: \$\{prd_cmd\} end [^"]*/),
      queue: usageIn("loops/commands/queue-front.ts", /usage: \$\{toolCmd\.prd\} queue [^`]*/),
      init: usageIn("loops/config/setup.ts"),
      config: usageIn("loops/config/setup.ts"),
      landings: usageIn("loops/landing/landings.ts"),
    };
    const problems = [];
    for (const [command, text] of Object.entries(sources)) {
      const lines = commandUsage(SAMPLE_NAMES, command);
      if (lines === ALL) problems.push(`${command}: no lines of its own`);
      const own =
        command === "init" || command === "config"
          ? text
              .split("|")
              .filter((a) => a.includes(`risa ${command} `))
              .join("|")
          : text;
      for (const w of usageWords(own, command))
        if (!new RegExp(`(^|[^\\w-])${w}([^\\w-]|$)`, "m").test(lines)) problems.push(`${command}: ${w}`);
    }
    expect(problems).toEqual([]);
  });
});
