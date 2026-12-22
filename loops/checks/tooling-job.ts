// The project's own tooling tests (or check) run as a job, their end recorded by the worktree's tree
// for the landing's tooling gate (tooling-record.ts, RISA-2374). `risa job` puts this round that
// command alone (wrapTooling), and the job's runner runs it as any other:
//   node loops/checks/tooling-job.ts -- <cmd…>
// It ends as the command ended: its exit, or the signal that killed it; 127 (126 when not
// executable) for one that can't start. A stop's TERM reaches the command through the job's process
// group, so it is only held here, until the command has ended; that run is recorded as failed.
import { spawn } from "node:child_process";
import { setImmediate } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { isMain } from "../shared/is-main.mjs";
import { TS_HOOK_ARGS } from "../shared/ts-hook-args.ts";
import { toolingCommand, toolingRunEnd, toolingRunStart } from "../tooling-record.ts";

type Env = Record<string, string | undefined>;

/** The command that runs CMD, typed in CWD, under this file when it is the project's tooling command; null for any other. */
export const wrapTooling = (cmd: string[], env: Env, cwd: string): string[] | null =>
  toolingCommand(cmd, cwd, env)
    ? [process.execPath, ...TS_HOOK_ARGS, fileURLToPath(import.meta.url), "--", ...cmd]
    : null;

/** Ends this process as a command killed by SIGNAL ends. */
function dieBy(signal: NodeJS.Signals): void {
  // Its default action back first: Node ignores or takes some for itself, and a listener come and
  // gone resets that. SIGKILL takes no listener, and needs none.
  if (signal !== "SIGKILL") process.on(signal, () => {});
  process.removeAllListeners(signal);
  process.kill(process.pid, signal);
}

async function run([file = "", ...args]: string[]): Promise<void> {
  let stopped: NodeJS.Signals | null = null;
  for (const s of ["SIGTERM", "SIGINT"] as const) process.on(s, () => (stopped ??= s));
  const tooling = toolingRunStart([file, ...args], process.cwd(), process.env);
  const end = (code: number | null) => void (tooling && toolingRunEnd(tooling, stopped ? null : code));
  // Reading the tree held up any stop sent meanwhile, before there was a command to get it: heard now.
  // Two turns of the loop: one alone can end before it looks for signals (RISA-4788).
  await setImmediate();
  await setImmediate();
  if (stopped) {
    end(null);
    return dieBy(stopped);
  }
  const child = spawn(file, args, {
    stdio: "inherit",
    env: tooling ? { ...process.env, RISA_CHECK_CAPPED: tooling.capped } : process.env,
  });
  child.on("error", (e: NodeJS.ErrnoException) => {
    const code = e.code === "EACCES" ? 126 : 127;
    console.error(`risa-job: ${file}: ${e.message}`);
    end(code);
    process.exit(code);
  });
  child.on("exit", (code: number | null, signal: NodeJS.Signals | null) => {
    end(code);
    if (signal) dieBy(signal);
    else process.exit(code ?? 1);
  });
}

if (isMain(import.meta.url)) await run(process.argv.slice(process.argv.indexOf("--") + 1));
