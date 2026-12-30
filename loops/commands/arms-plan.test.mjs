// What plan and inbox start (ddd-command-router-1-3-3 slice 1, US 5), each case through the front
// door (`node loops/commands/cli.ts`), and one of each command's (BOTH) through bin/risa too, which
// must print the same (what each refuses before it starts anything runs in-process, last): that the doors hand on alike is arms-starts.test.mjs's. The harness, its temp project and
// markers are test-support/arms-record.ts's; the stubs are this file's: commands/new.sh (it makes the planner's folder),
// prompt.sh, open-session.sh and session.sh (exit STUB_OPEN_EXIT), captain.ts (STUB_CAPTAIN=fail
// fails) and planning/planner-model.ts (a design-fable row; STUB_ROW=unread: none read), each printing or logging
// what it was given. home.ts and machine.ts are the real ones (the front door imports the
// machine module): the inbox keeper, the inbox model and the work switch come from a real machine
// config per case (RISA_MACHINE_CONFIG). Each case checks what it did, read from the stubs' lines:
// the exit code, the session started (session.sh run here, in the background with --headless, or
// the command printed for the user: its folder, name, model, flags and prompt), the helpers it ran
// and where, the project each start was told (RISA_MAIN) and the variables the case is about. The
// inbox re-run from the keeper's checkout starts the session with the keeper as its project, never
// the hop's own program. No output is compared as text.
// Tests ./arms.ts and ./arms-checkout.ts through bin/risa and ./cli.ts.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { prefixesOf } from "./here.ts";
import { startArms } from "./start-arms.ts";
import { SAMPLE, git, installed, launches, runs } from "../test-support/arms-record.ts";
import { childEnv } from "../test-support/test-env.mjs";
import { copyBacklog } from "../test-support/test-backlog-files.mjs";
import { scaledWait } from "../test-support/test-limits.mjs";
import { copyLoops } from "../test-support/test-loops-files.mjs";
import { testTempDir } from "../test-support/test-temp.mjs";

/** @typedef {import("../test-support/arms-record.ts").Project} Project */
/** @typedef {import("../test-support/arms-record.ts").Case} Case */
/** @typedef {import("../test-support/arms-record.ts").Seen} Seen */
/**
 * What a case does: its exit code; the session started ([how, folder, name, model], folders from
 * <root>), its flags before `--` and its prompt's arguments; the helpers the log holds, in order
 * ([file under loops/, folder]); the variables every start was given (RISA_MAIN the repo's unless
 * named); the tool folder its programs ran from (the repo's unless named).
 * @typedef {{ code: number, launch?: [string, string, string, string], flags?: string[], prompt?: string[], ran?: [string, string][], env?: Record<string, string>, tool?: string }} Want
 * @typedef {Case & { want: Want }} PlanCase
 */

const PLAN_P = "repo/.loops/plan-p";
const RELEASE = "home/.risa/releases/v9.9.9";
/** @type {[string, string]} */
const RAN_CAPTAIN = ["sessions/captain.ts", "repo"];
/** @type {[string, string]} */
const RAN_BACKLOG_PROMPT = ["prompt.sh", "repo"];
/** @type {[string, string]} */
const RAN_NEW = ["commands/new.sh", "repo"];
/** @type {[string, string]} */
const RAN_INBOX_PROMPT = ["prompt.sh", "repo"];

/** The lines a bash stub prints: its file, arguments, folder, variables, CDPATH, PATH. */
const SHELL_LINES = `stub_lines() {
  printf 'file %s\\n' "$0"
  for a in "$@"; do printf 'arg %s\\n' "$a"; done
  printf 'pwd %s\\n' "$(pwd -P)"
  env | grep -E '^(RISA_[A-Za-z0-9_]*|TRUNK)=' | LC_ALL=C sort | sed 's/^/env /'
  if [[ -n \${CDPATH+x} ]]; then echo 'cdpath set'; else echo 'cdpath unset'; fi
  if [[ $PATH == "$STUB_PATH" ]]; then echo 'path same'
  elif [[ $PATH == *":$STUB_PATH" ]]; then echo "path first \${PATH%":$STUB_PATH"}"
  else echo 'path other'; fi
}`;

