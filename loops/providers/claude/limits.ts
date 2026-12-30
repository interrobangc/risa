// What Claude itself says of an account's limits (provider-usage, RISA-6060): its own `/usage` command, run with no
// session open. It calls no model and cost nothing when tried (Claude Code 2.1.358), and takes 14 to 25 seconds. Its
// format is called experimental, so whatever isn't as expected is a limit's problem in words, never a 0.
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { MACHINE_DIR } from "../../config/machine.ts";
import { finite } from "../../shared/finite.ts";
import { timeOf } from "../../shared/time-of.ts";
import type { LimitName, LimitsAnswer } from "../login.ts";
import { modelFamily } from "../hook-input.ts";
import { accountKey, claudeBin, claudeEnv } from "./home.ts";

type Env = Record<string, string | undefined>;

/** The longest one asking may take. */
export const ASK_LIMIT_MS = 60_000;
const NAMES: readonly LimitName[] = ["five_hour", "weekly", "weekly:fable"];
const ARGS = [
  "-p",
  "/usage",
  "--output-format",
  "stream-json",
  "--verbose",
  "--no-session-persistence",
  "--strict-mcp-config",
];

/** The limit a row of the answer is of, by its kind and its model, never by a label; null: none kept here. */
function nameOf(row: any): LimitName | null {
  if (row?.kind === "session") return "five_hour";
  if (row?.kind === "weekly_all") return "weekly";
  const model = row?.kind === "weekly_scoped" ? row.scope?.model?.display_name : null;
  return typeof model === "string" && modelFamily(model) === "fable" ? "weekly:fable" : null;
}

/** Every limit under the one PROBLEM. */
const allFailed = (problem: string, cost: number | null = null): LimitsAnswer => ({
  windows: {},
  problems: Object.fromEntries(NAMES.map((name) => [name, problem])),
  cost,
});

/** OUT's lines as objects, and how many that began as one couldn't be read. */
function messagesOf(out: string): { messages: any[]; torn: number } {
  let torn = 0;
  const messages = out.split("\n").flatMap((line) => {
    if (!line.trim().startsWith("{")) return [];
    try {
      return [JSON.parse(line)];
    } catch {
      // Told by the answer's `fault`: the report is looked for in the other lines.
      torn++;
      return [];
    }
  });
  return { messages, torn };
}

/** OUT, `/usage`'s stream-json lines, as the three limits and what the run cost. Pure. */
export function parseLimits(out: string): LimitsAnswer {
  const { messages, torn } = messagesOf(out);
  const answer = answerOf(messages);
  return torn ? { ...answer, fault: `${torn} of its answer's lines couldn't be read` } : answer;
}

/** MESSAGES, the answer's lines, as parseLimits gives them. */
function answerOf(messages: any[]): LimitsAnswer {
  const cost = messages.find((m) => m.type === "result")?.total_cost_usd;
  const spent = typeof cost === "number" ? finite(cost) : null;
  const report = messages.find((m) => m.usage_report)?.usage_report;
  if (!report) return allFailed("Claude's answer held no usage report", spent);
  const rows = report.rate_limits?.limits;
  if (!Array.isArray(rows)) return allFailed("Claude's usage report held no list of limits", spent);
  const answer: LimitsAnswer = { windows: {}, problems: {}, cost: spent };
  for (const row of rows) {
    const name = nameOf(row);
    if (!name || answer.windows[name] || answer.problems[name]) continue;
    const percent = typeof row.percent === "number" ? finite(row.percent) : null;
    const resetsAt = row.resets_at == null ? null : timeOf(row.resets_at);
    if (percent === null || percent < 0) answer.problems[name] = "Claude's answer gave no percent for it";
    else if (row.resets_at != null && resetsAt === null)
      answer.problems[name] = "Claude's answer gave a reset time that can't be read";
    else answer.windows[name] = { percent, resetsAt };
  }
  for (const name of NAMES)
    if (!answer.windows[name]) answer.problems[name] ??= "Claude's answer didn't give this limit";
  return answer;
}

const running = new Set<() => void>();
const killAll = () => running.forEach((kill) => kill());

/**
 * The limits of the account at DIR (null: the default one), asked of Claude under ENV; never rejects. The run is
 * killed after LIMIT_MS, and when this process exits.
 */
export function askLimits(
  dir: string | null,
  { env = process.env, limitMs = ASK_LIMIT_MS }: { env?: Env; limitMs?: number } = {},
): Promise<LimitsAnswer> {
  return new Promise((resolve) => {
    const failed = (e: unknown) =>
      resolve(allFailed(`Claude's usage command couldn't be started (${(e as NodeJS.ErrnoException).code ?? "unknown"})`)); // prettier-ignore
    try {
      const cwd = join(env.HOME || homedir(), MACHINE_DIR);
      mkdirSync(cwd, { recursive: true });
      const child = spawn(claudeBin(env as NodeJS.ProcessEnv), ARGS, {
        cwd,
        env: claudeEnv(env, { dir: accountKey(dir, env), from: "" }) as NodeJS.ProcessEnv,
        stdio: ["ignore", "pipe", "ignore"],
      });
      const kill = () => void child.kill("SIGKILL");
      if (!running.size) process.on("exit", killAll);
      running.add(kill);
      const over = () => {
        clearTimeout(timer);
        running.delete(kill);
        if (!running.size) process.off("exit", killAll);
      };
      let out = "";
      const timer = setTimeout(() => {
        kill();
        over();
        // What it had already said it cost still counts.
        const { cost } = parseLimits(out);
        resolve(allFailed(`Claude's usage command didn't answer within ${limitMs / 1000} seconds`, cost));
      }, limitMs);
      child.stdout.setEncoding("utf8").on("data", (text: string) => (out += text));
      child.on("error", (e: Error) => {
        over();
        failed(e);
      });
      child.on("close", (code: number | null, signal: string | null) => {
        over();
        const answer = parseLimits(out);
        resolve(
          code === 0
            ? answer
            : allFailed(`Claude's usage command failed (${signal ?? `exit ${code}`})`, answer.cost),
        );
      });
    } catch (e) {
      failed(e);
    }
  });
}
