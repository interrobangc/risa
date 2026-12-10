// routes.ts: the route table (RISA-1902), one entry per `risa` command: its name and
// other spellings, the context that owns it (a name docs/context-map.json defines), its
// kind and the file that runs it, and the three facts prd.sh's hand-kept lists held.
// Kinds:
//   front  bin/risa starts the file directly, before prd.sh and its setup
//   pass   prd.sh starts the file after its setup: runner, variable defaults (a folder
//          under the project's .loops, set only when unset), words put first, --main
//   bash   prd.sh keeps an arm for it; the file is loops/prd.sh
//   ts     the front door (cli.ts) calls its function, in its own process: the file is the
//          TypeScript module that holds it, and loops/commands.ts maps the name to it
// Written from bin/risa's chain and prd.sh's case as they stand; route.ts reads it, and
// loops/routes.test.mjs holds it to both files. Not here: bin/risa's exceptions
// (`install`, `--root`, and the lines that depend on more than the command word).

import { SKEPTIC_DIR_VAR, SKEPTIC_FOLDER } from "./card-section.mjs";

/** How a command is started (see the header). */
export type Kind = "front" | "pass" | "bash" | "ts";

/** What starts a pass or front file: Node, or the script itself; none for bash or ts. */
export type Runner = "node" | "script" | "";

/** A variable set to `$loops/<dir>` when it is unset. */
export interface Default {
  name: string;
  dir: string;
}

/** One command's route. */
export interface Route {
  /** The command's name, as the usage text gives it. */
  name: string;
  /** Its other spellings (`ls` for `status`). */
  spellings: string[];
  /** The context that owns it: a name docs/context-map.json defines. */
  context: string;
  kind: Kind;
  /** The file that runs it, repo-relative (loops/prd.sh for a bash entry, the module for a ts one). */
  file: string;
  runner: Runner;
  /** pass: variable defaults, in the order they are set. */
  defaults: Default[];
  /** The command word itself is put first (before `words`). */
  passWord: boolean;
  /** pass and front: fixed words put before the user's arguments, after the command word. */
  words: string[];
  /** pass: where `--main <main checkout>` goes, around the user's arguments; "" for none. */
  main: "before" | "after" | "";
  /** `<command> --help`: prd.sh prints its usage lines, or the command answers itself. */
  help: "lines" | "self";
  /** It may run from a shell whose folder is gone (RISA_GONE_CWD). */
  gone: boolean;
  /** The notice board is shown before it. */
  notices: boolean;
  /** front: the backlog's config is loaded first (backlog-config.sh). */
  config: boolean;
}

/** The facts an entry may set; the rest take their defaults. */
type Facts = Partial<Omit<Route, "name" | "kind" | "context" | "file">>;

const base = {
  spellings: [],
  runner: "",
  defaults: [],
  passWord: false,
  words: [],
  main: "",
  help: "lines",
  gone: false,
  notices: false,
  config: false,
} satisfies Omit<Route, "name" | "kind" | "context" | "file">;

/** A front entry: bin/risa runs `node <file>`. */
const front = (name: string, context: string, file: string, facts: Facts = {}): Route => ({
  ...base,
  help: "self",
  runner: "node",
  ...facts,
  name,
  kind: "front",
  context,
  file,
});

/** A pass entry run by Node. */
const node = (name: string, context: string, file: string, facts: Facts = {}): Route => ({
  ...base,
  runner: "node",
  ...facts,
  name,
  kind: "pass",
  context,
  file,
});

/** A pass entry whose script runs itself. */
const script = (name: string, context: string, file: string, facts: Facts = {}): Route => ({
  ...base,
  runner: "script",
  ...facts,
  name,
  kind: "pass",
  context,
  file,
});

/**
 * A bash entry: prd.sh keeps its arm. The table holds none since hotfix moved; the front door's
 * tests splice one into their copy (cli.test.mjs, prd-front.test.mjs), so its bash start stays tested.
 */
export const bash = (name: string, context: string, facts: Facts = {}): Route => ({
  ...base,
  ...facts,
  name,
  kind: "bash",
  context,
  file: "loops/prd.sh",
});

/** A ts entry: the front door calls its function (loops/commands.ts); FILE is its module. */
const ts = (name: string, context: string, file: string, facts: Facts = {}): Route => ({
  ...base,
  ...facts,
  name,
  kind: "ts",
  context,
  file,
});

/** `VAR=${VAR:-$loops/<dir>}`. */
const def = (name: string, dir: string): Default => ({ name, dir });

const asksDir = def("RISA_ASKS_DIR", ".asks");
const usageDir = def("RISA_USAGE_DIR", ".usage");
const sessionsDir = def("RISA_SESSIONS_DIR", ".sessions");
/** skepticDir's folder, from its one source (card-section.mjs, RISA-3128). */
const skepticDir = def(SKEPTIC_DIR_VAR, SKEPTIC_FOLDER);