/** A start (session.sh, open-session.sh): what it was given, on stdout; exit STUB_OPEN_EXIT. */
const START = `#!/usr/bin/env bash
${SHELL_LINES}
stub_lines "$@"
exit "\${STUB_OPEN_EXIT:-0}"
`;

/** commands/new.sh: what it was given, to the log; makes the planner's folder the arm goes on to use. */
const NEW = `#!/usr/bin/env bash
${SHELL_LINES}
stub_lines "$@" >> "$STUB_LOG"
mkdir -p "$(git rev-parse --path-format=absolute --git-common-dir)/../.loops/$1-$2"
`;

/** prompt.sh: what it was given, to the log; the prompt on stdout. */
const PROMPT = `#!/usr/bin/env bash
${SHELL_LINES}
stub_lines "$@" >> "$STUB_LOG"
echo "the $* prompt"
`;

/** A Node helper whose answer the arm reads: what it was given, to the log; BODY answers. */
const NODE_STUB = (/** @type {string} */ body) => `import { appendFileSync } from "node:fs";
const env = process.env;
const lines = [\`file \${process.argv[1]}\`, ...process.argv.slice(2).map((a) => \`arg \${a}\`), \`pwd \${process.cwd()}\`];
for (const k of Object.keys(env).filter((k) => /^RISA_/.test(k) || k === "TRUNK").sort()) lines.push(\`env \${k}=\${env[k]}\`);
lines.push(env.CDPATH === undefined ? "cdpath unset" : "cdpath set");
const p = env.PATH ?? "";
const base = env.STUB_PATH ?? "";
lines.push(p === base ? "path same" : p.endsWith(\`:\${base}\`) ? \`path first \${p.slice(0, -base.length - 1)}\` : "path other");
if (env.STUB_LOG) appendFileSync(env.STUB_LOG, \`\${lines.join("\\n")}\\n\`);
${body}
`;

/** The names the module at PATH under loops/ exports, for its stub. */
const exportsOf = (/** @type {string} */ path) =>
  [
    ...readFileSync(new URL(`../${path}`, import.meta.url), "utf8").matchAll(
      /^export (?:async )?(?:const|function) (\w+)/gm,
    ),
  ].map(([, name]) => name);

/** The captain: a fictional name; STUB_CAPTAIN=fail fails. */
const CAPTAIN_RUN = NODE_STUB(`if (env.STUB_CAPTAIN === "fail") process.exit(1);
console.log("captain-orla");
`);
/** Sessions' door imports captain.ts too (a start asks it which program runs): the stub speaks only when it is the file started. */
const CAPTAIN = CAPTAIN_RUN.replace("\n", '\nif (process.argv[1]?.endsWith("/captain.ts")) {\n').concat(
  `}\nexport const ${exportsOf("sessions/captain.ts")
    .map((n) => `${n} = undefined`)
    .join(", ")};\n`,
);

/** The planner's topic's row: a design-fable one; STUB_ROW=unread: it didn't read. */
const ROW = `export const flagsOrNull = () => (process.env.STUB_ROW === "unread" ? null : ["design-fable"]);\n`;

/** The stubs over TOOL's loops/, with the inbox keeper, the inbox store and what they import. */
function stubTool(/** @type {string} */ tool) {
  copyLoops(tool, { roots: ["loops/fleet/inbox-keeper.ts", "loops/commands/commands.ts"], extra: [] });
  copyBacklog(tool, { roots: ["loops/fleet/inbox-keeper.ts"], cli: false });
  const put = (/** @type {string} */ rel, /** @type {string} */ text) => {
    mkdirSync(join(tool, "loops", rel, ".."), { recursive: true });
    writeFileSync(join(tool, "loops", rel), text, { mode: 0o755 });
  };
  put("commands/new.sh", NEW);
  put("prompt.sh", PROMPT);
  put("sessions/open-session.sh", START);
  put("sessions/session.sh", START);
  put("sessions/captain.ts", CAPTAIN);
  put("planning/planner-model.ts", ROW);
}

/** C's own setup, then the stubs in TOOL. */
const stubAfter =
  (/** @type {Case} */ c, /** @type {(f: Project) => string} */ tool) => (/** @type {Project} */ f) => {
    c.setup?.(f);
    stubTool(tool(f));
  };

