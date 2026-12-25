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

/**
 * A number as the shell's arithmetic read it (a slot, a count of seconds): digits, one with a zero first as octal ("010" is 8).
 * null: not a number it could read ("08", a word, nothing).
 */
export function shellNumber(text: string): number | null {
  if (!/^[0-9]+$/.test(text)) return null;
  if (!text.startsWith("0")) return Number(text);
  return /^[0-7]+$/.test(text) ? Number.parseInt(text, 8) : null;
}

/** The slots there are. */
export const SLOTS = 19;

/** What a free slot is found by: each read made only for a slot it gets to. */
export type SlotFacts = {
  /** the slot asked for, "" for the lowest free one */
  want: string;
  prdCmd: string;
  /** whether a slot's folder is there */
  leased: (slot: string) => boolean;
  /** whether the config sets a stackStatus hook */
  hooked: boolean;
  /** the status hook's `in_use` for a slot, "" when it says none or fails */
  inUse: (slot: string) => string;
  /** leases the slot; false when another took it first */
  take: (slot: string) => boolean;
};

/**
 * Whether a slot is taken: leased, or the stack hook says a worktree or a listening port has it. With no
 * stackStatus hook only a lease counts; a hook that doesn't say `in_use=no` (a failed one too) is a slot in use.
 */
export const slotBusy = (f: Pick<SlotFacts, "leased" | "hooked" | "inUse">, slot: string): boolean =>
  f.leased(slot) || (f.hooked && f.inUse(slot) !== "no");

/** The slot asked for, or the lowest free one, leased; or why none is. */
export function freeSlot(f: SlotFacts): { slot: string } | { refuse: Line } {
  if (f.want) {
    const n = shellNumber(f.want);
    if (n === null || n < 1 || n > SLOTS) return { refuse: `slot must be 1-${SLOTS}` };
    if (slotBusy(f, f.want)) return { refuse: `slot ${f.want} is taken (${f.prdCmd} status)` };
    return f.take(f.want) ? { slot: f.want } : { refuse: `slot ${f.want} was just taken` };
  }
  for (let i = 1; i <= SLOTS; i++) {
    const slot = String(i);
    if (!slotBusy(f, slot) && f.take(slot)) return { slot };
  }
  return { refuse: `all ${SLOTS} slots are taken` };
}

/**
 * What holds a merged slice's worktree for gc and reclaim, or "": its wave hasn't landed (nothing else is
 * read then), else its topic's requested runs with no verdict. Not tidy's sliceHeld, which reads GitHub first.
 * @param f.landed whether the slice's tip is in the trunk
 * @param f.runs the outstanding runs' reading: exit 0 none, 10 some (a line each), any other GitHub unread
 */
export function gcHeld(f: { landed: boolean; runs: () => { status: number | null; out: string } }): Line {
  if (!f.landed) return "its wave hasn't landed";
  const r = f.runs();
  if (r.status === 0) return "";
  if (r.status === 10) return `its topic's run has no verdict: ${r.out.replaceAll("\n", ", ")}`;
  return "GitHub can't be read, so its wave's run is unknown";
}

/** 3d, 5h or 12m. */
export function age(secs: number): string {
  if (secs >= 86400) return `${Math.floor(secs / 86400)}d`;
  if (secs >= 3600) return `${Math.floor(secs / 3600)}h`;
  return `${Math.floor(secs / 60)}m`;
}

/** A worktree as gc reads it. */
export type GcWorktree = {
  name: string;
  branch: string;
  /** the branch its own merges into */
  parent: string;
  /** a slice whose tip its PRD branch has merged */
  merged: boolean;
  /** gcHeld's line, read for a merged one only */
  held: () => Line;
  /** the stackReady hook's answer, read for one not merged: its exit and its `ready`, `project` and `stopped_secs` */
  ready: () => { status: number; ready: string; project: string; stoppedSecs: string };
};

/**
 * What gc does with one worktree, and its line ("" for nothing): a merged slice is removed unless its wave
 * still needs it; another's stack, stopped for LIMIT seconds or more, is taken down. A stackReady hook that
 * failed (no `ready=` on its answer, but exit 127: no such hook) leaves the stack unknown, and kept.
 */
