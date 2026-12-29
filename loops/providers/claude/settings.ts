// The settings a Claude Code session is launched with (`claude --settings`), made in one place for a session in
// a terminal and one in the background: what the caller's hooks file says, over it what the session drops
// of Claude Code's own load, auto memory off for a project that retired it, and what taking posts needs.
//
// What a session may drop, by name (about 39k tokens together, RISA-1323):
//   connectors  the claude.ai connectors (disableClaudeAiConnectors and ENABLE_CLAUDEAI_MCP_SERVERS=false)
//               and the Artifact tool that comes with them (enableArtifact false, CLAUDE_CODE_DISABLE_ARTIFACT)
//   plugins     the built-in plugins that add tools or skills (easel's chart tool, plugin-authoring,
//               mermaid) and every plugin the account's own settings.json turns on, each `false` in
//               enabledPlugins
//   skills      Claude Code's bundled skills (disableBundledSkills, CLAUDE_CODE_DISABLE_BUNDLED_SKILLS) and
//               the account's own and claude.ai-synced ones (<config folder>/skills), each "off" in
//               skillOverrides
// The project's own MCP servers (.mcp.json), plugins and skills (.claude/) and the built-in tools stay.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { TS_HOOK_ARGS } from "../../shared/ts-hook-args.ts";
import type { GuardWord, HandEvent, Launch, Posts } from "../adapter.ts";
import { claudeHome } from "./home.ts";

type Env = Record<string, string | undefined>;
export type Settings = Record<string, any>;

/** The built-in plugins with a tool or skill of their own (`<name>@builtin`). */
const LOADED_BUILTINS = ["cc-plugin-easel", "cc-plugin-plugin-authoring", "cc-plugin-mermaid"];

/** FILE's JSON, or null. */
const jsonOr = (file: string) => {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    // fallback: no such file, or not JSON: it brings nothing
    return null;
  }
};

/** An account's own plugins (their ids) and skills (their names). */
interface AccountLoad {
  plugins: string[];
  skills: string[];
}

/**
 * The plugins and skills a config folder HOME brings every session: the plugin ids its settings.json
 * turns on, and the names of its own skills (skills/<name>/SKILL.md) and its claude.ai-synced ones
 * (skills/synced/<bucket>/manifest.json). Only read.
 */
export function accountLoad(home: string): AccountLoad {
  const on = jsonOr(join(home, "settings.json"))?.enabledPlugins;
  const plugins =
    on && typeof on === "object" ? Object.keys(on).filter((id) => on[id] === true && id !== "__proto__") : [];
  const skills = new Set<string>();
  const dirs = (dir: string) => {
    try {
      return readdirSync(dir, { withFileTypes: true }).filter(
        (d: { name: string; isDirectory: () => boolean }) => d.isDirectory() && !d.name.startsWith("."),
      );
    } catch {
      // fallback: no skills folder: it brings none
      return [];
    }
  };
  const own = join(home, "skills");
  for (const d of dirs(own))
    if (d.name !== "synced" && existsSync(join(own, d.name, "SKILL.md"))) skills.add(d.name);
  for (const b of dirs(join(own, "synced"))) {
    const listed = jsonOr(join(own, "synced", b.name, "manifest.json"))?.skills;
    if (Array.isArray(listed))
      for (const s of listed) if (s && typeof s.name === "string" && s.name) skills.add(s.name);
  }
  return { plugins, skills: [...skills].sort() };
}

/** The settings a claude on the account's folder HOME leaves DROPS out with; null when there are none. */
export function dropSettings(drops: readonly string[], home: string): Settings | null {
  if (!drops.length) return null;
  const load = accountLoad(home);
  const out: Settings = {};
  const env: Record<string, string> = {};
  if (drops.includes("connectors")) {
    out.disableClaudeAiConnectors = true;
    out.enableArtifact = false;
    env.ENABLE_CLAUDEAI_MCP_SERVERS = "false";
    env.CLAUDE_CODE_DISABLE_ARTIFACT = "1";
  }
  if (drops.includes("plugins"))
    out.enabledPlugins = Object.fromEntries(
      [...LOADED_BUILTINS.map((p) => `${p}@builtin`), ...load.plugins].map((id) => [id, false]),
    );
  if (drops.includes("skills")) {
    out.disableBundledSkills = true;
    env.CLAUDE_CODE_DISABLE_BUNDLED_SKILLS = "1";
    if (load.skills.length) out.skillOverrides = Object.fromEntries(load.skills.map((s) => [s, "off"]));
  }
  out.env = env;
  return out;
}