/** The cases run through both doors, one a command: the open with no terminal, a relative --dir. */
const BOTH = ["--open headless", "--dir and --managed"];

/**
 * C with the stubs in its tool, through the front door alone unless in BOTH: in the project its
 * cases copy, or, for a tool elsewhere, put there after the case's own setup.
 */
const stubbed = (/** @type {PlanCase} */ c) =>
  /** @type {PlanCase} */ ({
    ...c,
    frontOnly: !BOTH.includes(c.name),
    ...(c.tool ? { setup: stubAfter(c, c.tool) } : { base: stubTool }),
  });

/** A machine config at ROOT/machine.json: REPOS (functions of the project) as its repos, SESSIONS. */
const machine =
  (
    /** @type {(f: Project) => Record<string, unknown>[]} */ repos,
    /** @type {Record<string, unknown>} */ sessions = {},
  ) =>
  (/** @type {Project} */ f) => {
    const file = join(f.root, "machine.json");
    const m = { repos: repos(f), ...(Object.keys(sessions).length ? { sessions } : {}) };
    writeFileSync(file, `${JSON.stringify(m, null, 2)}\n`);
    return { RISA_MACHINE_CONFIG: file };
  };

/** An inbox group in a project's config. */
const inboxGroup = (/** @type {any} */ c) => {
  c.inbox = { repo: "git@example.com:fleet/inbox.git" };
};

/** The inbox keeper: ROOT/keeper, a repo of its own with an inbox group. */
const keeper = (/** @type {Project} */ f) => {
  const k = join(f.root, "keeper");
  mkdirSync(k);
  git(f.root, "init", "-q", "-b", SAMPLE.branches.trunk, k);
  const config = structuredClone(SAMPLE);
  config.name = "keeper";
  inboxGroup(config);
  writeFileSync(join(k, "risa.json"), `${JSON.stringify(config, null, 2)}\n`);
  git(k, "-c", "user.email=test@example.com", "-c", "user.name=Test", "add", "-A");
  git(
    k,
    "-c",
    "user.email=test@example.com",
    "-c",
    "user.name=Test",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-qm",
    "init",
  );
};

/** An inbox folder that is there already. */
const kept = (/** @type {Project} */ f) => mkdirSync(join(f.root, "inbox"));
const keptEnv = (/** @type {Project} */ f) => ({ RISA_INBOX_DIR: join(f.root, "inbox") });

