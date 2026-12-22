// The settings and the account a session starts with, for both ways one opens: session.sh's tab
// (sessionLines, sessions/session-start.ts) and a background launch (headless.ts). What its kind
// gets is agent roles' word (describe); the host layer writes it Claude Code's way (config/host.ts).
//
// CLI: node session-settings.ts <kind> <main> [<session> [<dir>]]
//     prints sessionLines' three lines. Exit 2 on bad usage, a machine config that doesn't load or a
//     bad RISA_CLAUDE_CONFIG_DIR.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "../shared/is-main.mjs";
import { loadConfig } from "../config/config.ts";
import {
  acceptingInbox,
  dropsFor,
  memoryOff,
  memoryOffSettings,
  settingsFile,
  withSettings,
} from "../config/host.ts";
import {
  CLAUDE_DIR,
  claudeChoiceFor,
  claudeEnv,
  claudeHome,
  claudeState,
  trustFolder,
} from "../providers/door.ts";
import { countsAs, describe } from "../roles/door.ts";
import type { RoleFacts } from "../roles/door.ts";
import { recordedAccount } from "./sessions.ts";

type Env = Record<string, string | undefined>;
type Settings = Record<string, any>;

const HERE = dirname(fileURLToPath(import.meta.url));

/** The project's `roles` for a start with ENV, or null: no config here, or one that doesn't load, said aloud. */
export function projectRoles(env: Env = process.env): RoleFacts["roles"] {
  try {
    return loadConfig({ env }).config.roles ?? null;
  } catch (e) {
    // fallback: with no config to read, a role keeps nothing of what it drops
    if ((e as { code?: string }).code !== "ENOENT")
      console.error(
        `session-settings: the project's config didn't load, so its roles' session.keep doesn't count: ${e instanceof Error ? e.message : String(e)}`,
      );
    return null;
  }
}

/** A Stop hook running `node <this folder>/<script> <args…>`, which never fails the hook. */
const stopHook = (script: string, ...args: string[]) => ({
  hooks: [
    {
      type: "command",
      command: `node ${[JSON.stringify(join(HERE, script)), ...args].join(" ")} 2>/dev/null || true`,
      timeout: 10,
    },
  ],
});

/** A kind's own work as it stops: a slice's hand-off writer (RISA-912), a side's job result writer (RISA-1202). */
export const ownStopHook = (kind: string) =>
  kind === "slice"
    ? stopHook("slice-handoff.ts")
    : kind === "side"
      ? stopHook("agent-job-result.ts", "stop-hook")
      : null;

/** The settings file NAME, parsed; null for no name. One that can't be read is a fault. */
const fileSettings = (name: string | null): Settings | null =>
  name ? JSON.parse(readFileSync(settingsFile(name), "utf8")) : null;

/**
 * What a session of KIND starts from in the background (headless.ts puts the launch's own keys over
 * it) on its claude's ENV: its settings file, with what its role drops.
 */
export function backgroundSettings(kind: string, env: Env = process.env): Settings | null {
  const { settings, drops } = describe(kind, { when: "open", roles: projectRoles(env) });
  return withSettings(
    fileSettings(settings.background),
    dropsFor(drops, claudeHome(env as NodeJS.ProcessEnv)),
  );
}

/**
 * The settings a session of KIND runs with in a tab, as one line of JSON (claude --settings takes it
 * as is), on its claude's ENV: its settings file with what its role drops, auto memory off when
 * MEMORYOFF, and ready to take posted mail (acceptingInbox).
 */
export function sessionSettings(
  kind: string,
  env: Env = process.env,
  { memoryOff: off = false }: { memoryOff?: boolean } = {},
): string {
  const gets = describe(kind, { when: "open", roles: projectRoles(env) });
  const watch = gets.settings.tab === "watch";
  let settings = withSettings(
    fileSettings(watch ? null : gets.settings.tab),
    dropsFor(gets.drops, claudeHome(env as NodeJS.ProcessEnv)),
  );
  // `watch` (a side agent's, RISA-1926): the context settings' hooks and status line, so the context
  // watch and the usage readers see it, and its job's result writer. Not their permissions: a side
  // agent lands, rotates and ends nothing.
  if (watch) {
    const { hooks: watched = {}, statusLine } = fileSettings("context") ?? {};
    const hooks: Record<string, unknown[]> = { ...settings?.hooks };
    for (const [event, list] of Object.entries(watched))
      if (Array.isArray(list)) hooks[event] = [...(hooks[event] ?? []), ...list];
    const own = ownStopHook(kind);
    if (own) hooks.Stop = [...(hooks.Stop ?? []), own];
    settings = { ...settings, ...(statusLine ? { statusLine } : {}), hooks };
  }
  settings = withSettings(settings, memoryOffSettings(off));
  return JSON.stringify(acceptingInbox(settings ?? {}));
}

/**
 * session.sh's three lines for a session of KIND in MAIN's repo, named SESSION (its session's own
 * account, when it names one, comes first):
 *   1. the variable that gives its claude a config folder: `NAME=<dir>` to export, a bare `NAME` to
 *      unset (Claude Code's default), empty to leave as it is (nothing names one);
 *   2. sessionSettings, auto memory off for a project that retired it (RISA-1957: the settings key,
 *      never the variable);
 *   3. `hooks` when its settings carry the context watch, else empty.
 * DIR, where it runs, is first recorded trusted in that account's .claude.json (trustFolder,
 * RISA-2675); a failure is one stderr line, and the lines still print.
 */
export function sessionLines(
  kind: string,
  main: string,
  env: Env = process.env,
  session: string | null = null,
  dir: string | null = null,
): string {
  const choice = claudeChoiceFor({
    main,
    role: countsAs(kind).login,
    account: recordedAccount(main, session, env),
    env,
  });
  const own = claudeEnv(env, choice);
  // Trusted under the account the session runs under (the choice), not the caller's.
  const failed = dir ? trustFolder(dir, { main, state: claudeState(own) }) : null;
  if (failed)
    console.error(`host: ${failed}; the session starts, and may stop on Claude Code's trust dialog`);
  const set = !choice ? "" : choice.dir ? `${CLAUDE_DIR}=${choice.dir}` : CLAUDE_DIR;
  const settings = sessionSettings(kind, own, { memoryOff: memoryOff(main, env) });
  const watched = describe(kind, { when: "open" }).settings.tab !== null;
  return `${set}\n${settings}\n${watched ? "hooks" : ""}\n`;
}

if (isMain(import.meta.url)) {
  const [kind, main, session, dir, ...rest] = process.argv.slice(2);
  if (!kind || !main || rest.length) {
    console.error("usage: session-settings.ts <kind> <main> [<session> [<dir>]]");
    process.exit(2);
  }
  try {
    // exitCode, not exit: the lines reach a pipe before the process ends.
    process.stdout.write(sessionLines(kind, main, process.env, session || null, dir || null));
  } catch (e) {
    console.error(`host: ${e instanceof Error ? e.message : String(e)}`);
    process.exitCode = 2;
  }
}
