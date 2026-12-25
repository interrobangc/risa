// What stack-front.ts and slot-front.ts read for build's stack rules (build/stack-rules.ts): the stack hooks'
// answers and the slots through build's door. Each read is the one commands/stack.sh, gc.sh, reclaim.sh and
// stack-lib.sh made, its stderr dropped or passed on as theirs was. A worktree's own facts are
// stack-worktrees.ts'.
import { statSync } from "node:fs";
import { leaseSlot, slotLeases, slotTaken, stackRules } from "../build/door.ts";
import { fact, runHook } from "../config/hooks.ts";

type Env = NodeJS.ProcessEnv;

/** Whether a folder is there, as the shell's `-d` reads it (a link to one too). */
export function isDir(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    // fallback: nothing there, or nothing it may read: no folder
    return false;
  }
}

/** A hook's exit and answer, its stderr dropped (`2>/dev/null`). */
export function quietHook(name: string, args: string[], env: Env): { status: number; out: string } {
  const r = runHook(name, args, { env });
  return { status: r.status, out: r.out };
}

/**
 * A hook whose stderr is the caller's own, as it comes. With no such hook the shell's config read said so
 * itself, and failed with 127.
 */
export function loudHook(name: string, args: string[], env: Env): { status: number; out: string } {
  const r = runHook(name, args, { env, stderr: "inherit" });
  if (r.status === 127 && r.err) console.error(`risa.json: no value for hooks.${name}`);
  return { status: r.status, out: r.out };
}

/** The worktree a slot's lease names, "" when the slot has none that can be read. */
export const slotOwner = (loops: string, slot: string): string =>
  slotLeases(loops).find((l) => l.slot === slot)?.name ?? "";

/**
 * A free slot leased for NAME (build's freeSlot): WANT, or the lowest neither leased nor in use by the stack
 * hook's word, asked a slot at a time and only up to the one taken. The hook's stderr passes.
 */
export function leaseFree(
  f: { loops: string; name: string; want: string; prdCmd: string; hooked: boolean },
  env: Env,
) {
  return stackRules().freeSlot({
    want: f.want,
    prdCmd: f.prdCmd,
    hooked: f.hooked,
    leased: (slot) => slotTaken(f.loops, slot),
    inUse: (slot) => fact("in_use", loudHook("stackStatus", ["--slot", slot, "--probe"], env).out),
    take: (slot) => leaseSlot(f.loops, slot, f.name),
  });
}