/** A planner's folder already there. */
const planDir = (/** @type {Project} */ f) => mkdirSync(join(f.repo, ".loops/plan-p"), { recursive: true });
/** The RECORD the session NAME left. */
const ranBefore = (/** @type {Project} */ f, /** @type {string} */ name, /** @type {object} */ record) => {
  const dir = join(f.repo, ".loops/.sessions");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${name}.json`), JSON.stringify(record));
};
const formerIds = (/** @type {any} */ c) => {
  c.backlog.formerIdPrefix = "OLD";
};

/** @type {PlanCase[]} */
const PLAN = [
  {
    name: "no topic, --open",
    want: { code: 0, launch: ["session", "repo", "backlog", "opus"], ran: [RAN_CAPTAIN, RAN_BACKLOG_PROMPT] },
    args: ["plan", "--open"],
  },
  {
    name: "no topic, --model",
    want: {
      code: 0,
      launch: ["session", "repo", "backlog", "sonnet"],
      flags: ["--kind", "backlog", "--model-by", "asked"],
      ran: [RAN_CAPTAIN, RAN_BACKLOG_PROMPT],
    },
    args: ["plan", "--model", "sonnet"],
  },
  {
    name: "no topic, a backlog session that ran before on the model it was asked for (RISA-5902)",
    want: {
      code: 0,
      launch: ["session", "repo", "backlog", "sonnet"],
      flags: ["--kind", "backlog", "--model-by", "asked"],
      ran: [RAN_CAPTAIN, RAN_BACKLOG_PROMPT],
    },
    args: ["plan"],
    setup: (f) => ranBefore(f, "backlog", { kind: "backlog", model: "sonnet", modelBy: "asked" }),
  },
  {
    name: "no topic, the captain failing",
    want: { code: 1, ran: [RAN_CAPTAIN] },
    args: ["plan"],
    env: () => ({ STUB_CAPTAIN: "fail" }),
  },
  {
    name: "no topic, a sessions folder inherited",
    want: {
      code: 0,
      launch: ["session", "repo", "backlog", "opus"],
      ran: [RAN_CAPTAIN, RAN_BACKLOG_PROMPT],
      env: { RISA_SESSIONS_DIR: "<root>/s" },
    },
    args: ["plan"],
    env: (f) => ({ RISA_SESSIONS_DIR: join(f.root, "s") }),
  },
  {
    name: "a topic, its folder made",
    want: {
      code: 0,
      launch: ["hint", PLAN_P, "plan-p", "fable"],
      prompt: ["plan", "p"],
      ran: [RAN_NEW],
    },
    args: ["plan", "p"],
  },
  {
    name: "a topic, its folder there",
    want: { code: 0, launch: ["hint", PLAN_P, "plan-p", "fable"], ran: [] },
    args: ["plan", "p"],
    setup: planDir,
  },
  {
    name: "items in both id forms",
    want: {
      code: 0,
      launch: ["hint", PLAN_P, "plan-p", "fable"],
      prompt: ["plan", "p", "SAM-12", "SAM-7"],
      ran: [RAN_NEW],
    },
    args: ["plan", "p", "SAM-12", "OLD-7"],
    config: formerIds,
  },
  {
    name: "--model, apart",
    want: { code: 0, launch: ["hint", PLAN_P, "plan-p", "haiku"], ran: [RAN_NEW] },
    args: ["plan", "p", "--model", "haiku"],
  },
  {
    name: "--model=, joined, before the topic",
    want: { code: 0, launch: ["hint", PLAN_P, "plan-p", "sonnet"], ran: [RAN_NEW] },
    args: ["plan", "--model=sonnet", "p"],
  },
  {
    name: "--model of another program's: started on it in the background, though it would open here",
    want: {
      code: 0,
      launch: ["session", PLAN_P, "plan-p", "gpt-test"],
      flags: ["--kind", "plan", "--topic", "p", "--model-by", "asked", "--headless", "--cli", "codex"],
      ran: [RAN_NEW, ["prompt.sh", PLAN_P]],
      env: { RISA_OPEN_HERE: "1" },
    },
    args: ["plan", "p", "--open", "--model", "gpt-test"],
    env: () => ({ RISA_OPEN_HERE: "1" }),
  },
  {
    name: "the topic's row unread",
    want: { code: 0, launch: ["hint", PLAN_P, "plan-p", "opus"], ran: [RAN_NEW] },
    args: ["plan", "p"],
    env: () => ({ STUB_ROW: "unread" }),
  },
  {
    name: "a planner that ran before on the model it was asked for",
    want: {
      code: 0,
      launch: ["hint", PLAN_P, "plan-p", "haiku"],
      flags: ["--model-by", "asked"],
      ran: [RAN_NEW],
    },
    args: ["plan", "p"],
    setup: (f) => ranBefore(f, "plan-p", { kind: "plan", topic: "p", model: "haiku", modelBy: "asked" }),
  },
  {
    name: "--open with a terminal stand-in",
    want: {
      code: 0,
      launch: ["session", PLAN_P, "plan-p", "fable"],
      flags: ["--kind", "plan", "--topic", "p", "--model-by", "row"],
      prompt: ["plan", "p", "SAM-3"],
      ran: [RAN_NEW, ["prompt.sh", PLAN_P]],
      env: { RISA_OPEN_HERE: "1" },
    },
    args: ["plan", "p", "SAM-3", "--open"],
    env: () => ({ RISA_OPEN_HERE: "1" }),
  },
  {
    name: "--open headless",
    want: {
      code: 0,
      launch: ["session", PLAN_P, "plan-p", "fable"],
      flags: ["--kind", "plan", "--topic", "p", "--model-by", "row", "--headless"],
      prompt: ["plan", "p", "SAM-3"],
      ran: [RAN_NEW, ["prompt.sh", PLAN_P]],
    },
    args: ["plan", "p", "--open", "SAM-3"],
  },
  {
    name: "--open headless, the launch failing",
    want: {
      code: 3,
      launch: ["session", PLAN_P, "plan-p", "fable"],
      flags: ["--kind", "plan", "--topic", "p", "--model-by", "row", "--headless"],
      ran: [RAN_NEW, ["prompt.sh", PLAN_P]],
    },
    args: ["plan", "p", "--open"],
    env: () => ({ STUB_OPEN_EXIT: "3" }),
  },
  {
    name: "the work switch off",
    want: { code: 3, ran: [] },
    args: ["plan", "p"],
    env: machine((f) => [{ path: f.repo, work: false }]),
  },
  {
    name: "the work switch off, with a model named",
    want: { code: 3, ran: [] },
    args: ["plan", "p", "--model", "opus"],
    env: machine((f) => [{ path: f.repo, work: false }]),
  },
  {
    // The model's own refusal, 1, never the switch's 3: it is looked at first (RISA-6095).
    name: "the work switch off, with a model no program runs",
    want: { code: 1, ran: [] },
    args: ["plan", "p", "--model", "warble-3"],
    env: machine((f) => [{ path: f.repo, work: false }]),
  },
  {
    name: "in a topic's worktree",
    want: {
      code: 0,
      launch: ["hint", PLAN_P, "plan-p", "fable"],
      ran: [["commands/new.sh", "repo/.loops/t"]],
    },
    args: ["plan", "p"],
    at: "wt",
  },
  {
    name: "no topic, in a topic's worktree",
    want: {
      code: 0,
      launch: ["session", "repo", "backlog", "opus"],
      ran: [["sessions/captain.ts", "repo/.loops/t"], RAN_BACKLOG_PROMPT],
    },
    args: ["plan"],
    at: "wt",
  },
  {
    name: "an installed copy",
    want: {
      code: 0,
      launch: ["session", PLAN_P, "plan-p", "fable"],
      ran: [RAN_NEW, ["prompt.sh", PLAN_P]],
      tool: RELEASE,
    },
    args: ["plan", "p", "--open"],
    ...installed,
  },
];

/** @type {PlanCase[]} */
const INBOX = [
  {
    name: "a fresh folder",
    want: { code: 0, launch: ["session", "home/.risa/inbox", "inbox", "sonnet"], ran: [RAN_INBOX_PROMPT] },
    args: ["inbox"],
  },
  {
    name: "its folder there",
    want: {
      code: 0,
      launch: ["session", "inbox", "inbox", "sonnet"],
      flags: ["--kind", "inbox"],
      ran: [RAN_INBOX_PROMPT],
    },
    args: ["inbox"],
    setup: kept,
    env: keptEnv,
  },
  {
    name: "--model, apart",
    want: { code: 0, launch: ["session", "inbox", "inbox", "opus"], ran: [RAN_INBOX_PROMPT] },
    args: ["inbox", "--model", "opus"],
    setup: kept,
    env: keptEnv,
  },
  {
    name: "--model=, joined",
    want: { code: 0, launch: ["session", "inbox", "inbox", "haiku"], ran: [RAN_INBOX_PROMPT] },
    args: ["inbox", "--model=haiku"],
    setup: kept,
    env: keptEnv,
  },
  {
    name: "--dir and --managed",
    want: {
      code: 0,
      launch: ["session", "outside/in box", "inbox", "sonnet"],
      flags: ["--kind", "inbox", "--managed"],
      ran: [["prompt.sh", "outside"]],
    },
    args: ["inbox", "--dir", "in box", "--managed"],
    at: "outside",
  },
  // RISA-4100: rotate-into.sh's check before it ends the old inbox session; nothing started.
  {
    name: "--check, a folder that passes",
    want: { code: 0 },
    args: ["inbox", "--check"],
    setup: kept,
    env: keptEnv,
  },
  {
    name: "the machine config's inbox model",
    want: { code: 0, launch: ["session", "inbox", "inbox", "haiku"], ran: [RAN_INBOX_PROMPT] },
    args: ["inbox"],
    setup: kept,
    env: (f) => ({ ...keptEnv(f), ...machine((g) => [{ path: g.repo }], { inboxModel: "haiku" })(f) }),
  },
  {
    name: "the machine config's inbox model, another program's",
    want: { code: 0, launch: ["session", "inbox", "inbox", "gpt-test"], ran: [RAN_INBOX_PROMPT] },
    args: ["inbox"],
    setup: kept,
    env: (f) => ({ ...keptEnv(f), ...machine((g) => [{ path: g.repo }], { inboxModel: "gpt-test" })(f) }),
  },
  {
    name: "an inbox group, no machine config",
    want: { code: 1 },
    args: ["inbox"],
    config: inboxGroup,
    setup: kept,
    env: keptEnv,
  },
  {
    name: "an inbox group, this repo the keeper",
    want: { code: 0, launch: ["session", "inbox", "inbox", "sonnet"], ran: [RAN_INBOX_PROMPT] },
    args: ["inbox"],
    config: inboxGroup,
    setup: kept,
    env: (f) => ({ ...keptEnv(f), ...machine((g) => [{ path: g.repo }])(f) }),
  },
  {
    name: "the re-run from the keeper's checkout",
    want: {
      code: 0,
      launch: ["session", "inbox", "inbox", "opus"],
      ran: [["prompt.sh", "keeper"]],
      env: { RISA_MAIN: "<root>/keeper" },
    },
    args: ["inbox", "--model", "opus"],
    config: inboxGroup,
    setup: (f) => {
      kept(f);
      keeper(f);
    },
    env: (f) => ({
      ...keptEnv(f),
      ...machine((g) => [{ path: join(g.root, "keeper"), work: true }, { path: g.repo }])(f),
    }),
  },
  {
    name: "the re-run, a sessions folder inherited",
    want: {
      code: 0,
      launch: ["session", "inbox", "inbox", "sonnet"],
      ran: [["prompt.sh", "keeper"]],
      env: { RISA_MAIN: "<root>/keeper", RISA_SESSIONS_DIR: "<root>/keeper/.loops/.sessions" },
    },
    args: ["inbox"],
    config: inboxGroup,
    setup: (f) => {
      kept(f);
      keeper(f);
    },
    env: (f) => ({
      ...keptEnv(f),
      RISA_SESSIONS_DIR: join(f.repo, ".loops/.sessions"),
      ...machine((g) => [{ path: join(g.root, "keeper") }, { path: g.repo }])(f),
    }),
  },
  {
    name: "in a topic's worktree",
    want: { code: 0, launch: ["session", "inbox", "inbox", "sonnet"], ran: [["prompt.sh", "repo/.loops/t"]] },
    args: ["inbox"],
    at: "wt",
    setup: kept,
    env: keptEnv,
  },
  {
    name: "an installed copy",
    want: {
      code: 0,
      launch: ["session", "inbox", "inbox", "sonnet"],
      ran: [RAN_INBOX_PROMPT],
      tool: RELEASE,
    },
    args: ["inbox"],
    ...installed,
    setup: (f) => {
      installed.setup(f);
      kept(f);
    },
    env: (f) => ({ ...installed.env(f), ...keptEnv(f) }),
  },
];

/** A folder under <root> as a want names it. */
const rel = (/** @type {string} */ p) => p.replace(/^<root>\/?/, "");

/** Checks one door's run SEEN of case C against its want. */
function check(/** @type {PlanCase} */ c, /** @type {Seen} */ seen) {
  const w = c.want;
  const tool = `<root>/${w.tool ?? "repo"}/`;
  const at = `${c.name}: `;
  expect(seen.code, `${at}exit code (stderr: ${seen.err})`).toBe(w.code);
  const got = launches(seen);
  expect(
    got.map((l) => [l.how, rel(l.dir), l.name, l.model]),
    `${at}the session started`,
  ).toEqual(w.launch ? [w.launch] : []);
  if (w.launch) expect(got[0].script, `${at}session.sh's tool`).toBe(`${tool}loops/sessions/session.sh`);
  if (w.flags) expect(got[0].flags, `${at}the session's flags`).toEqual(w.flags);
  if (w.prompt) expect(got[0].prompt, `${at}the prompt's arguments`).toEqual(w.prompt);
  expect(
    seen.logged.map((s) => [s.file.replace(`${tool}loops/`, ""), rel(s.pwd)]),
    `${at}the helpers run`,
  ).toEqual(w.ran ?? []);
  const env = { RISA_MAIN: "<root>/repo", ...w.env };
  for (const s of [...seen.started, ...seen.logged]) {
    expect(s.file.startsWith(tool), `${at}${s.file} from the tool`).toBe(true);
    expect(s.cdpath, `${at}${s.file}: CDPATH unset`).toBe(false);
    for (const [k, v] of Object.entries(env)) expect(s.env[k], `${at}${s.file}: ${k}`).toBe(v);
  }
}