/** The memory reader: run, never imported (its store module's top-level await keeps it from a require()). */
const RETIRED_SCRIPT = fileURLToPath(new URL("../memory-retired.ts", import.meta.url));
/** How long the reader may take before the launch counts memory as on. */
export const MEMORY_OFF_MS = 5_000;
/** The reader's wait: ENV's RISA_MEMORY_OFF_MS when a positive whole number, else MEMORY_OFF_MS. Pure. */
export function memoryOffMs(env: Env = process.env) {
  const asked = Number(env.RISA_MEMORY_OFF_MS);
  return Number.isSafeInteger(asked) && asked > 0 ? asked : MEMORY_OFF_MS;
}

/**
 * Whether MAIN's project retired its Claude auto memory (RISA-1957), by the reader's exit: true only on
 * its 0. No MAIN, a missing script, a timeout, a signal or any other exit: false, and the launch goes on.
 * SCRIPT and TIMEOUTMS: the reader and its wait (tests).
 */
export function memoryOff(
  main: string | null | undefined,
  env: Env = process.env,
  { script = RETIRED_SCRIPT, timeoutMs = memoryOffMs(env) }: { script?: string; timeoutMs?: number } = {},
): boolean {
  if (!main || !existsSync(script)) return false;
  const r = spawnSync(process.execPath, [...TS_HOOK_ARGS, script, main], {
    env,
    encoding: "utf8",
    stdio: ["ignore", "ignore", "pipe"],
    timeout: timeoutMs,
  });
  // The reader answers by exit code: 0 retired, 2 not retired whatever stderr holds (its config load may
  // warn). 3 is a failure it caught and 1 an uncaught one (Node's own exit): a broken reader (RISA-3626).
  if (!r.error && r.signal === null && (r.status === 0 || r.status === 2)) return r.status === 0;
  // It reads as "not retired", said in one line: never silently.
  const said = String(r.stderr ?? "")
    .split("\n")
    .map((l: string) => l.trim())
    .filter(Boolean)
    .at(-1);
  const err = r.error as NodeJS.ErrnoException | undefined;
  const cause =
    err?.code === "ETIMEDOUT"
      ? `no answer in ${timeoutMs} ms`
      : err
        ? err.message
        : r.signal
          ? `killed by ${r.signal}`
          : `exit ${r.status}${said ? `: ${said}` : ""}`;
  console.error(`providers: the memory reader ${script} failed (${cause}); auto memory stays on`);
  return false;
}

/** SETTINGS with VARS over its env block. */
const withEnv = (settings: Settings, vars: Record<string, string>): Settings => ({
  ...settings,
  env: { ...settings.env, ...vars },
});

/** When a session's own socket can be noted: a turn's start, each finished call, its end. */
export const POST_EVENTS: readonly string[] = ["UserPromptSubmit", "PostToolUse", "Stop"];

/** SETTINGS ready to take posts: accepted unattended, marked by POSTS' vars, and with its hook when it has none of its own. */
export function takingPosts(settings: Settings, { vars, hook }: Posts): Settings {
  const out = withEnv({ ...settings, crossSessionInbound: "accept" }, vars);
  if (Object.keys(settings.hooks ?? {}).length) return out;
  const { command } = JSON.parse(readFileSync(hook.file, "utf8")).hooks.UserPromptSubmit[0].hooks[0];
  const entry = { hooks: [{ type: "command", command, timeout: 10 }] };
  return withEnv({ ...out, hooks: Object.fromEntries(POST_EVENTS.map((e) => [e, [entry]])) }, hook.env);
}

/** The events the hand is told of, by its word for each; `ask`'s is the one tool that opens a question. */
const HAND_EVENTS: readonly { on: string; word: HandEvent; matcher?: string }[] = [
  { on: "UserPromptSubmit", word: "prompt" },
  { on: "PreToolUse", word: "ask", matcher: "AskUserQuestion" },
  { on: "PostToolUse", word: "tool" },
  { on: "PostToolUseFailure", word: "tool" },
  { on: "Stop", word: "stop" },
  { on: "StopFailure", word: "cut" },
  { on: "Interrupt", word: "cut" },
];
/** Any release's hand, by its command. */
const HAND_COMMAND = /\/chat-hand\.sh\b/;

/** The guards' events, each on its one matcher. */
const GUARD_EVENTS: readonly { on: string; word: GuardWord; matcher: string }[] = [
  { on: "SessionStart", word: "compacted", matcher: "compact" },
  { on: "PreToolUse", word: "worktree", matcher: "EnterWorktree" },
];
/** Any release's guard, by its folder, its script and its word: a project's own script of that name stays. */
const GUARD_COMMAND = /\/loops\/sessions\/launch-guard\.sh"? (?:compacted|worktree)\b/;

