// Whether the Claude Code here is new enough for what a launch gives it: the agent definitions' `omitClaudeMd`
// needs MIN_CLAUDE (RISA-2324).
import { spawnSync } from "node:child_process";
import { LOGIN_LIMIT_MS } from "../login.ts";
import { claudeBin } from "./home.ts";

export const MIN_CLAUDE = "2.1.271";

/** The first x.y.z in LINE as numbers, else null. */
const versionIn = (line: string): number[] | null => {
  const found = /(\d+)\.(\d+)\.(\d+)/.exec(line);
  return found ? found.slice(1).map(Number) : null;
};

/** Whether a `claude --version` LINE is MIN_CLAUDE or later; false with no version. */
export const claudeVersionOk = (line: string): boolean => {
  const found = versionIn(line);
  if (!found) return false;
  const min = versionIn(MIN_CLAUDE)!;
  const differs = min.findIndex((part, i) => found[i] !== part);
  return differs === -1 || found[differs]! > min[differs]!;
};

/** The adapter's `version`: a stand-in (RISA_CLAUDE_BIN: a test's, a wrapper) isn't asked. */
export function version(env: NodeJS.ProcessEnv = process.env): { problem?: string; skipped?: string } {
  const bin = claudeBin(env);
  if (env.RISA_CLAUDE_BIN) return { skipped: `RISA_CLAUDE_BIN (${bin}) is a stand-in` };
  const r = spawnSync(bin, ["--version"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: LOGIN_LIMIT_MS,
    killSignal: "SIGKILL",
    env,
  });
  const line = `${r.stdout ?? ""}${r.stderr ?? ""}`.trim();
  if (r.status !== 0) return { problem: `${bin} --version failed: ${line || (r.error?.message ?? "")}` };
  if (claudeVersionOk(line)) return {};
  const found = versionIn(line)?.join(".") ?? `no version in "${line}"`;
  return { problem: `Claude Code is too old: found ${found}, Risa needs ${MIN_CLAUDE} or later` };
}
