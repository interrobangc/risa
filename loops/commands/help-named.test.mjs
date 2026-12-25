// Every command the role prompts and docs name answers `--help` (RISA-1955). The names:
// each `risa <word> [<word>]` in every prompt case rendered for the sample config
// (test-support/prompt-render.ts's renderPrompts, the coordinator's among them), loops/docs/*.md, docs/*.md,
// AGENTS.md, README.md and the code-built briefs (test-support/brief-renders.ts's briefRenders)
// (RISA-1935). Each
// first word is a route word, a spelling, `install` or a named prose skip; each command and
// pair, `--help` after it and at the line's end (`<cmd> [<sub>] x1 --help`), exits 0 with
// usage on stdout and starts nothing. The flags: each `--flag` written in the same backtick
// span as a `risa` command in the eleven trimmed prompts (backlog, coordinator, orchestrator,
// tender, plan, slice, hotfix, recover, tidy, task, researcher), and in AGENTS.md's, README.md's
// and the brief renders' backtick spans and fenced lines, is in what that command's (or pair's) `--help` prints, or a named exception. Sandboxed as
// help-every.test.mjs: a temp project, temp HOME and machine config, no hub; help from the
// text runs with every lines entry's file a stub that logs its start, own help runs its real
// file.
import { cpSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { renderPrompts } from "../test-support/prompt-render.ts";
import { routes } from "./routes.ts";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { briefRenders, SKIPPED_BRIEFS } from "../test-support/brief-renders.ts";
import { copyBacklog } from "../test-support/test-backlog-files.mjs";
import { copyLoops } from "../test-support/test-loops-files.mjs";
import { scaledWait } from "../test-support/test-limits.mjs";
import { removeTemp, runGroup, tempDir, testTempDir } from "../test-support/test-temp.mjs";
import { BARE_WORD, commandUsage } from "./usage.ts";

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

/** Each word a route answers to, and its route. */
const ROUTE_OF = new Map(routes.flatMap((r) => [r.name, ...r.spellings].map((w) => [w, r])));
const LINES = routes.filter((r) => r.help === "lines");

/** First words after `risa` that are prose, not a command, each with its reason. */
const SKIP = /** @type {Record<string, string>} */ ({});

/** Flags a prompt writes beside an own-help command whose `--help` lacks them, each with its reason. */
const EXCEPTIONS = /** @type {Record<string, string>} */ ({
  "dispatch --cap":
    "dispatch keeps its own help, which lacks --cap; the coordinator prompt keeps it (RISA-2286)",
  ...pairsLacking(
    "the fleet prompt lines name it; fleet's pair help prints the overview's fleet lines, which lack the pair (fleet help has it, RISA-3385)",
    ["fleet prefer --scope", "fleet budget --why", "fleet budget --source"],
    ["fleet rank --lanes", "fleet rank --why", "fleet rank --source", "fleet rank --cites"],
    ["fleet account-mode --why"],
  ),
  ...pairsLacking(
    "the lander's wake and review prompts name it; the lander's pair help prints its overview line, which lacks the pair (RISA-3385)",
    ["lander resolve --by", "lander resolve --reason", "lander resolve --ask"],
    ["lander review --head", "lander review --verdict", "lander review --why"],
  ),
});

/** Each of LISTS' `<line> <flag>` entries with WHY. */
function pairsLacking(/** @type {string} */ why, /** @type {string[][]} */ ...lists) {
  return Object.fromEntries(lists.flat().map((e) => [e, why]));
}

/** Every prompt case rendered for the sample config, each under its `===== <args> (exit n)` line. */
const RENDERED = renderPrompts(SAMPLE_CONFIG);
const CASE_TEXTS = RENDERED.split(/^(?====== )/m);
const COORDINATOR = CASE_TEXTS.filter((s) => /^===== coordinator\b/.test(s)).join("");
const DOCS = ["loops/docs", "docs"].flatMap((d) =>
  readdirSync(join(HERE, d))
    .filter((f) => f.endsWith(".md"))
    .map((f) => readFileSync(join(HERE, d, f), "utf8")),
);
/** AGENTS.md and README.md, read whole. */
const ROOT_DOCS = ["AGENTS.md", "README.md"].map((f) => readFileSync(join(HERE, f), "utf8"));
/** Each code-built brief's render, by builder (and variant). */
const RENDERS = await briefRenders();
/** The builders the PRD names (prompt-tool-drift-2): each rendered or skipped with a reason. */
const BUILDERS = [
  "skepticBrief",
  "skepticAgents",
  "briefPrompt",
  "promptLines",
  "wakePrompt",
  "reviewPrompt",
  "pinBumpBrief",
  "headlessPrompt",
  "carryOnPrompt",
  "agentPrompt",
  "helperPrompt",
  "shipBrief",
  "draftPrompt",
  "codeBlockerBrief",
];
/** The task and researcher prompts, rendered with a sample brief as role-prompts.test.mjs renders them. */
const BRIEFED = (() => {
  const dir = tempDir("help-named-brief-");
  const brief = join(dir, "brief.md");
  writeFileSync(brief, '## From the user\n\n- 2026-12-04: "ship v1.4"\n\n## Steps\n\n1. risa ship 1.4.0\n');
  try {
    return renderPrompts(SAMPLE_CONFIG, {
      cases: [
        ["task", "ship-v1", "--brief", brief],
        ["researcher", "flows", "--brief", brief],
      ],
    });
  } finally {
    removeTemp(dir);
  }
})();
/** The eleven trimmed prompts' rendered text: the rendered cases for eight kinds, the coordinator's, the task's and the researcher's. */
const ELEVEN =
  CASE_TEXTS.filter((s) =>
    /^===== (backlog|orchestrator|tender|plan|slice|hotfix|recover|tidy)\b/.test(s),
  ).join("") +
  COORDINATOR +
  BRIEFED;

const NAMED = /\brisa ([a-z][a-z0-9-]*)(?: ([a-z][a-z0-9-]*))?/g;

/** Every `risa <word> [<word>]` in TEXTS: the first words, and the help lines to run (`cmd` or `cmd sub`). */
function named(/** @type {string[]} */ texts) {
  const words = new Set();
  const lines = new Set();
  for (const t of texts)
    for (const m of t.matchAll(NAMED)) {
      words.add(m[1]);
      lines.add(m[2] && BARE_WORD.test(m[2]) ? `${m[1]} ${m[2]}` : m[1]);
    }
  return { words, lines };
}

/** TEXT's backtick spans (a span may wrap a line) and its fenced lines, each one line, a `#` comment cut. */
function rootSpans(/** @type {string} */ text) {
  const fenced = [...text.matchAll(/^```[^\n]*\n([\s\S]*?)^```/gm)].flatMap((m) =>
    m[1].split("\n").map((l) => l.replace(/\s+#.*$/, "")),
  );
  const prose = text.replace(/^```[^\n]*\n[\s\S]*?^```/gm, "");
  return [...fenced, ...(prose.match(/`[^`]+`/g) ?? []).map((s) => s.slice(1, -1).replaceAll("\n", " "))];
}

/** Each `--flag` in SPANS, keyed by the help line of the `risa` command before it. */
function flags(/** @type {string[]} */ spans) {
  /** @type {Map<string, Set<string>>} */
  const found = new Map();
  for (const span of spans)
    for (const seg of span.split(/(?=\brisa )/)) {
      const m = /^risa ([a-z][a-z0-9-]*)(?: ([a-z][a-z0-9-]*))?/.exec(seg);
      if (!m) continue;
      const key = m[2] ? `${m[1]} ${m[2]}` : m[1];
      // After a `--`, the words are another command's.
      for (const f of seg.split(/ -- /)[0].match(/(?<![\w-])--[a-z][a-z0-9-]*/g) ?? []) {
        if (!found.has(key)) found.set(key, new Set());
        found.get(key)?.add(f);
      }
    }
  return found;
}

const NODE_STUB = (/** @type {string} */ rel) =>
  `import { appendFileSync } from "node:fs";\nappendFileSync(process.env.STUB_LOG, ${JSON.stringify(`started ${rel}\n`)});\n`;
const SHELL_STUB = (/** @type {string} */ rel) =>
  `#!/usr/bin/env bash\necho 'started ${rel}' >>"$STUB_LOG"\n`;

/** A temp root: `repo` (git, the sample config, bin/, the routes' files; STUB: every lines entry's a stub), `home`, `machine`. */
function fixture({ stub = false } = {}) {
  const root = realpathSync(testTempDir("help-named-"));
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
  writeFileSync(join(repo, "risa.json"), readFileSync(SAMPLE_CONFIG, "utf8"));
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
  const machine = join(home, ".risa", "machine.json");
  mkdirSync(dirname(machine), { recursive: true });
  writeFileSync(machine, JSON.stringify({ repos: [{ path: repo, work: false }] }));
  return { root, repo, home, machine, log: join(root, "stub.log") };
}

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

/** The eleven prompts' backtick spans, and AGENTS.md's, README.md's and the renders' spans and fenced lines. */
const SPANS = [
  ...(ELEVEN.match(/`[^`\n]+`/g) ?? []).map((s) => s.slice(1, -1)),
  ...[...ROOT_DOCS, ...Object.values(RENDERS)].flatMap(rootSpans),
];
const { words, lines } = named([RENDERED, BRIEFED, ...DOCS, ...ROOT_DOCS, ...Object.values(RENDERS)]);
const FLAGS = flags(SPANS);

/** WORDS no route, spelling, install or prose skip answers. */
const unknownWords = (/** @type {Set<string>} */ ws) =>
  [...ws].filter((w) => !ROUTE_OF.has(w) && w !== "install" && !(w in SKIP));

/** Each `<line> <flag>` of FOUND its line's printed help (HELP, by help line) lacks, exceptions aside. */
function missingFlags(/** @type {Map<string, Set<string>>} */ found, help = printed) {
  const missing = [];
  for (const [line, set] of found) {
    const out = help.get(line);
    expect(out, `${line} --help ran`).toBeTypeOf("string");
    for (const flag of set) {
      const at = new RegExp(`(?<![\\w-])${flag}(?![\\w-])`);
      if (!at.test(out) && !(`${line} ${flag}` in EXCEPTIONS)) missing.push(`${line} ${flag}`);
    }
  }
  return missing;
}
/** Help lines a route answers, split by where help comes from (`install`: bin/risa's own). */
const known = [...lines].filter((l) => ROUTE_OF.has(l.split(" ")[0]) || l.split(" ")[0] === "install");
const fromText = known.filter((l) => ROUTE_OF.get(l.split(" ")[0])?.help === "lines");
const own = known.filter((l) => !fromText.includes(l));

/**
 * Each help line's runs: `--help` after it, and, through the gate (WITH_ARG), at the end of a
 * line with an argument too. An own-help command looks for it where it always has: a flag-only
 * one refuses an unknown argument first, and `doc <role> <section> --help` reads it as part of
 * the section (RISA-2287); a refusal, never an action.
 */
const runsOf = (/** @type {string[]} */ list, withArg = true) =>
  list.flatMap((l) => [[...l.split(" "), "--help"], ...(withArg ? [[...l.split(" "), "x1", "--help"]] : [])]);

/** What `<line> --help` printed, by help line, filled by the runs below. */
const printed = new Map();

describe("every command the prompts and docs name answers --help", () => {
  it("each named word is a route word, a spelling, install or a prose skip", () => {
    expect(unknownWords(words)).toEqual([]);
    expect(Object.keys(SKIP).filter((w) => !words.has(w))).toEqual([]);
    expect(FLAGS.size).toBeGreaterThan(0);
  });

  it(
    `help from the text, starting nothing: ${fromText.join(", ")}`,
    () => {
      const f = fixture({ stub: true });
      for (const res of runAll(f, runsOf(fromText))) {
        const what = res.args.join(" ");
        expect(res.status, `${what}: ${res.err}`).toBe(0);
        const [cmd, sub] = res.args;
        const pair = BARE_WORD.test(sub) && sub !== "x1" ? sub : undefined;
        expect(res.out, what).toBe(commandUsage(NAMES, cmd, pair));
        if (res.args.at(-2) !== "x1") printed.set(res.args.slice(0, -1).join(" "), res.out);
      }
      expect(logOf(f)).toEqual([]);
    },
    scaledWait(180_000),
  );

  it(
    `own help, from the real file: ${own.join(", ")}`,
    () => {
      const f = fixture();
      const failed = [];
      for (const res of runAll(f, runsOf(own, false))) {
        const what = res.args.join(" ");
        if (res.status !== 0 || !res.out.trim())
          failed.push(`${what}: exit ${res.status}, ${res.err.trim()}`);
        printed.set(res.args.slice(0, -1).join(" "), res.out);
      }
      expect(failed).toEqual([]);
    },
    scaledWait(180_000),
  );

  it("each flag the eleven prompts, AGENTS.md, README.md and the brief renders write beside a command is in its --help, or a named exception", () => {
    expect(missingFlags(FLAGS)).toEqual([]);
    const seen = [...FLAGS].flatMap(([line, set]) => [...set].map((flag) => `${line} ${flag}`));
    expect(Object.keys(EXCEPTIONS).filter((e) => !seen.includes(e))).toEqual([]);
  });

  it("an unknown command or flag in a doc's or a brief render's text is flagged", () => {
    // Its own help output (RISA-3383): the flags it reads come from this text alone.
    const help = new Map([["config check", "usage: risa config check [--json]\n"]]);
    const text =
      "Run `risa frobnicate now`, then:\n\n```sh\nrisa config check --no-such-flag  # --fine\n```\n";
    const render = `${RENDERS.helperPrompt}\n${text}`;
    for (const t of [text, render]) {
      expect(unknownWords(named([t]).words)).toEqual(["frobnicate"]);
      expect(missingFlags(flags(rootSpans(t)), help)).toEqual(["config check --no-such-flag"]);
    }
  });

  it("every builder the PRD names is rendered or skipped with a reason", () => {
    const rendered = new Set(Object.keys(RENDERS).map((k) => k.split(" ")[0]));
    expect(BUILDERS.filter((b) => !rendered.has(b) && !SKIPPED_BRIEFS[b])).toEqual([]);
    expect(Object.keys(SKIPPED_BRIEFS).filter((b) => rendered.has(b))).toEqual([]);
  });
});
