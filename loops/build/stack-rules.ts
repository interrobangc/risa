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
