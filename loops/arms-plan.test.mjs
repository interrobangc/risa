// The record of what plan and inbox start and print (ddd-command-router-1-3-3 slice 1, US 5):
// written from prd.sh's plan and inbox arms before either moved to TypeScript, and compared byte
// for byte from then on (sample-project/arm-plan-golden.txt). The harness, its temp project and
// markers are arms-record.ts's; the stubs are this file's: new.sh (it makes the planner's folder),
// prompt.sh, open-session.sh (exit STUB_OPEN_EXIT), session.sh, captain.mjs (STUB_CAPTAIN=fail
// fails) and sessions/planner-model.ts (STUB_PLANNER: a model, or fail), each printing or logging
// what it was given. home.mjs and machine.mjs are the real ones (the front door imports the
// machine module): the inbox keeper, the inbox model and the work switch come from a real machine
// config per case (RISA_MACHINE_CONFIG), and the block holds their effect, the folders and model
// the start was given. The inbox re-run from the keeper's checkout holds the final session start
// and the folder it ran in, never the hop's own program.
//
// A deliberate change to what plan or inbox starts or prints updates this record in the same
// change (`pnpm exec vitest run loops/arms-plan.test.mjs -u`).
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { SAMPLE, git, installed, nvmrc, record } from "./arms-record.ts";
import { copyBacklog } from "./test-backlog-files.mjs";
import { copyLoops } from "./test-loops-files.mjs";

const GOLDEN = fileURLToPath(new URL("./sample-project/arm-plan-golden.txt", import.meta.url));

/** @typedef {import("./arms-record.ts").Project} Project */
/** @typedef {import("./arms-record.ts").Case} Case */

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

/** new.sh: what it was given, to the log; makes the planner's folder the arm goes on to use. */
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

/** The captain: a fictional name; STUB_CAPTAIN=fail fails. */
const CAPTAIN = NODE_STUB(`if (env.STUB_CAPTAIN === "fail") process.exit(1);
console.log("captain-orla");
`);

/** The planner's model: STUB_PLANNER (default fable); fail fails. */
const PLANNER = NODE_STUB(`if (env.STUB_PLANNER === "fail") process.exit(1);
console.log(env.STUB_PLANNER ?? "fable");
`);

/** The tool folder a case runs (its tool, else the repo's own). */
const toolOf = (/** @type {Case} */ c, /** @type {Project} */ f) => (c.tool ? c.tool(f) : f.repo);

/** The stubs over TOOL's loops/, with home.mjs, the inbox store and what they import. */
function stubTool(/** @type {string} */ tool) {
  copyLoops(tool, { roots: ["loops/home.mjs", "loops/commands.ts"], extra: [] });
  copyBacklog(tool, { roots: ["loops/home.mjs"], cli: false });
  const put = (/** @type {string} */ rel, /** @type {string} */ text) => {
    mkdirSync(join(tool, "loops", rel, ".."), { recursive: true });
    writeFileSync(join(tool, "loops", rel), text, { mode: 0o755 });
  };
  put("new.sh", NEW);
  put("prompt.sh", PROMPT);
  put("open-session.sh", START);
  put("session.sh", START);
  put("captain.mjs", CAPTAIN);
  put("sessions/planner-model.ts", PLANNER);
}