describe("what plan and inbox start", () => {
  it(
    "each case starts what it should; one of each command, the same through both doors",
    async () => {
      const cases = [...PLAN.map(stubbed), ...INBOX.map(stubbed)];
      const { seen, differ } = await runs(
        cases.map((c, i) => /** @type {[string, Case]} */ ([i < PLAN.length ? "plan" : "inbox", c])),
      );
      expect(differ).toEqual([]);
      cases.forEach((c, i) => check(c, seen[i]));
    },
    scaledWait(150_000),
  );
});

// What the two commands refuse before they start or make anything, in-process: a door's child adds
// nothing to them. Each is code 1 with nothing started; the folder an inbox is refused in is told apart
// by the same command in a folder that passes.
describe("plan's and inbox's refusals", () => {
  const project = () => {
    const root = testTempDir("arms-plan-args-");
    const main = join(root, "repo");
    mkdirSync(main);
    git(main, "init", "-q");
    const inbox = join(root, "inbox");
    mkdirSync(inbox);
    /** The code of `risa WORD ARGS` with ENV, and whether it started a session. */
    const run = (/** @type {string[]} */ args, /** @type {Record<string, string>} */ env = {}) => {
      const starts = [];
      const arm = startArms.find(([w]) => w === args[0])?.[1];
      if (!arm) throw new Error(`no ${args[0]} arm`);
      /** @type {import("./here.ts").Here} */
      const h = {
        main,
        loops: join(main, ".loops"),
        dir: main,
        env: /** @type {Record<string, string>} */ (
          childEnv({
            PATH: process.env.PATH ?? "",
            HOME: root,
            RISA_MACHINE_CONFIG: "",
            RISA_INBOX_DIR: inbox,
            ...env,
          })
        ),
        config: SAMPLE,
        prefixes: prefixesOf(SAMPLE),
      };
      const code = arm(args[0], args.slice(1), h, (file) => {
        starts.push(file);
        return 0;
      });
      return [code, starts.length];
    };
    return { root, main, inbox, run };
  };
  const REFUSED = [1, 0];

  it("each refused argument ends with 1, starting nothing and making no folder", () => {
    const { root, main, run } = project();
    for (const args of [
      ["plan", "p", "--model"],
      ["plan", "p", "--model", "--open"],
      ["plan", "p", "--model="],
      // A model no program runs, refused where it is named.
      ["plan", "p", "--model", "warble-3"],
      ["plan", "--open", "p"],
      ["inbox", "--model"],
      ["inbox", "--model", "--managed"],
      ["inbox", "--model="],
      ["inbox", "--dir"],
      ["inbox", "--open"],
    ])
      expect(run(args), args.join(" ")).toEqual(REFUSED);
    // The machine config's inbox model, one nobody runs.
    const machine = join(root, "machine.json");
    writeFileSync(machine, JSON.stringify({ repos: [{ path: main }], sessions: { inboxModel: "warble-3" } }));
    expect(run(["inbox"], { RISA_MACHINE_CONFIG: machine })).toEqual(REFUSED);
    expect(existsSync(join(main, ".loops"))).toBe(false);
  });

  it("inbox refuses a folder in a git repo or under a CLAUDE.md, CLAUDE.local.md or AGENTS.md, --check too", () => {
    const { root, inbox, run } = project();
    expect(run(["inbox", "--dir", "sub/in"]), "in a git repo").toEqual(REFUSED);
    // The one that passes, which the rest differ from by the file above them.
    expect(run(["inbox", "--check"], { RISA_INBOX_DIR: inbox })).toEqual([0, 0]);
    for (const file of ["CLAUDE.md", "CLAUDE.local.md", "AGENTS.md"]) {
      const held = join(root, `held-${file}`);
      mkdirSync(join(held, "in"), { recursive: true });
      writeFileSync(join(held, file), "# rules\n");
      for (const args of [["inbox"], ["inbox", "--check"]])
        expect(run(args, { RISA_INBOX_DIR: join(held, "in") }), `${args.join(" ")} under ${file}`).toEqual(
          REFUSED,
        );
    }
  });
});
