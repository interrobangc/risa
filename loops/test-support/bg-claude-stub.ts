// A stub claude for the dispatcher's background launches (offload-runner-0): answers `--bg`
// (printing `backgrounded · <id> · <name>` and listing a row), `agents --json` (that row) and
// `stop`, as headless.test.mjs's stub does, and records each call. Its row's pid is STUB_PID
// when set, else 1 (a process that always runs, so headless.ts reads a start for it).
// STUB_BG_FAIL: a `--bg` whose arguments hold that word exits 1 with a line (a launch that
// didn't start). STUB_RM_FAIL: `rm` exits 1. The calls and the row live in the folder the stub
// is written to.
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const stubText = (dir: string) => `#!/usr/bin/env node
const fs = require("fs"), path = require("path");
const S = ${JSON.stringify(dir)}, a = process.argv.slice(2);
fs.appendFileSync(path.join(S, "claude-bg.calls"), JSON.stringify({ args: a, configDir: process.env.CLAUDE_CONFIG_DIR ?? null }) + "\\n");
const rowFile = path.join(S, "claude-bg.row.json");
const v = (f) => { const i = a.indexOf(f); return i < 0 ? undefined : a[i + 1]; };
if (a[0] === "--bg") {
  const fail = process.env.STUB_BG_FAIL;
  if (fail && a.some((x) => x.includes(fail))) { console.error("stub: --bg refused for " + fail); process.exit(1); }
  const sid = v("--session-id") ?? v("--resume"), id = sid.slice(0, 8), name = v("--name") ?? "woken";
  console.log("backgrounded · " + id + " · " + name);
  fs.writeFileSync(rowFile, JSON.stringify({ pid: Number(process.env.STUB_PID || 1), id, cwd: process.cwd(),
    kind: "background", startedAt: Date.now(), sessionId: sid, name, status: "busy", state: "working" }));
} else if (a[0] === "agents") {
  console.log(JSON.stringify(fs.existsSync(rowFile) ? [JSON.parse(fs.readFileSync(rowFile, "utf8"))] : []));
} else if (a[0] === "stop") {
  fs.rmSync(rowFile, { force: true });
  console.log("stopped " + a[1]);
} else if (a[0] === "rm" && process.env.STUB_RM_FAIL) {
  console.error("stub: rm refused");
  process.exit(1);
}
`;

/** Writes the stub into DIR (an existing folder of the test's temp dir); its path, for RISA_CLAUDE_BIN. */
export function bgClaudeStub(dir: string): string {
  const file = join(dir, "claude-bg-stub");
  writeFileSync(file, stubText(dir));
  chmodSync(file, 0o755);
  return file;
}

/** The stub in DIR's calls so far, oldest first: each one's args and CLAUDE_CONFIG_DIR. */
export function bgCalls(dir: string): { args: string[]; configDir: string | null }[] {
  const file = join(dir, "claude-bg.calls");
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l: string) => JSON.parse(l));
}

/** The background launches among DIR's calls whose arguments name NAME (a session's --name). */
export const bgLaunches = (dir: string, name: string) =>
  bgCalls(dir).filter((c) => c.args[0] === "--bg" && c.args[c.args.indexOf("--name") + 1] === name);
