// routes.ts: the route table (RISA-1902), one entry per `risa` command: its name and
// other spellings, the context that owns it (a name docs/context-map.json defines), its
// kind and the file that runs it, and the three facts prd.sh's hand-kept lists held.
// Kinds:
//   front  bin/risa starts the file directly, before prd.sh and its setup
//   pass   prd.sh starts the file after its setup: runner, variable defaults (a folder
//          under the project's .loops, set only when unset), words put first, --main
//   ts     the front door (./cli.ts) calls its function, in its own process: the file is the
//          TypeScript module that holds it, and loops/commands/commands.ts maps the name to it
// Written from bin/risa's chain and prd.sh's case as they stand; route.ts reads it, and
// loops/commands/routes.test.mjs holds it to both files. Not here: bin/risa's exceptions
// (`install`, `--root`, and the lines that depend on more than the command word).

import { SKEPTIC_DIR_VAR, SKEPTIC_FOLDER } from "../review/skeptic-dir.ts";

/** How a command is started (see the header). */
export type Kind = "front" | "pass" | "ts";

/** What starts a pass or front file: Node, or the script itself; none for ts. */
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
  /** The file that runs it, repo-relative (the module for a ts one). */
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
  /** front: the backlog's config is chosen first (backlog-config.ts). */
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

/** A ts entry: the front door calls its function (loops/commands/commands.ts); FILE is its module. */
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
/** skepticDir's folder, from its one source (skeptic-dir.ts, RISA-3128). */
const skepticDir = def(SKEPTIC_DIR_VAR, SKEPTIC_FOLDER);

