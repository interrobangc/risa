// A session's launch, gathered: what its role gets (agent roles' describe), what the machine and the project
// say, and what Risa's own hooks need, as the one shape a program's adapter takes (providers' Launch). Both
// ways a session opens ask here: session.sh's terminal (session-start.ts) and the background (headless.ts).
// The adapter makes the arguments and settings; nothing here knows a program's.
import { existsSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../config/config.ts";
import { accountsOf, loadMachineConfig } from "../config/machine.ts";
import {
  CONFIG_DIR_VAR,
  adapterFor,
  fleetLock,
  launchChoice,
  startEnv,
  withoutSession,
} from "../providers/door.ts";
import type { Launch, LaunchWords } from "../providers/door.ts";
import { countsAs, describe, roleOfSession } from "../roles/door.ts";
import type { RoleFacts } from "../roles/door.ts";
import { userFacing } from "./captain.ts";
import { CONTEXT_LINK, LONG_RUN_TURN_LINE, homeFolders } from "./agent-cli.ts";
import { LEAD_ROLE, isLead } from "./lead-name.ts";
import { programFor, startRefusal } from "./program-choice.ts";
import { CONTEXT_SETTINGS, INBOX_MARK, RECORDER, takesPosts } from "./posts.ts";
import { isSessionSeat } from "../fleet/door.ts";
import { OPEN_LAUNCH_VAR, SEAT_LAUNCH_VAR } from "../store/seat-launch.ts";
import { isSessionName } from "../shared/session-name.ts";
import {
  launchFolder,
  readRecord,
  recordedAccount,
  sessionsDirOf,
  standInRefusal,
  writeRecord,
} from "./record.ts";
import { SWAP_SEEN, swapsSeen } from "./swap-seen.ts";

type Env = Record<string, string | undefined>;

const HERE = dirname(fileURLToPath(import.meta.url));
const LOOPS = dirname(HERE);

/** The project's `roles` for a start with ENV, or null: no config here, or one that doesn't load, said aloud. */
export function projectRoles(env: Env = process.env): RoleFacts["roles"] {
  try {
    return loadConfig({ env }).config.roles ?? null;
  } catch (e) {
    // fallback: with no config to read, a role keeps nothing of what it drops
    if ((e as { code?: string }).code !== "ENOENT")
      console.error(
        `launch: the project's config didn't load, so its roles' session.keep doesn't count: ${e instanceof Error ? e.message : String(e)}`,
      );
    return null;
  }
}

/** A Stop hook's command running `node <this folder>/<script> <args…>`, which never fails the hook. */
const stopCommand = (script: string, ...args: string[]) =>
  `node ${[JSON.stringify(join(HERE, script)), ...args].join(" ")} 2>/dev/null || true`;

/** A kind's own work as it stops: a slice's hand-off writer (RISA-912), a side's job result writer (RISA-1202). */
export const ownStop = (kind: string): string[] =>
  kind === "slice"
    ? [stopCommand("../build/handoff-hook.ts")]
    : kind === "side"
      ? [stopCommand("agent-job-result.ts", "stop-hook")]
      : [];

/** A path with its symlinks resolved, or null when it doesn't resolve. */
const realOrNull = (p: string): string | null => {
  try {
    return realpathSync(p);
  } catch {
    // fallback: a path that doesn't resolve has no real path
    return null;
  }
};

/**
 * The session's RISA_CONTEXT_LINK (RISA-1315): the first `risa` on PATH when it resolves to the release of
 * the loops folder HERE (HERE/../bin/risa), else "" (a pin, a dev checkout, no `risa`). The hooks run the
 * release that link resolves to when they run (context-link.sh), so a relink moves a running session's hook.
 */
export function contextLink(here: string, path: string | undefined): string {
  const own = realOrNull(join(here, "..", "bin", "risa"));
  if (!own) return "";
  for (const dir of (path ?? "").split(":")) {
    if (!dir) continue;
    const risa = join(dir, "risa");
    if (existsSync(risa)) return realOrNull(risa) === own ? risa : "";
  }
  return "";
}

/**
 * The account's folder a session of KIND in MAIN's repo runs on, NAME's record's own account first; null: nothing
 * names one. Throws under a fleet lock on an account this machine doesn't list (providers' launchChoice).
 */
export const accountOf = (kind: string, main: string | null, name: string | null, env: Env) =>
  launchChoice({
    main: main || env.RISA_MAIN || null,
    pin: countsAs(kind).login,
    account: recordedAccount(main || env.RISA_MAIN, name, env),
    env,
  });

/** ENV on that account: for what a start does itself before its program has the session (its memory's copy). */
export const onAccount = (env: NodeJS.ProcessEnv, kind: string, main: string, name: string) =>
  startEnv(env, { main, pin: countsAs(kind).login, account: recordedAccount(main, name, env) });

/**
 * The account a fresh session under NAME opens on, as its record would name it: the one the fleet is locked to
 * where the record names another, which was its former session's (RISA-6345); else the record's own.
 */
function freshAccount(main: string, name: string, env: Env): string | null {
  const recorded = recordedAccount(main, name, env);
  if (!recorded || env[CONFIG_DIR_VAR]) return recorded;
  let lock: ReturnType<typeof fleetLock>;
  try {
    lock = fleetLock(env as NodeJS.ProcessEnv);
  } catch {
    // fallback: a lock that can't be read counts as none, as in the launch's own choice, which says so
    return recorded;
  }
  return lock && lock !== "unread" ? lock : recorded;
}

/**
 * NAME's record moved to the account the fleet is locked to, before a fresh session of KIND opens under it: the
 * launch, and all that later asks where the session runs, read it there. Never for a conversation that goes on: it
 * stays where it is kept. Throws, the record as it was, where this machine doesn't list the locked account.
 */
export function followLock(kind: string, main: string, name: string, sessions: string, env: Env): void {
  const account = freshAccount(main, name, env);
  if (account === recordedAccount(main, name, env)) return;
  launchChoice({ main, pin: countsAs(kind).login, account, env });
  writeRecord(sessions, name, { account, accountAt: new Date().toISOString(), accountLock: true });
}

/**
 * Why a fresh background start of NAME, a session of KIND in MAIN, on the program CLI would be refused, or null; nothing
 * is launched. It asks what the launch itself does, in the environment the launch gets: the account's folder and
 * the fleet's lock (freshAccount), whatever the program, then the program's version, the shape and the login.
 */
export function launchRefusal({
  cli,
  kind,
  name,
  main,
  env = process.env,
}: {
  cli: string;
  kind: string;
  name: string;
  main: string;
  env?: NodeJS.ProcessEnv;
}): string | null {
  const { account, version } = adapterFor(cli);
  const standIn = standInRefusal(env.RISA_SESSIONS_DIR || sessionsDirOf(main), env);
  if (standIn) return standIn;
  try {
    const own = withoutSession(env);
    const on = startEnv(own, { main, pin: countsAs(kind).login, account: freshAccount(main, name, own) });
    return (
      version(on).problem ?? startRefusal({ cli, kind }) ?? account.refusal(account.home(on), { env: on })
    );
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

/** What another session's hooks and commands go by: a launch sets its own or has none (offload-last-hop-4). */
export const SESSION_ENV = [
  "RISA_SESSION_NAME",
  "RISA_SESSION_PID",
  "RISA_SESSION_ID",
  SEAT_LAUNCH_VAR,
  OPEN_LAUNCH_VAR,
  "RISA_CONTEXT_HOOK",
  "RISA_CONTEXT_LINK",
  INBOX_MARK,
  "RISA_NO_HAND_OVER",
  "RISA_ROTATES",
  SWAP_SEEN,
] as const;

export type LaunchAsk = {
  name: string;
  kind: string;
  /** The role a session of KIND goes by (session.sh --role), if any. */
  role?: string | null;
  /** The mark this start gives it (session.sh --interactive). */
  interactive?: boolean;
  /** A topic's session that builds it (session.sh's builder-topic.ts). */
  builder?: boolean;
  /** The program; none: the default one. */
  cli?: string | null;
  background: boolean;
  /** The words it is opened with. */
  words: LaunchWords;
  /** The name the outside sees. */
  display: string;
  /** In a terminal: only a session that sits in a seat has one, else "". */
  launchId: string;
  /** The records' folder. */
  sessions: string;
  main: string | null;
  cwd: string;
  env: NodeJS.ProcessEnv;
  /** A conversation goes on in it (a resume): it stays on its account, and keeps what it knows by (`GOES_ON`). */
  goesOn?: boolean;
};

/** What a conversation that goes on has from its own launch: the launch's id, and the account swap it had seen. */
const GOES_ON = ["RISA_SESSION_ID", SEAT_LAUNCH_VAR, SWAP_SEEN] as const;

/** What the background's own service must start the session with, from ENV: Risa's variables, and where commands are. */
function keptOf(env: NodeJS.ProcessEnv): Record<string, string> {
  const kept: Record<string, string> = {};
  for (const [k, v] of Object.entries(env))
    if ((k.startsWith("RISA_") || k === "PATH") && typeof v === "string") kept[k] = v;
  // The compile cache session.sh settled on, over the one the service was started with (RISA-3915).
  if (env.NODE_COMPILE_CACHE) kept.NODE_COMPILE_CACHE = env.NODE_COMPILE_CACHE;
  return { ...kept, RISA_SESSION_PID: "" };
}

/** ASK's launch. Throws on a machine config that doesn't load, or a role agent roles don't know. */
export function launchOf(ask: LaunchAsk): Launch {
  const { name, kind, background, words, display, launchId, sessions, main, cwd } = ask;
  const program = adapterFor(ask.cli);
  const gets = describe(kind, { when: "open", roles: projectRoles(ask.env) });
  const tools = describe(roleOfSession(kind, ask.role), { when: "open" }).tools[program.id];
  // `watch` (a side agent's in a terminal, RISA-1926; a hotfix's in the background, RISA-6061) is the context
  // settings' hooks and status line, so the context watch and the usage readers see it, and in a terminal its
  // job's result writer; not their permissions.
  const named = background ? gets.settings.background : gets.settings.tab;
  const watch = named === "watch";
  const settings = watch ? "context" : named;
  const script =
    kind === "slice" && background
      ? join(HERE, "slice-context.ts")
      : background || settings
        ? join(HERE, "context.ts")
        : RECORDER;
  const link = contextLink(LOOPS, ask.env.PATH);
  const machine = loadMachineConfig({ env: ask.env });
  // Read before the account is chosen: a swap in between is a later one, so the session hears of it.
  const record = isSessionName(name) ? readRecord(sessions, name) : null;
  const seen = swapsSeen(record, accountsOf(machine), ask.env);
  const env: NodeJS.ProcessEnv = { ...ask.env };
  for (const k of SESSION_ENV) delete env[k];
  Object.assign(env, { RISA_SESSION_NAME: name, RISA_CONTEXT_HOOK: script, [SWAP_SEEN]: seen });
  if (background)
    Object.assign(env, { RISA_SESSIONS_DIR: sessions, RISA_SESSION_ID: launchId, RISA_CONTEXT_LINK: link });
  else if (link) env.RISA_CONTEXT_LINK = link;
  // What it does on the hub is this launch's, refused once another machine has its seat.
  if (isSessionSeat(name) && launchId) env[SEAT_LAUNCH_VAR] = launchId;
  return {
    name,
    // In a terminal a session with no remote-control name keeps the program's own.
    display: words.name ?? (background || words.remote ? display : ""),
    launchId,
    cwd,
    env,
    kept: keptOf(env),
    keeps: ask.goesOn ? GOES_ON : undefined,
    tmp: env.RISA_SESSION_TMP,
    account: ask.goesOn ? null : accountOf(kind, main, name, ask.env),
    files: launchFolder(sessions),
    prompt: words.prompt,
    model: words.model,
    // The choice's, for the program the caller chose: the role's entry counts only where it is that program's.
    // A lead's own is in its record, from its request (step-requests.ts).
    effort:
      (isLead(record) && record?.effort) ||
      programFor({
        role: countsAs(kind).machine,
        recorded: { cli: program.id },
        machine,
      }).effort,
    permissionMode: words.permissionMode,
    tools: { allowed: tools?.allowed ?? [], only: words.only },
    agents: words.agents,
    // Risa's own skills (RISA-4683), so a session lists and opens them with no file in the project's repo.
    plugin: join(LOOPS, "plugin"),
    drops: gets.drops,
    hooks: {
      file: settings
        ? settings === "context"
          ? CONTEXT_SETTINGS
          : join(LOOPS, `${settings}-settings.json`)
        : null,
      hooksOnly: watch,
      script,
      link: CONTEXT_LINK,
      stop: background || watch ? ownStop(kind) : [],
    },
    posts: takesPosts(),
    remote: words.remote && display,
    conversation: words.conversation,
    words: words.others,
    project: main,
    trusted: true,
    turnLine: LONG_RUN_TURN_LINE,
    interactive: userFacing({
      ...{ name, kind, role: ask.role, interactive: ask.interactive === true },
      by: record?.by as string | undefined,
    }),
    writable: [...homeFolders(env), ...(main ? [join(main, ".loops"), join(main, ".git")] : [])],
    // Who builds and lands, a planner and an area's lead work as on a program with no sandbox (RISA-6046, RISA-6379, RISA-6374);
    // every other session keeps it.
    fullAccess:
      (kind === "hotfix" ||
        kind === "plan" ||
        (kind === "prd" && ask.builder === true) ||
        roleOfSession(kind, ask.role) === LEAD_ROLE) &&
      machine?.builder?.sandbox !== true,
    companion: program.can.companion ? companionOf(program.id) : undefined,
  };
}

/**
 * The command of a session's companion, for PROGRAM, one that takes one (codex-companion.ts). Its path is
 * a literal URL: the fixtures that copy loops/ find a spawned module by one (test-loops-files.mjs).
 */
export const companionOf = (program: string) => [
  process.execPath,
  fileURLToPath(new URL("./codex-companion.ts", import.meta.url)),
  "--cli",
  program,
];
