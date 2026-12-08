// The help text and `risa help`'s short list (loops/usage.ts), `<command> --help`, and an
// unknown command.
import { cpSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { SAMPLE_CONFIG, makeRepo } from "./sample-project/repo.mjs";
import { routes } from "./routes.ts";
import { runGroup, testTempDir } from "./test-temp.mjs";
import { DEFAULT_NAMES, commandUsage, shortList, summaries, usage } from "./usage.ts";

describe("the help text", () => {
  const out = usage(DEFAULT_NAMES);
  it("holds a report line", () => {
    expect(out).toMatch(/^ {4}report "<what>"/m);
  });
  it("the review line names --reply (RISA-1596)", () => {
    expect(out).toMatch(/^ {4}review <topic\|branch> .*--reply <threadId> <text>/m);
  });
  it("holds research lines", () => {
    expect(out).toMatch(/^ {4}research list/m);
    expect(out).toMatch(/^ {4}research append <topic>/m);
  });
  it("land's --no-review out of credits names the code skeptic, and no help or prompt text says it needs neither (RISA-1580)", () => {
    const land = commandUsage(DEFAULT_NAMES, "land").replace(/\s+/g, " ");
    expect(land).toContain("--no-review needs no land skeptic and no --by-user, only the code skeptic's go");
    expect(land).toContain("prompt skeptic code, then skeptic record --kind code");
    for (const file of [
      "loops/usage.ts",
      "loops/prompts/orchestrator.sh",
      "loops/codex-review.mjs",
      "loops/land.sh",
    ])
      expect(readFileSync(join(HERE, file), "utf8")).not.toMatch(/needs neither|takes neither/);
  });
  it("the job agent line says its side session opens in a tab, not headless (RISA-1927)", () => {
    const line = commandUsage(DEFAULT_NAMES, "job", "agent");
    expect(line).toMatch(/in a tab/);
    expect(line).not.toMatch(/as a headless|Only where/);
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
    expect(none.out).toMatch(/^ {4}report /m);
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
    expect(r.out.split("\n").length).toBeLessThan(100);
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

// The short list and no line lost (ddd-command-router-1-5 slice 2, RISA-1955).
const ALL = usage(SAMPLE_NAMES);
const WORDS = routes.flatMap((r) => [r.name, ...r.spellings]);

/** The seven bash commands' lines before the short list came in: later stages write theirs. */
const BASH_BEFORE = {
  serve: [
    "    serve [name] [--restart|--stop|--built|--dev]   its server in the background (--built: a check build)",
  ],
  "dev-sync": [
    "    dev-sync [branch]         bring the main checkout's dev up to origin/dev after a GitHub merge (land runs",
    "                              it): fast-forward, replay unshared backlog commits, or merge; never stops on the inbox",
  ],
  plan: [
    "    plan <topic> [--open] [SAM-n \u2026]   a docs-only worktree for writing a PRD and plan; --open starts its",
    "                              planning session here (from a tool call, with no terminal: in a background tab)",
    "                              (it decides, writes both, lands them; few questions)",
    "    plan                      no topic: a backlog and inbox planning session in the main checkout, here",
    "                              (on opus, a `design-fable` row's planner on Fable; --model <m> runs that one session on model m)",
    "                              (it reads the backlog and helps you decide what's next; its Remote Control",
    "                              name and tab title are a captain's, a new one each session; its record stays backlog)",
  ],
  inbox: [
    "    inbox [--model <m>]       the inbox agent: you tell it ideas in plain words (here or from the phone) and it",
    "                              adds, rewords, moves or removes inbox lines on origin/dev; Sonnet at low effort",
    "                              (--model <m>: another model, this session only; a reopen or rotation is Sonnet),",
    '                              Remote Control "inbox", opened in its own directory outside the repository ($RISA_INBOX_DIR, default ~/.risa/inbox; created);',
    "                              the dispatcher keeps it open once you have opened it by hand and trusted the folder",
  ],
  hotfix: [
    '    hotfix <name> [--open] [--model <m>] [--by <who>] [--item <id>] ["<the fix>"]   a stackless worktree on quick/<name> from',
    "                              the trunk (main), for a fix outside any PRD (reused if it exists); --open starts its session here",
    "                              (with no terminal, as from a tool call, in a new background tab)",
    "                              (on opus; --model <m> for another model)",
    "                              (--by user|coordinator|tender|orchestrator|agent: who started it, in its record;",
    "                              default user from a terminal, else agent, and a session acting on the user's ask passes --by user)",
    '                              (prompt hotfix <name> ["<the fix>"] is that session\'s first prompt)',
    "                              (user-started: lands on your word; any other: the session picks --pr or --local and lands)",
    "                              (--item <id>: the item's title and notes are the brief when none is given; a done item, or one",
    "                              a live hotfix claimed, refuses; once the session opens, the item is in progress with a note",
    "                              naming this hotfix; a name of the command's own words or not a worktree name refuses)",
  ],
  check: [
    '    check [--quick "<why>"]   pnpm check (two at once machine-wide, RISA_CHECK_SLOTS; more while the load allows), timed in',
    "                              .loops/.check-times.log, and record that",
    "                              this commit passed; --quick: typecheck, lint, format, every unit test, and the",
    "                              integration and component test files the diff adds or edits, recorded with its",
    "                              reason. On a part/ branch that is all (the slice check, against its topic/",
    "                              branch). On a topic/ or quick/ branch it adds the integration tests related to",
    "                              the diff since the last full pass. It stays quick: what the diff needs beyond it",
    "                              is the landing's CI tier (`tier`); the tooling tests join when the diff touches the tooling",
    '                              (docs and tooling-only changes need neither: prd doc orchestrator "The check gate")',
    "    check --times [--since <date>]   the check log's summary (runs, median and total minutes, failures,",
    "                              by mode, PRD and step, the ten most-failed test files); runs no check,",
    "                              works from any checkout",
  ],
  sync: [
    "    sync [--force]            merge dev into this PRD branch when its changes need it (shared or risky",
    "                              files; Markdown isn't shared); --force merges anyway, when you need code",
    "                              another PRD landed. Dev's CI lists always come in (a commit when no merge);",
    "                              a test dev took out of quarantine and changed makes a merge",
  ],
};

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
    expect(Object.keys(summaries(SAMPLE_NAMES)).sort()).toEqual(names);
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

  it("keeps each bash command's lines byte for byte", () => {
    const bash = routes.filter((r) => r.kind === "bash").map((r) => r.name);
    // A converted command leaves the bash entries but keeps its lines pinned here.
    expect(bash.filter((w) => !(w in BASH_BEFORE))).toEqual([]);
    for (const w of Object.keys(BASH_BEFORE))
      expect(commandUsage(SAMPLE_NAMES, w), w).toBe(
        `${BASH_BEFORE[/** @type {keyof typeof BASH_BEFORE} */ (w)].join("\n")}\n`,
      );
  });

  it("gives the ten commands moving onto the help text every subcommand and flag their files print", () => {
    const sources = {
      job: usageIn("loops/job.mjs"),
      research: usageIn("loops/sessions/research.ts"),
      types: usageIn("loops/types-link.mjs"),
      report: usageIn("loops/report.mjs"),
      workspace: usageIn("loops/workspace.mjs"),
      end: usageIn("loops/end-session.sh", /usage: \$\{prd_cmd\} end [^"]*/),
      queue: usageIn("loops/dispatch/queue.ts", /usage: \$\{toolCmd\.prd\} queue [^`]*/),
      init: usageIn("loops/setup.mjs"),
      config: usageIn("loops/setup.mjs"),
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
