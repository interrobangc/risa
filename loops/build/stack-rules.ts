// What `stack`, `gc` and `reclaim` decide, on facts handed in: which worktree a stack word means and what it
// may do to its stack, which slot is free, which worktrees and stacks gc clears, and what reclaim may free and
// what it keeps. Each rule is the condition loops/commands/stack.sh, gc.sh, reclaim.sh and stack-lib.sh held, in
// their order; a fact handed as a function is read only when the rule gets to it, as the scripts read it.
// loops/commands/stack-front.ts and slot-front.ts gather the facts and carry out.

/** A refusal's line, or "" for none. */
type Line = string;

/**
 * The worktree a stack word means, or the refusal: `reset` takes no name and never the main checkout's, any
 * other word the name given, else the worktree it is run in.
 * @param f.args the words after the command, `--if-up` left out
 * @param f.here the .loops worktree the command runs in, "" in none
 * @param f.isDir whether a folder is there
 */
export function stackName(f: {
  cmd: string;
  args: string[];
  here: string;
  loops: string;
  isDir: (dir: string) => boolean;
}): { name: string; dir: string } | { refuse: Line } {
  if (f.cmd === "reset" && f.args.length)
    return { refuse: "stack reset: it takes no name; run it inside the worktree whose stack it resets" };
  if (f.cmd === "reset" && !f.here)
    return {
      refuse: "stack reset: run it inside a .loops worktree; the main checkout's stack is never reset",
    };
  const name = f.args[0] || f.here;
  if (!name) return { refuse: `stack ${f.cmd}: give a worktree name, or run it inside a .loops worktree` };
  const dir = `${f.loops}/${name}`;
  return f.isDir(dir) ? { name, dir } : { refuse: `no worktree at ${dir}` };
}

/** `stack up` on what the status hook says of the worktree: a stack that is there is started again, else a slot is leased. */
export const upChoice = (f: { name: string; proj: string }): { said: Line; lease: boolean } =>
  f.proj
    ? { said: `${f.name} already has a stack (${f.proj}); starting it`, lease: false }
    : { said: "", lease: true };

/**
 * `stack down` before its hook. With no stackDown hook there is no stack: a lease is still given back, and it
 * says so. With --if-up, no lease and no stack the status hook knows is a quiet end.
 * @param f.hook whether the config sets stackDown
 * @param f.proj the status hook's project, read only with --if-up and no lease
 */
export function downFirst(f: {
  name: string;
  hook: boolean;
  ifUp: boolean;
  leased: () => boolean;
  proj: () => string;
}): { does: "release"; said: Line } | { does: "nothing" } | { does: "down" } {
  if (!f.hook) return { does: "release", said: f.ifUp ? "" : `${f.name} has no stack` };
  if (f.ifUp && !f.leased() && !f.proj()) return { does: "nothing" };
  return { does: "down" };
}

/** What `stack down` says once its hook ran and the lease is given back; "" with --if-up and no stack. */
export const downSaid = (f: { name: string; proj: string; ifUp: boolean; prdCmd: string }): Line =>
  f.proj
    ? `Stack down for ${f.name}: ${f.proj} removed, slot released (${f.prdCmd} stack up ${f.name} brings it back)`
    : f.ifUp
      ? ""
      : `${f.name} has no stack`;

/**
 * Why `stack reset` runs nothing, or "": every check before any hook that changes anything.
 * @param f.proj the status hook's project, f.slot its slot and f.host its host ("" for none said)
 * @param f.owner the worktree a slot's lease names, "" when it has none that can be read
 * @param f.hook whether the config sets stackReset
 */
export function resetRefusal(f: {
  name: string;
  proj: string;
  slot: string;
  host: string;
  leased: () => boolean;
  owner: (slot: string) => string;
  hook: boolean;
}): Line {
  if (!f.proj) return `stack reset: ${f.name} has no stack`;
  if (!f.leased()) return `stack reset: ${f.name} holds no slot lease, so the stack isn't its own`;
  // The slot the stack's facts name must be the one this worktree leases, not another lane's.
  if (f.slot && f.owner(f.slot) !== f.name)
    return `stack reset: ${f.name}'s stack names slot ${f.slot}, whose lease isn't ${f.name}'s`;
  if (!["localhost", "127.0.0.1", "::1"].includes(f.host || "localhost"))
    return `stack reset: ${f.name}'s stack is on ${f.host}, not this machine`;
  // No reset hook: down and up would delete its data silently, so neither runs.
  return f.hook ? "" : "stack reset: no stackReset hook in the config";
}

/** What a stack word does once its worktree is named. `said` goes to stderr and ends it well. */
export type StackDoes =
  | { refuse: Line }
  | { does: "up" }
  | { does: "release"; said: Line }
  | { does: "nothing" }
  | { does: "down" }
  | { does: "reset"; proj: string }
  | { does: "hook"; hook: "stackStatus" | "stackReady" }
  | { does: "none"; said: Line }
  | { does: "usage" };

/** What a stack word reads of a worktree's stack, each when its rule gets to it. */
export type StackFacts = {
  cmd: string;
  name: string;
  ifUp: boolean;
  /** whether the config sets a hook */
  hook: (name: string) => boolean;
  /** a key of the status hook's answer for the worktree, "" when it has none or the hook failed */
  status: (key: string) => string;
  leased: () => boolean;
  owner: (slot: string) => string;
};

/** What a stack word does to a named worktree's stack (stack.sh's `case`), before any hook that changes anything. */
export function stackAsk(f: StackFacts): StackDoes {
  if (f.cmd === "up") return { does: "up" };
  if (f.cmd === "down")
    return downFirst({
      name: f.name,
      hook: f.hook("stackDown"),
      ifUp: f.ifUp,
      leased: f.leased,
      proj: () => f.status("project"),
    });
  if (f.cmd === "reset") {
    const proj = f.status("project");
    const refuse = resetRefusal({
      name: f.name,
      proj,
      slot: f.status("slot"),
      host: f.status("host"),
      leased: f.leased,
      owner: f.owner,
      hook: f.hook("stackReset"),
    });
    return refuse ? { refuse } : { does: "reset", proj };
  }
  if (f.cmd === "status" || f.cmd === "ready") {
    const hook = f.cmd === "status" ? "stackStatus" : "stackReady";
    return f.hook(hook)
      ? { does: "hook", hook }
      : { does: "none", said: `${f.name}: no stack hooks in the config` };
  }
  return { does: "usage" };
}