/** Every command, bin/risa's chain first, then prd.sh's case in its order. */
export const routes: Route[] = [
  // bin/risa's chain
  front("backlog", "commands", "loops/commands/backlog-front.ts", { config: true }),
  front("init", "config", "loops/config/setup.ts", { passWord: true, help: "lines" }),
  front("config", "config", "loops/config/setup.ts", { passWord: true, help: "lines" }),
  front("research", "sessions", "loops/sessions/research.ts", { help: "lines" }),
  front("types", "config", "loops/config/types-link.ts", { help: "lines" }),
  front("landings", "landing", "loops/landing/landings.ts", { help: "lines" }),
  front("coderabbit", "landing", "loops/landing/coderabbit-timing.ts", { help: "lines" }),
  front("job", "commands", "loops/commands/job-front.ts", { help: "lines" }),
  front("service", "jobs", "loops/jobs/service-cli.ts"),
  front("machine", "commands", "loops/commands/machine-front.ts", { gone: true }),
  front("courier", "commands", "loops/commands/courier.ts", { help: "lines", gone: true }),
  front("preview", "commands", "loops/commands/preview.ts", { help: "lines", gone: true }),
  front("report", "commands", "loops/commands/report.ts", { help: "lines" }),
  front("workspace", "landing", "loops/landing/workspace.ts", { help: "lines" }),
  front("rules", "checks", "loops/checks/rule-checks.ts", { words: ["--project"], help: "lines" }),
  // prd.sh's case
  script("status", "commands", "loops/commands/ls.sh", { spellings: ["ls"], gone: true }),
  ts("status-watch", "commands", "loops/commands/arms.ts"),
  script("ready", "landing", "loops/landing/ready.sh", { notices: true }),
  ts("watch", "sessions", "loops/commands/arms.ts"),
  ts("metrics", "cost", "loops/commands/arms.ts"),
  script("land", "landing", "loops/landing/land.sh", { gone: true, notices: true }),
  ts("serve", "commands", "loops/commands/arms-checkout.ts"),
  script("browser", "commands", "loops/commands/browser.sh", { help: "self", notices: true }),
  script("rm", "commands", "loops/commands/rm.sh", { gone: true }),
  script("stack", "commands", "loops/commands/stack.sh"),
  script("gc", "commands", "loops/commands/gc.sh"),
  script("reclaim", "commands", "loops/commands/reclaim.sh", { help: "self" }),
  node("tidy", "commands", "loops/commands/tidy-cli.ts", { help: "self" }),
  node("finish", "landing", "loops/landing/finish.ts", { help: "self" }),
  node("ship", "commands", "loops/commands/ship-front.ts", {
    defaults: [asksDir, def("RISA_SHIPS_DIR", ".ships")],
  }),
  node("cost", "commands", "loops/commands/cost-front.ts", { words: ["report"] }),
  node("ci", "checks", "ci/ci.mjs"),
  script("lease", "checks", "loops/lease-run.sh"),
  ts("wait", "checks", "loops/commands/arms.ts"),
  ts("test-db", "commands", "loops/commands/arms.ts", { spellings: ["testdb"] }),
  script("prompt", "commands", "loops/prompt.sh", { defaults: [skepticDir, asksDir] }),
  node("doc", "roles", "loops/roles/doc.ts", { help: "self", gone: true }),
  node("project-check", "checks", "loops/project-check.mjs"),
  ts("queue", "dispatch", "loops/commands/arms.ts"),
  ts("status-trim", "planning", "loops/commands/arms.ts"),
  ts("anchors", "planning", "loops/commands/arms.ts"),
  ts("orchestrator", "dispatch", "loops/commands/arms.ts"),
  node("dispatch", "dispatch", "loops/dispatch.mjs", { help: "self" }),
  node("lander", "dispatch", "loops/commands/lander-front.ts"),
  script("recover", "commands", "loops/commands/recover.sh", { help: "self" }),
  script("down", "commands", "loops/commands/down.sh", { help: "self" }),
  node("autostart", "dispatch", "loops/dispatch/autostart.ts", { main: "after" }),
  node("watchdog", "dispatch", "loops/dispatch/watchdog.ts", {
    help: "self",
    defaults: [usageDir],
    main: "before",
  }),
  script("open", "sessions", "loops/sessions/open-session.sh", { help: "self", gone: true }),
  script("end", "sessions", "loops/sessions/end-session.sh", { gone: true }),
  node("bye", "commands", "loops/commands/bye-front.ts", { help: "self", gone: true }),
  script("rotate", "sessions", "loops/sessions/rotate.sh", { help: "self" }),
  node("context", "sessions", "loops/sessions/context.ts"),
  node("session", "commands", "loops/commands/session-front.ts", {
    defaults: [def("RISA_REQUESTS_DIR", ".requests"), sessionsDir],
  }),
  script("review", "landing", "loops/landing/review.sh"),
  node("check-and-land", "landing", "loops/landing/check-and-land.ts", {
    defaults: [skepticDir],
    notices: true,
  }),
  script("pr", "landing", "loops/landing/pr.sh", { notices: true }),
  ts("tier", "checks", "loops/commands/arms.ts"),
  ts("dev-sync", "commands", "loops/commands/arms-checkout.ts"),
  ts("plan", "commands", "loops/commands/start-arms.ts", { gone: true }),
  ts("inbox", "commands", "loops/commands/start-arms.ts"),
  ts("slice", "commands", "loops/commands/arms.ts", { notices: true }),
  node("step-up", "build", "loops/build/step-up.ts"),
  node("lead", "fleet", "loops/fleet/lead.ts"),
  node("seats", "commands", "loops/commands/seats-front.ts"),
  ts("hotfix", "commands", "loops/commands/hotfix-arm.ts", { gone: true }),
  ts("prototype", "commands", "loops/commands/prototype.ts", { help: "lines" }),
  ts("start", "commands", "loops/commands/arms.ts", { gone: true }),
  ts("check", "checks", "loops/commands/arms-checkout.ts", { notices: true }),
  ts("sync", "commands", "loops/commands/arms-checkout.ts", { notices: true }),
  node("tend", "sessions", "loops/sessions/tend.ts", { defaults: [asksDir], gone: true }),
  node("coordinator", "sessions", "loops/sessions/coordinator.ts", { main: "after" }),
  ts("ask", "attention", "loops/commands/arms.ts", { gone: true }),
  ts("asks", "attention", "loops/commands/arms.ts", { gone: true }),
  ts("answer", "attention", "loops/commands/arms.ts", { gone: true }),
  ts("skeptic", "review", "loops/commands/arms.ts"),
  ts("notice", "attention", "loops/commands/arms.ts", { spellings: ["notices"], gone: true }),
  node("card", "planning", "loops/commands/card.ts"),
  node("activity", "sessions", "loops/sessions/activity.ts", { defaults: [sessionsDir] }),
  node("usage", "commands", "loops/cost/usage.mjs", { defaults: [usageDir], gone: true }),
  node("account", "commands", "loops/commands/account-front.ts", { defaults: [usageDir] }),
  node("away", "commands", "loops/commands/away.ts", { main: "after", gone: true }),
  node("ping", "commands", "loops/commands/phone.ts", { passWord: true, main: "before", gone: true }),
  node("alarm", "commands", "loops/commands/phone.ts", { passWord: true, main: "before", gone: true }),
  node("message", "commands", "loops/commands/message-front.ts", {
    spellings: ["messages"],
    passWord: true,
    main: "after",
    gone: true,
  }),
  node("fleet", "commands", "loops/commands/fleet-front.ts", {
    defaults: [skepticDir],
    main: "after",
    gone: true,
  }),
  node("db", "store", "loops/store/db-cli.ts", { main: "after" }),
  node("release", "landing", "loops/landing/release-cmd.ts"),
  node("pin", "fleet", "loops/fleet/pin-write.ts"),
  node("upgrade", "landing", "loops/landing/upgrade.ts"),
  ts("help", "commands", "loops/commands/usage.ts", {
    spellings: ["-h", "--help"],
    help: "self",
    gone: true,
  }),
];
