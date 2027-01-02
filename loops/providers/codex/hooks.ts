// Risa's hooks on a Codex run (RISA-3750): the arguments that load them for one run, so a Codex run gets the kill guard, the heartbeat and the context watch a
// Claude session gets from its settings (context-settings.json).
//
// Codex's hooks, as read from Codex 0.177.4 (its embedded JSON schemas, `strings` on the
// binary, its source at tag rust-v0.177.4: codex-rs/hooks/src/engine/discovery.rs,
// utils/cli/src/legacy_fields.rs, features/src/lib.rs; and a run of it against a dead local
// URL with a dummy key, whose UserPromptSubmit hook fired through `-c hooks=`):
// - The file is a `hooks.json` of Claude's shape: `{ hooks: { <Event>: [{ matcher?, hooks:
//   [{ type: "command", command, timeout }] }] } }`, the events PreToolUse, PostToolUse,
//   Stop, SubagentStop, UserPromptSubmit and more. Codex reads one beside each config
//   layer's config.toml ($CODEX_HOME, a project's `.codex/`), and the same table as
//   `[hooks]` in any layer, the `-c` overrides' layer among them.
// - No flag names a hooks file elsewhere, so one run loads the table through `-c
//   hooks=<the table as TOML>`, and no file is written (one in a job's jobs folder would
//   read as a job record); never a per-run CODEX_HOME, which would lose the Codex login
//   and move the session logs the cost report and the context watch read.
// - Hooks from a source Codex hasn't recorded as trusted are skipped, unless a `codex exec` run passes
//   `--dangerously-bypass-hook-trust`. That flag doesn't reach `codex app-server`'s threads (RISA-6376): a thread runs
//   those of its `-c hooks=` table (source `sessionFlags`) whose hashes its own start names (trustedHooks).
// - Hooks are on by default (feature `hooks`, stable); a hook's timeout is in seconds.
// - A hook's command runs through the shell with the run's env (less Codex's auth vars), its input on stdin as
//   Claude's (session_id, transcript_path, cwd, hook_event_name, tool_name, tool_input,
//   tool_use_id, …; ../hook-input.ts reads it).

/** The Codex events that run the hook: the guard, the heartbeat, the size watch and the hand-off. */
export const CODEX_HOOK_EVENTS = [
  "PreToolUse",
  "PostToolUse",
  "Stop",
  "SubagentStop",
  "UserPromptSubmit",
] as const;

/** The flag that makes `codex exec` run hooks from a source it hasn't recorded as trusted (`-c hooks=` among them). */
export const HOOK_TRUST_BYPASS = "--dangerously-bypass-hook-trust";

/** One hook of `hooks/list`'s answer, as far as read here. */
type ListedHook = { key?: string; source?: string; currentHash?: string };
/** `hooks/list`'s answer: each asked folder's hooks. */
export type HooksListed = { data?: { hooks?: ListedHook[] }[] };

/**
 * The settings that make a thread trust the hooks its own command line gave it, from what LISTED says of them: none of
 * the user's or the project's, which stay as Codex has them, and nothing kept past the thread. Pure.
 */
export function trustedHooks(listed: HooksListed): Record<string, { trusted_hash: string }> {
  const own = (listed.data ?? [])
    .flatMap(({ hooks }) => hooks ?? [])
    .filter((h) => h.source === "sessionFlags");
  return Object.fromEntries(
    own.flatMap(({ key, currentHash }) => (key && currentHash ? [[key, { trusted_hash: currentHash }]] : [])),
  );
}

/** Seconds a hook may take, as Claude's settings give it. */
const TIMEOUT = 10;

/** S quoted for sh. */
const sh = (s: string) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);

type Handler = { type: "command"; command: string; timeout: number };
export type CodexHooksTable = Record<string, { hooks: Handler[] }[]>;

/** What a run's hooks run: HOOK, a hook script's path, through the shell script LINK; STOP, further commands at a turn's end. */
export type HookCommands = { hook: string; link: string; stop?: string[] };

/** The hooks table for the caller's commands. Pure. */
export function codexHooksTable({ hook, link: script, stop = [] }: HookCommands): CodexHooksTable {
  // Written literally, never through RISA_CONTEXT_HOOK: a run with no session env (a one-off) still runs the guard.
  const link: Handler = {
    type: "command",
    command: `sh ${sh(script)} ${sh(hook)} hook`,
    timeout: TIMEOUT,
  };
  const table: CodexHooksTable = {};
  for (const event of CODEX_HOOK_EVENTS) table[event] = [{ hooks: [link] }];
  for (const command of stop) table.Stop!.push({ hooks: [{ type: "command", command, timeout: TIMEOUT }] });
  return table;
}

/** V as a TOML value: JSON's string escapes are TOML's, arrays as arrays, objects as inline tables. */
function toml(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(toml).join(", ")}]`;
  if (v && typeof v === "object")
    return `{ ${Object.entries(v)
      .map(([k, x]) => `${/^[A-Za-z0-9_-]+$/.test(k) ? k : JSON.stringify(k)} = ${toml(x)}`)
      .join(", ")} }`;
  if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") return JSON.stringify(v);
  throw new Error(`codex hooks: no TOML for ${String(v)}`);
}

/**
 * The `args` that give one `codex exec` run Risa's hooks, its trust bypass with them: each of
 * CODEX_HOOK_EVENTS runs `sh LINK HOOK hook`, and Stop also runs each of STOP's
 * commands. Pure.
 */
export function codexHooks(commands: HookCommands): { args: string[] } {
  const hooks = codexHooksTable(commands);
  return { args: ["-c", `hooks=${toml(hooks)}`, HOOK_TRUST_BYPASS] };
}
