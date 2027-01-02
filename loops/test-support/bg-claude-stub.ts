// A stub claude for the dispatcher's background launches (offload-runner-0): answers `--bg`
// (printing `backgrounded · <id> · <name>` and listing a row), `agents` (that row) and
// `stop`, as headless.test.mjs's stub does, and records each call. Its row's pid is STUB_PID
// when set, else 1 (a process that always runs, so headless.ts reads a start for it).
// STUB_BG_FAIL: a `--bg` whose arguments hold that word exits 1 with a line (a launch that
// didn't start). STUB_RM_FAIL: `rm` exits 1. STUB_BG_ANSWER: a `--bg` also writes its conversation
// under its account's folder, the prompt and that text as the answer. The calls and the row live in the folder the stub
// is written to. The stub is bash, which answers `agents`, asked on most ticks, with no node
// start, and hands any other call to a node program beside it.
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The calls so far, and the row a `--bg` listed. A call is its count of arguments, each argument, and
 * CLAUDE_CONFIG_DIR as `set` or `unset` and its value, each ended by a NUL: no word needs escaping.
 */
const CALLS = "claude-bg.calls";
const ROW = "claude-bg.row.json";
const PROGRAM = "claude-bg-stub.cjs";

const word = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;

// A call is written whole in a file of its own first, so two at once never mix in CALLS.
const front = (dir: string) => `#!/usr/bin/env bash
S=${word(dir)}
folder=unset; [[ -z \${CLAUDE_CONFIG_DIR+x} ]] || folder=set
printf '%s\\0' "$#" "$@" "$folder" "\${CLAUDE_CONFIG_DIR:-}" > "$S/call.$$" && cat "$S/call.$$" >> "$S/${CALLS}" && rm "$S/call.$$" || exit 1
[[ \${1:-} == agents ]] || exec node "$S/${PROGRAM}" "$@"
row=; if [[ -e "$S/${ROW}" ]]; then row=$(<"$S/${ROW}") || exit 1; fi
echo "[$row]"
`;

const program = (dir: string) => `const fs = require("fs"), path = require("path");
const S = ${JSON.stringify(dir)}, a = process.argv.slice(2);
const rowFile = path.join(S, "${ROW}");
const v = (f) => { const i = a.indexOf(f); return i < 0 ? undefined : a[i + 1]; };
if (a[0] === "--bg") {
  const fail = process.env.STUB_BG_FAIL;
  if (fail && a.some((x) => x.includes(fail))) { console.error("stub: --bg refused for " + fail); process.exit(1); }
  const sid = v("--session-id") ?? v("--resume"), id = sid.slice(0, 8), name = v("--name") ?? "woken";
  console.log("backgrounded · " + id + " · " + name);
  fs.writeFileSync(rowFile, JSON.stringify({ pid: Number(process.env.STUB_PID || 1), id, cwd: process.cwd(),
    kind: "background", startedAt: Date.now(), sessionId: sid, name, status: "busy", state: "working" }));
  const said = process.env.STUB_BG_ANSWER;
  if (said) {
    const home = process.env.CLAUDE_CONFIG_DIR || path.join(process.env.HOME, ".claude");
    const at = path.join(home, "projects", process.cwd().replace(/[^A-Za-z0-9]/g, "-"));
    fs.mkdirSync(at, { recursive: true });
    const row = (type, text) => JSON.stringify({ type, timestamp: new Date().toISOString(),
      message: { role: type, id: "m-" + type, content: [{ type: "text", text }] } }) + "\\n";
    fs.writeFileSync(path.join(at, sid + ".jsonl"), row("user", a.at(-1)) + row("assistant", said));
  }
} else if (a[0] === "stop") {
  fs.rmSync(rowFile, { force: true });
  console.log("stopped " + a[1]);
} else if (a[0] === "rm" && process.env.STUB_RM_FAIL) {
  console.error("stub: rm refused");
  process.exit(1);
}
`;

/** Writes the stub into DIR (an existing folder of the test's temp dir), under NAME; its path, for RISA_CLAUDE_BIN. */
export function bgClaudeStub(dir: string, name = "claude-bg-stub"): string {
  const file = join(dir, name);
  writeFileSync(file, front(dir));
  writeFileSync(join(dir, PROGRAM), program(dir));
  chmodSync(file, 0o755);
  return file;
}

/** The stub in DIR forgets its calls and its row. */
export function forgetBgCalls(dir: string): void {
  for (const f of [CALLS, ROW]) rmSync(join(dir, f), { force: true });
}

/** The stub in DIR's calls so far, oldest first: each one's args and CLAUDE_CONFIG_DIR. */
export function bgCalls(dir: string): { args: string[]; configDir: string | null }[] {
  const file = join(dir, CALLS);
  if (!existsSync(file)) return [];
  const words = readFileSync(file, "utf8").split("\0");
  const calls = [];
  // The last NUL leaves an empty word after it.
  for (let at = 0; at < words.length - 1;) {
    const args = words.slice(at + 1, (at += 1 + Number(words[at])));
    calls.push({ args, configDir: words[at] === "set" ? words[at + 1] : null });
    at += 2;
  }
  return calls;
}

/** The background launches among DIR's calls whose arguments name NAME (a session's --name). */
export const bgLaunches = (dir: string, name: string) =>
  bgCalls(dir).filter((c) => c.args[0] === "--bg" && c.args[c.args.indexOf("--name") + 1] === name);
