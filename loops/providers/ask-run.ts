// What the programs' askings of an account's limits share (claude/limits.ts, codex/limits.ts): the folder one is run
// in, an answer that is all problems, and that no run outlives this process.
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { MACHINE_DIR } from "../config/machine.ts";
import type { LimitName, LimitsAnswer } from "./login.ts";

/** Risa's own folder under ENV's home, made when missing: no project's settings are read there. */
export function askFolder(env: Record<string, string | undefined>): string {
  const dir = join(env.HOME || homedir(), MACHINE_DIR);
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** Every limit of NAMES under the one PROBLEM. */
export const allFailed = (
  names: readonly LimitName[],
  problem: string,
  cost: number | null = null,
): LimitsAnswer => ({
  windows: {},
  problems: Object.fromEntries(names.map((name) => [name, problem])),
  cost,
});

const running = new Set<() => void>();
const killAll = () => running.forEach((kill) => kill());

/** Has KILL called when this process exits, until what it returns is called. */
export function killAtExit(kill: () => void): () => void {
  if (!running.size) process.on("exit", killAll);
  running.add(kill);
  return () => {
    running.delete(kill);
    if (!running.size) process.off("exit", killAll);
  };
}