/** An event's ENTRIES without the hooks whose command is OURS: an entry may have others beside it, which stay. */
const without = (entries: Settings[] | undefined, ours: RegExp): Settings[] =>
  (entries ?? []).flatMap((e) => {
    const kept = e.hooks?.filter((h: Settings) => !ours.test(String(h.command)));
    return kept?.length === e.hooks?.length ? [e] : kept.length ? [{ ...e, hooks: kept }] : [];
  });

/** SETTINGS with POSTS' guards, once: an earlier release's in their place go. The other hooks stay. */
export function withGuards(settings: Settings, { guard }: Posts): Settings {
  const hooks = { ...settings.hooks };
  for (const { on, word, matcher } of GUARD_EVENTS)
    hooks[on] = [
      ...without(hooks[on], GUARD_COMMAND),
      { matcher, hooks: [{ type: "command", command: guard(word), timeout: 10 }] },
    ];
  return { ...settings, hooks };
}

/** SETTINGS with POSTS' hand at each of its events, once: an earlier release's in its place goes. The other hooks stay. */
export function withHand(settings: Settings, { hand }: Posts): Settings {
  const hooks = { ...settings.hooks };
  for (const { on, word, matcher } of HAND_EVENTS) {
    const entry = { hooks: [{ type: "command", command: hand(word), timeout: 10 }] };
    hooks[on] = [...without(hooks[on], HAND_COMMAND), matcher ? { matcher, ...entry } : entry];
  }
  return { ...settings, hooks };
}

/** What LAUNCH's hooks file says, or its hooks and status line alone. One that can't be read is a fault. */
function fileSettings({ hooks }: Launch): Settings {
  if (!hooks?.file) return {};
  const file: Settings = JSON.parse(readFileSync(hooks.file, "utf8"));
  if (!hooks.hooksOnly) return file;
  return { hooks: file.hooks ?? {}, ...(file.statusLine ? { statusLine: file.statusLine } : {}) };
}

/**
 * LAUNCH's settings, on its claude's ENV. BACKGROUND: the daemon that runs it has an environment of its
 * own, so the launch's `kept` and temp folder go in the env block; Claude's own worktree and draft pull
 * request are off; and a post is taken, never held for an approval no one sees.
 */
export function launchSettings(launch: Launch, env: Env, { background }: { background: boolean }): Settings {
  const { hooks, drops = [], posts, kept, tmp, project } = launch;
  let settings = fileSettings(launch);
  const dropped = dropSettings(drops, claudeHome(env as NodeJS.ProcessEnv));
  if (dropped) settings = withEnv({ ...settings, ...dropped, env: settings.env }, dropped.env);
  // The settings key, never the variable, which would also reach the shells it runs.
  if (memoryOff(project, launch.env)) settings = { ...settings, autoMemoryEnabled: false };
  if (hooks?.stop.length) {
    const own = hooks.stop.map((command) => ({ hooks: [{ type: "command", command, timeout: 10 }] }));
    settings = { ...settings, hooks: { ...settings.hooks, Stop: [...(settings.hooks?.Stop ?? []), ...own] } };
  }
  if (background)
    settings = {
      ...withEnv(settings, { ...kept, ...(tmp ? { TMPDIR: tmp, CLAUDE_CODE_TMPDIR: tmp } : {}) }),
      worktree: { ...settings.worktree, bgIsolation: "none" },
      crossSessionInbound: "accept",
    };
  return posts ? withGuards(withHand(takingPosts(settings, posts), posts), posts) : settings;
}

/**
 * The settings FILE of a session about to be resumed, rewritten to take posts (POSTS) where it was started
 * before they were taken, and to have this release's hand and guards; every other key as it was, and one that has both is left alone. One that can't be read or written is a line on
 * WARN, and its resume goes on.
 */
export function markForPosts(
  file: string,
  posts: Posts,
  warn: (line: string) => void = (l) => console.error(l),
) {
  try {
    const settings: Settings = JSON.parse(readFileSync(file, "utf8"));
    const marked = Object.entries(posts.vars).every(([k, v]) => settings?.env?.[k] === v);
    const next = withGuards(withHand(marked ? settings : takingPosts(settings, posts), posts), posts);
    if (JSON.stringify(next) !== JSON.stringify(settings))
      writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`);
  } catch (e) {
    warn(
      `providers: ${file} wasn't marked to take posted mail (${(e as Error)?.message ?? e}); the session takes none until it is rotated`,
    );
  }
}