export function gcCandidate(
  w: GcWorktree,
  limit: number,
): { does: "keep" | "remove" | "down" | "none"; line: Line } {
  if (w.merged) {
    const held = w.held();
    return held
      ? { does: "keep", line: `keep        ${w.name} (merged, but ${held})` }
      : { does: "remove", line: `remove      ${w.name} (${w.branch} is merged into ${w.parent})` };
  }
  const r = w.ready();
  if (r.status !== 127 && !r.ready)
    return { does: "keep", line: `keep        ${w.name} (its stack is unknown: the stackReady hook failed)` };
  const secs = shellNumber(r.stoppedSecs);
  return r.project && secs !== null && secs >= limit
    ? {
        does: "down",
        line: `stack down  ${w.name} (${r.project} stopped ${age(secs)} ago; the worktree stays)`,
      }
    : { does: "none", line: "" };
}

/** One thing reclaim can free: a merged worktree, a check build or a Vite cache; `target` a name or a path. */
export type Freed = { kind: "worktree" | "build" | "vite" | "volume" | "image"; target: string; why: string };

/** A worktree as reclaim reads it. */
export type ReclaimWorktree = {
  name: string;
  dir: string;
  branch: string;
  parent: string;
  merged: boolean;
  /** uncommitted changes in it */
  dirty: boolean;
  /** gcHeld's line, read for a merged, clean one only */
  held: () => Line;
  /** whether its dev server listens, read for one that stays */
  serving: () => boolean;
  /** the config's check build folder, "" for none */
  checkBuild: string;
  /** whether a folder is there */
  isDir: (path: string) => boolean;
  /** whether git tracks anything under the check build */
  tracked: () => boolean;
  /** its Vite caches there are, its own and its workspace packages' */
  vites: () => string[];
};

/**
 * What of one worktree reclaim frees, and what it keeps and says why: a merged slice goes whole unless it is
 * dirty or its wave still needs it; one that stays gives up its check build (when git tracks none of it) and
 * its Vite caches, unless its server runs.
 */
export function reclaimClass(w: ReclaimWorktree, prdCmd: string): { free: Freed[]; kept: Line[] } {
  const kept: Line[] = [];
  if (w.merged) {
    if (w.dirty)
      kept.push(
        `${w.name}: merged, but has uncommitted changes (commit or discard them, then ${prdCmd} reclaim)`,
      );
    else {
      const held = w.held();
      if (!held)
        return {
          free: [{ kind: "worktree", target: w.name, why: `${w.branch} is merged into ${w.parent}` }],
          kept,
        };
      kept.push(`${w.name}: merged, but ${held}`);
    }
  }
  const build = w.checkBuild ? `${w.dir}/${w.checkBuild}` : "";
  if (w.serving()) {
    if ((build && w.isDir(build)) || w.isDir(`${w.dir}/node_modules/.vite`))
      kept.push(`${w.name}: its server is running, so its caches stay (${prdCmd} serve ${w.name} --stop)`);
    return { free: [], kept };
  }
  const free: Freed[] = [];
  if (build && w.isDir(build) && !w.tracked())
    free.push({ kind: "build", target: build, why: `${w.name}'s check build` });
  for (const path of w.vites()) free.push({ kind: "vite", target: path, why: `${w.name}'s Vite cache` });
  return { free, kept };
}

/**
 * The leftovers hook's answer: its `volume=` and `image=` lines (ID KB why) as things to free with their sizes
 * as said, its `kept=` lines as kept; any other line is nothing.
 */
export function leftoverItems(out: string): { free: (Freed & { kb: string })[]; kept: Line[] } {
  const free: (Freed & { kb: string })[] = [];
  const kept: Line[] = [];
  for (const line of out.split("\n")) {
    const kind = line.startsWith("volume=") ? "volume" : line.startsWith("image=") ? "image" : null;
    if (kind) {
      // The shell's ${rest%% *} and ${rest#* }: a line with no space left gives the whole of it again.
      const cut = (text: string) => {
        const at = text.indexOf(" ");
        return at < 0 ? [text, text] : [text.slice(0, at), text.slice(at + 1)];
      };
      const [target, afterId] = cut(line.slice(kind.length + 1));
      const [kb, why] = cut(afterId);
      free.push({ kind, target, kb, why });
    } else if (line.startsWith("kept=")) kept.push(line.slice("kept=".length));
  }
  return { free, kept };
}