/** C with the stubs put in its tool after its own setup. */
const stubbed = (/** @type {Case} */ c) =>
  /** @type {Case} */ ({
    ...c,
    setup: (f) => {
      c.setup?.(f);
      stubTool(toolOf(c, f));
    },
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

/** A folder under ROOT holding FILE, and the inbox folder inside it. */
const under = (/** @type {string} */ file) => ({
  setup: (/** @type {Project} */ f) => {
    mkdirSync(join(f.root, "held/in"), { recursive: true });
    writeFileSync(join(f.root, "held", file), "# rules\n");
  },
  env: (/** @type {Project} */ f) => ({ RISA_INBOX_DIR: join(f.root, "held/in") }),
});

/** An inbox folder that is there already. */
const kept = (/** @type {Project} */ f) => mkdirSync(join(f.root, "inbox"));
const keptEnv = (/** @type {Project} */ f) => ({ RISA_INBOX_DIR: join(f.root, "inbox") });

/** A planner's folder already there. */
const planDir = (/** @type {Project} */ f) => mkdirSync(join(f.repo, ".loops/plan-p"), { recursive: true });
const formerIds = (/** @type {any} */ c) => {
  c.backlog.formerIdPrefix = "OLD";
};

/** @type {Case[]} */
const PLAN = [
  { name: "no topic: the backlog session", args: ["plan"] },
  { name: "no topic, --open", args: ["plan", "--open"] },
  { name: "no topic, --model", args: ["plan", "--model", "sonnet"] },
  { name: "no topic, more after --open", args: ["plan", "--open", "p"] },
  { name: "no topic, the captain failing", args: ["plan"], env: () => ({ STUB_CAPTAIN: "fail" }) },
  {
    name: "no topic, a sessions folder inherited",
    args: ["plan"],
    env: (f) => ({ RISA_SESSIONS_DIR: join(f.root, "s") }),
  },
  { name: "a topic, its folder made", args: ["plan", "p"] },
  { name: "a topic, its folder there", args: ["plan", "p"], setup: planDir },
  { name: "items in both id forms", args: ["plan", "p", "SAM-12", "OLD-7"], config: formerIds },
  { name: "--model, apart", args: ["plan", "p", "--model", "haiku"] },
  { name: "--model=, joined, before the topic", args: ["plan", "--model=sonnet", "p"] },
  { name: "--model with no name", args: ["plan", "p", "--model"] },
  { name: "--model followed by a flag", args: ["plan", "p", "--model", "--open"] },
  { name: "--model= empty", args: ["plan", "p", "--model="] },
  { name: "the planner's model failing", args: ["plan", "p"], env: () => ({ STUB_PLANNER: "fail" }) },
  {
    name: "the planner's model on a row",
    args: ["plan", "p"],
    env: () => ({ STUB_PLANNER: "fable-design" }),
  },
  { name: "an unknown argument", args: ["plan", "p", "--fast"] },
  {
    name: "--open with a terminal stand-in",
    args: ["plan", "p", "SAM-3", "--open"],
    env: () => ({ RISA_OPEN_HERE: "1" }),
  },
  { name: "--open headless", args: ["plan", "p", "--open", "SAM-3"] },
  {
    name: "--open headless, still starting",
    args: ["plan", "p", "--open"],
    env: () => ({ STUB_OPEN_EXIT: "67" }),
  },
  {
    name: "--open headless, the open failing",
    args: ["plan", "p", "--open"],
    env: () => ({ STUB_OPEN_EXIT: "3" }),
  },
  {
    name: "the work switch off",
    args: ["plan", "p"],
    env: machine((f) => [{ path: f.repo, work: false }]),
  },
  {
    name: "the work switch on",
    args: ["plan", "p"],
    env: machine((f) => [{ path: f.repo, work: true }]),
  },
  { name: "in a topic's worktree", args: ["plan", "p"], at: "wt" },
  { name: "no topic, in a topic's worktree", args: ["plan"], at: "wt" },
  { name: "in a subfolder", args: ["plan", "p"], at: "sub/dir" },
  { name: "an installed copy", args: ["plan", "p", "--open"], ...installed },
  { name: "an .nvmrc naming a Node not installed", args: ["plan", "p"], setup: nvmrc("19") },
];

/** @type {Case[]} */
const INBOX = [
  { name: "a fresh folder", args: ["inbox"] },
  { name: "its folder there", args: ["inbox"], setup: kept, env: keptEnv },
  { name: "--model, apart", args: ["inbox", "--model", "opus"], setup: kept, env: keptEnv },
  { name: "--model=, joined", args: ["inbox", "--model=haiku"], setup: kept, env: keptEnv },
  { name: "--model with no name", args: ["inbox", "--model"], setup: kept, env: keptEnv },
  { name: "--model followed by a flag", args: ["inbox", "--model", "--managed"], setup: kept, env: keptEnv },
  { name: "--model= empty", args: ["inbox", "--model="], setup: kept, env: keptEnv },
  { name: "--dir and --managed", args: ["inbox", "--dir", "in box", "--managed"], at: "outside" },
  { name: "--dir with no folder", args: ["inbox", "--dir"] },
  { name: "an unknown argument", args: ["inbox", "--open"], setup: kept, env: keptEnv },
  { name: "a folder inside a git repo", args: ["inbox", "--dir", "sub/in"] },
  { name: "a folder under a CLAUDE.md", args: ["inbox"], ...under("CLAUDE.md") },
  { name: "a folder under a CLAUDE.local.md", args: ["inbox"], ...under("CLAUDE.local.md") },
  { name: "a folder under an AGENTS.md", args: ["inbox"], ...under("AGENTS.md") },
  {
    name: "the machine config's inbox model",
    args: ["inbox"],
    setup: kept,
    env: (f) => ({ ...keptEnv(f), ...machine((g) => [{ path: g.repo }], { inboxModel: "haiku" })(f) }),
  },
  {
    name: "the machine config not loading",
    args: ["inbox"],
    setup: (f) => {
      kept(f);
      writeFileSync(join(f.root, "machine.json"), "{ not json\n");
    },
    env: (f) => ({ ...keptEnv(f), RISA_MACHINE_CONFIG: join(f.root, "machine.json") }),
  },
  {
    name: "an inbox group, no machine config",
    args: ["inbox"],
    config: inboxGroup,
    setup: kept,
    env: keptEnv,
  },
  {
    name: "an inbox group, this repo the keeper",
    args: ["inbox"],
    config: inboxGroup,
    setup: kept,
    env: (f) => ({ ...keptEnv(f), ...machine((g) => [{ path: g.repo }])(f) }),
  },
  {
    name: "the re-run from the keeper's checkout",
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
    name: "the keeper's work switch off: the first with inbox on",
    args: ["inbox"],
    config: inboxGroup,
    setup: (f) => {
      kept(f);
      keeper(f);
    },
    env: (f) => ({
      ...keptEnv(f),
      ...machine((g) => [{ path: join(g.root, "keeper"), work: false }, { path: g.repo }])(f),
    }),
  },
  { name: "in a topic's worktree", args: ["inbox"], at: "wt", setup: kept, env: keptEnv },
  { name: "in a subfolder", args: ["inbox"], at: "sub/dir", setup: kept, env: keptEnv },
  {
    name: "an installed copy",
    args: ["inbox"],
    ...installed,
    setup: (f) => {
      installed.setup(f);
      kept(f);
    },
    env: (f) => ({ ...installed.env(f), ...keptEnv(f) }),
  },
  {
    name: "an .nvmrc naming a Node not installed",
    args: ["inbox"],
    setup: (f) => {
      nvmrc("19")(f);
      kept(f);
    },
    env: keptEnv,
  },
];

describe("the record of plan and inbox", () => {
  it("each starts and prints as the record says, through both doors", async () => {
    /** @type {[string, Case][]} */
    const cases = [
      ...PLAN.map((c) => /** @type {[string, Case]} */ (["plan", stubbed(c)])),
      ...INBOX.map((c) => /** @type {[string, Case]} */ (["inbox", stubbed(c)])),
    ];
    const { blocks, differ } = await record(cases);
    expect(differ).toEqual([]);
    await expect(blocks.join("\n")).toMatchFileSnapshot(GOLDEN);
  }, 150_000);
});