/** Every command, bin/risa's chain first, then prd.sh's case in its order. */
export const routes: Route[] = [
  // bin/risa's chain
  front("backlog", "store", "backlog/backlog.mjs", { config: true }),
  front("init", "config", "loops/setup.mjs", { passWord: true, help: "lines" }),
  front("config", "config", "loops/setup.mjs", { passWord: true, help: "lines" }),
  front("research", "sessions", "loops/sessions/research.ts", { help: "lines" }),
  front("types", "config", "loops/types-link.mjs", { help: "lines" }),
  front("landings", "landing", "loops/landing/landings.ts", { help: "lines" }),
  front("job", "dispatch", "loops/dispatch/job.mjs", { help: "lines" }),
  front("service", "config", "loops/service-cli.mjs"),
  front("report", "asks", "loops/report.mjs", { help: "lines" }),
  front("workspace", "landing", "loops/landing/workspace.ts", { help: "lines" }),
  front("rules", "checks", "loops/rule-checks.ts", { words: ["--project"], help: "lines" }),
  // prd.sh's case
  script("status", "commands", "loops/ls.sh", { spellings: ["ls"], gone: true }),
  ts("status-watch", "commands", "loops/arms.ts"),
  script("ready", "landing", "loops/landing/ready.sh", { notices: true }),
  ts("watch", "sessions", "loops/arms.ts"),
  ts("metrics", "cost", "loops/arms.ts"),
  script("land", "landing", "loops/landing/land.sh", { gone: true, notices: true }),
  ts("serve", "commands", "loops/arms-checkout.ts"),
  script("browser", "commands", "loops/browser.sh", { help: "self", notices: true }),
  script("rm", "commands", "loops/rm.sh", { gone: true }),
  script("stack", "commands", "loops/stack.sh"),
  script("gc", "commands", "loops/gc.sh"),
  script("reclaim", "commands", "loops/reclaim.sh", { help: "self" }),
  node("tidy", "commands", "loops/tidy-cli.mjs", { help: "self" }),
  node("finish", "landing", "loops/landing/finish.ts", { help: "self" }),
  node("ship", "landing", "loops/landing/ship.ts", { defaults: [asksDir, def("RISA_SHIPS_DIR", ".ships")] }),
  node("cost", "cost", "loops/cost.mjs", { words: ["report"] }),
  node("ci", "checks", "ci/ci.mjs"),
  script("lease", "checks", "loops/lease-run.sh"),
  ts("wait", "checks", "loops/arms.ts"),
  ts("test-db", "commands", "loops/arms.ts", { spellings: ["testdb"] }),
  script("prompt", "prompts", "loops/prompt.sh", { defaults: [skepticDir, asksDir] }),
  node("doc", "prompts", "loops/doc.mjs", { help: "self", gone: true }),
  node("project-check", "checks", "loops/project-check.mjs"),
  ts("queue", "dispatch", "loops/arms.ts"),
  ts("status-trim", "store", "loops/arms.ts"),
  ts("anchors", "checks", "loops/arms.ts"),
  node("dispatch", "dispatch", "loops/dispatch.mjs", { help: "self" }),
  node("lander", "dispatch", "loops/dispatch/lander.ts"),
  script("recover", "commands", "loops/recover.sh", { help: "self" }),
  script("down", "commands", "loops/down.sh", { help: "self" }),
  node("autostart", "dispatch", "loops/dispatch/autostart.ts", { main: "after" }),
  node("watchdog", "dispatch", "loops/dispatch/watchdog.ts", {
    help: "self",
    defaults: [usageDir],
    main: "before",
  }),
  script("open", "sessions", "loops/sessions/open-session.sh", { help: "self", gone: true }),
  script("end", "sessions", "loops/sessions/end-session.sh", { gone: true }),
  node("bye", "sessions", "loops/sessions/bye.ts", { help: "self", gone: true }),
  script("rotate", "sessions", "loops/sessions/rotate.sh", { help: "self" }),
  node("context", "sessions", "loops/sessions/context.mjs"),
  node("session", "sessions", "loops/sessions/session-requests.ts", {
    defaults: [def("RISA_REQUESTS_DIR", ".requests"), sessionsDir],
  }),
  script("review", "landing", "loops/landing/review.sh"),
  script("pr", "landing", "loops/landing/pr.sh", { notices: true }),
  ts("tier", "checks", "loops/arms.ts"),
  ts("dev-sync", "commands", "loops/arms-checkout.ts"),
  ts("plan", "sessions", "loops/sessions/start-arms.ts", { gone: true }),
  ts("inbox", "sessions", "loops/sessions/start-arms.ts"),
  ts("slice", "commands", "loops/arms.ts", { notices: true }),
  node("home", "fleet", "loops/home.mjs"),
  ts("hotfix", "sessions", "loops/sessions/hotfix-arm.ts", { gone: true }),
  ts("start", "commands", "loops/arms.ts", { gone: true }),
  ts("check", "checks", "loops/arms-checkout.ts", { notices: true }),
  ts("sync", "commands", "loops/arms-checkout.ts", { notices: true }),
  node("tend", "sessions", "loops/sessions/tend.ts", { defaults: [asksDir], gone: true }),
  node("coordinator", "sessions", "loops/sessions/coordinator.mjs", { main: "after" }),
  ts("ask", "asks", "loops/arms.ts", { gone: true }),
  ts("asks", "asks", "loops/arms.ts", { gone: true }),
  ts("answer", "asks", "loops/arms.ts", { gone: true }),
  ts("skeptic", "asks", "loops/arms.ts"),
  ts("notice", "asks", "loops/arms.ts", { spellings: ["notices"], gone: true }),
  node("card", "asks", "loops/card.ts"),
  node("activity", "sessions", "loops/sessions/activity.ts", { defaults: [sessionsDir] }),
  node("usage", "cost", "loops/usage.mjs", { defaults: [usageDir], gone: true }),
  node("account", "config", "loops/account.mjs", { defaults: [usageDir] }),
  node("message", "asks", "loops/message.mjs", {
    spellings: ["messages"],
    passWord: true,
    main: "after",
    gone: true,
  }),
  node("fleet", "fleet", "loops/fleet.mjs", { defaults: [skepticDir], main: "after", gone: true }),
  node("db", "store", "loops/store/db-cli.ts", { main: "after" }),
  node("release", "landing", "loops/landing/release-cmd.ts"),
  ts("help", "commands", "loops/usage.ts", { spellings: ["-h", "--help"], help: "self", gone: true }),
];
