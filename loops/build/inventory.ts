// The recovery inventory: the one place that decides what each .loops worktree
// is and what `recover` does about it. Pure: a facts object in
// (inventory-facts.ts collects one), a classification and an ordered action
// list out. `down`, `recover`, `reclaim` and the recovery agent read this; they
// don't re-derive it.
//
// Classes:
//   prd        a PRD integration worktree (prd/<topic>)
//   plan       a planning worktree (plan/<topic>)
//   active     an unmerged slice worktree with a stack
//   merged     a slice worktree whose tip is merged into its PRD branch
//   stackless  an unmerged slice worktree without a stack, or any other branch
//
// Actions, in this fixed order (`recover` runs them top to bottom):
//   docker start          Docker doesn't answer
//   keep-dispatch-intent  the dispatch action is planned and its intent isn't
//                         kept yet: written before the stale lock is cleared, so
//                         a reopen that fails is retried by the next recover
//   clear-lock <path>     a lock whose holder is gone (never a live one), or a
//                         migrate marker whose worktree is gone
//   test-db up            the shared test Postgres isn't running but was: the
//                         down record says so or, with none, the hook doesn't
//                         say it was never set up (installed=no: no Postgres on
//                         the machine, or no cluster it ever started)
//   stack up <name>       one at a time: without a down record, prd and active
//                         worktrees whose stack isn't up; with one, its stacks;
//                         and any stack whose migrate was cut off (its marker in
//                         .loops/.migrate/), up or not: the migrate reruns
//   serve <name>          without a record, prd worktrees whose server is down;
//                         with one, its servers
//   dispatch              the dispatcher isn't running but was: the down record
//                         says so, its lock's pid is gone (a crash), or a kept
//                         intent says so (an earlier reopen failed); recover
//                         reopens it in a background tab only when every step
//                         above succeeded, and waits for it to hold its lock
//   drop-dispatch-intent  a kept intent while the dispatcher runs: done with
//   resume-landing <branch>  a landing cut off midway (its journal in
//                         .loops/.landing/, landing/land-journal.ts): recover only lists
//                         it; the recovery agent and a resumed orchestrator run
//                         `land --resume <branch>` before anything else
//   offer-gc <name>       merged slices (a dirty one is offered, and gc keeps it)
//   open-session <name>   every prd and plan worktree (the recovery agent skips
//                         the ones with a live session, and managed ones while
//                         the dispatcher runs: it reopens those itself)
//   delete-down-record    last, when a down record was used
//
// Every step is skipped when it's already true (a stack up, a server running),
// so a second `recover` only has sessions and gc offers left.
//
// The down record (.loops/.down.json, written by the down command):
//   { "at": "<ISO time>", "stacks": ["<name>", …], "servers": ["<name>", …], "testDb": true,
//     "dispatcher": true }
// Names that no longer have a worktree are skipped, with a warning.
import { branchKinds, toolCmd } from "../config/config.ts";

export const CLASSES = ["prd", "plan", "active", "merged", "stackless"];
export const STEPS = [
  "docker start",
  "keep-dispatch-intent",
  "clear-lock",
  "test-db up",
  "stack up",
  "leave-stack",
  "serve",
  "dispatch",
  "drop-dispatch-intent",
  "resume-landing",
  "offer-gc",
  "open-session",
  "delete-down-record",
];
export const DEFAULT_MIN_FREE_GB = 10;

/** The free disk under which it is low: ASKED (RISA_MIN_FREE_GB) when it is a number of GB, else the default. */
export function minFreeGb(asked: string | undefined): number {
  const min = Number(asked);
  return asked && min >= 0 ? min : DEFAULT_MIN_FREE_GB;
}

export type WorktreeFacts = {
  /** Its directory name in .loops. */
  name: string;
  /** The checked-out branch ("" when detached). */
  branch: string;
  /** The branch it merges into. */
  parent?: string;
  /** A slice whose tip is merged into its parent. */
  merged?: boolean;
  /** Uncommitted changes. */
  dirty?: boolean;
  /** Its Compose project (the stack hook's name for it), or null. */
  stack?: string | null;
  /** The stackReady hook failed: the project is stackStatus's, its containers unknown. */
  stackFailed?: boolean;
  /** Running containers in that project. */
  containersUp?: number;
  /** All containers in it, running or not. */
  containersAll?: number;
  /** How long ago the stack stopped. */
  stoppedSecs?: number | null;
  webPort?: number | null;
  serverRunning?: boolean;
  /** A migrate recover started there never finished: since when. */
  migrating?: string;
};

export type LockFacts = {
  /**
   * slot: .loops/.slots/<N>; dispatch: .loops/.dispatch.lock (the dispatcher's pid);
   * backlog: the backlog lock; lease: a machine-wide lease (reported, never cleared:
   * lease.sh takes over a dead holder by itself); migrate: a migrate marker whose
   * worktree is gone (always stale)
   */
  kind: "slot" | "dispatch" | "backlog" | "lease" | "migrate";
  path: string;
  /** Its holder is still there. */
  alive: boolean;
  pid?: number | null;
  /** Who holds it (a worktree name, a topic, a label). */
  holder?: string;
  /** How alive was decided. */
  why?: string;
};

export type LandingFacts = {
  branch: string;
  /** pr or local */
  path?: string;
  /** The step it was about to run. */
  step?: string;
  /** When it recorded that step. */
  at?: string;
  file?: string;
};

export type Facts = {
  worktrees: WorktreeFacts[];
  locks?: LockFacts[];
  dispatcher?: { running: boolean; pid?: number | null };
  /** recover's kept intent to reopen it */
  dispatchIntent?: { at?: string; why?: string } | null;
  /** a recover holding its lock */
  recover?: { running: boolean; pid?: number | null };
  /** session names whose record the dispatcher manages */
  managed?: string[];
  docker?: { running: boolean };
  /** false: the config sets no stackStart hook, so nothing here can start a stack again */
  stackStart?: boolean;
  /** installed false: the hook's installed=no (nothing to bring back) */
  testDb?: { running: boolean; installed?: boolean };
  downRecord?: {
    at?: string;
    stacks?: string[];
    servers?: string[];
    testDb?: boolean;
    dispatcher?: boolean;
  } | null;
  downRecordPath?: string;
  /** it exists but can't be read */
  downRecordError?: string;
  disk?: { freeGb: number | null; minGb?: number };
  /** cut-off landings: the journal's records */
  landings?: LandingFacts[];
  /** the journal is on the hub and the hub couldn't be asked: the landings are unknown */
  landingsError?: string;
};

export type Action = {
  step: string;
  target?: string;
  why: string;
  dirty?: boolean;
  session?: string;
  managed?: boolean;
};

/** The class of one worktree and why.  */
export function classify(w: WorktreeFacts) {
  const b = w.branch ?? "";
  if (branchKinds().is(b, "prd")) return { class: "prd", why: `PRD integration branch ${b}` };
  if (branchKinds().is(b, "plan")) return { class: "plan", why: `planning branch ${b}` };
  if (branchKinds().sliceOf(b)) {
    if (w.merged)
      return {
        class: "merged",
        why: `${b} is merged into ${w.parent ?? "its PRD branch"}${w.dirty ? " (dirty: gc keeps it)" : ""}`,
      };
    if (w.stack) return { class: "active", why: `unmerged slice with stack ${w.stack}` };
    return { class: "stackless", why: "unmerged slice without a stack: nothing to bring back" };
  }
  return {
    class: "stackless",
    why: b
      ? `${b} isn't a ${branchKinds().prefixes.prd}, ${branchKinds().prefixes.plan} or ${branchKinds().prefixes.slice} branch: nothing to bring back`
      : "detached HEAD: nothing to bring back",
  };
}

const stackIsUp = (w: WorktreeFacts) =>
  (w.containersUp ?? 0) > 0 && (w.containersUp ?? 0) >= (w.containersAll ?? 0);

/** The Remote Control name of a prd or plan worktree's session: prd-<topic> or plan-<topic>. */
export const sessionName = (w: { class: string; branch: string }) =>
  `${w.class}-${w.branch.replace(/^(prd|plan)\//, "")}`;

/** prd worktrees first, then the rest, each by name. */
const recoveryOrder = <T extends { name: string; class: string }>(list: T[]): T[] =>
  [...list].sort(
    (a, b) => (a.class === "prd" ? 0 : 1) - (b.class === "prd" ? 0 : 1) || a.name.localeCompare(b.name),
  );

/** A worktree with its class. */
type Classed = WorktreeFacts & { class: string; why: string };
/** What one subject adds: its actions in order within a step, and its warnings. */
type Part = { actions: Action[]; warnings: string[] };
type Locks = { stale: LockFacts[]; live: LockFacts[]; takenOver: LockFacts[] };

function lockSplit(locks: LockFacts[]): Locks {
  return {
    stale: locks.filter((l) => !l.alive && l.kind !== "lease"),
    live: locks.filter((l) => l.alive),
    takenOver: locks.filter((l) => !l.alive && l.kind === "lease"),
  };
}

function diskOf(facts: Facts) {
  const minGb = facts.disk?.minGb ?? DEFAULT_MIN_FREE_GB;
  const freeGb = facts.disk?.freeGb ?? null;
  return { freeGb, minGb, low: freeGb != null && freeGb < minGb };
}

/** What couldn't be read, or needs saying, before anything is planned. */
function readingWarnings(
  facts: Facts,
  { disk, takenOver, worktrees }: { disk: ReturnType<typeof diskOf>; takenOver: LockFacts[]; worktrees: Classed[] }, // prettier-ignore
): string[] {
  const warnings: string[] = [];
  if (disk.low)
    warnings.push(
      `free disk is ${disk.freeGb} GB, under ${disk.minGb} GB: new stacks may be refused (${toolCmd.prd} reclaim)`,
    );
  if (facts.landingsError)
    warnings.push(`can't read the cut-off landings, so none are listed: ${facts.landingsError}`);
  if (facts.downRecordError) warnings.push(`can't read the down record: ${facts.downRecordError} (ignored)`);
  for (const l of takenOver)
    warnings.push(`${l.path}: ${l.holder ?? "its holder"} is gone; lease.sh takes it over by itself`);
  for (const w of worktrees.filter((w) => w.migrating))
    warnings.push(
      `${w.name}: a migrate was cut off (started ${w.migrating})${w.stack ? "; the stack step reruns it" : ", and it has no stack now"}`,
    );
  return warnings;
}

/** The engine, and the locks whose holder is gone. */
function engineAndLocks(dockerUp: boolean, stale: LockFacts[]): Action[] {
  const actions: Action[] = [];
  if (!dockerUp) actions.push({ step: "docker start", why: "Docker doesn't answer" });
  for (const l of stale)
    actions.push({ step: "clear-lock", target: l.path, why: l.why ?? `${l.kind} lock whose holder is gone` });
  return actions;
}

/** Only a test Postgres that ran before: the down record's, else one the hook has set up. */
function testDatabase(facts: Facts, dockerUp: boolean): Action[] {
  const brought = facts.downRecord ?? null;
  const wanted = facts.testDb?.installed !== false && (brought ? brought.testDb === true : true);
  if (!wanted || (dockerUp && facts.testDb?.running)) return [];
  const why = brought ? "the down record had it running" : "the shared test Postgres isn't running";
  return [{ step: "test-db up", why }];
}

/** The stacks and servers to bring back: the down record's, else those a prd or an active slice has. */
function wantedUp(worktrees: Classed[], brought: Facts["downRecord"]) {
  if (!brought)
    return {
      stacks: recoveryOrder(worktrees.filter((w) => (w.class === "prd" || w.class === "active") && w.stack)),
      servers: recoveryOrder(worktrees.filter((w) => w.class === "prd" && w.stack)),
      warnings: [],
    };
  const byName = new Map(worktrees.map((w) => [w.name, w]));
  const warnings: string[] = [];
  const known = (names: string[] | undefined, what: string) =>
    (names ?? []).flatMap((name) => {
      const w = byName.get(name);
      if (!w) warnings.push(`the down record lists ${what} ${name}, which has no worktree now: skipped`);
      return w ?? [];
    });
  return { stacks: known(brought.stacks, "stack"), servers: known(brought.servers, "server"), warnings };
}

/** Each stack that isn't up, and each whose migrate was cut off, listed or not, up or not. */
function stacksUp(
  worktrees: Classed[],
  stacks: Classed[],
  { dockerUp, recorded, startable }: { dockerUp: boolean; recorded: boolean; startable: boolean },
): Part {
  const part: Part = { actions: [], warnings: [] };
  const cutOff = recoveryOrder(worktrees.filter((w) => w.migrating && w.stack && !stacks.includes(w)));
  for (const w of [...stacks, ...cutOff]) {
    if (!w.stack) {
      part.warnings.push(`the down record lists stack ${w.name}, which has no stack now: skipped`);
      continue;
    }
    if (!w.migrating && dockerUp && stackIsUp(w)) continue;
    const seen = w.stackFailed ? `whether ${w.stack} is up can't be read` : `${w.stack} is down`;
    const down = recorded ? `the down record had ${w.stack} up, and ${seen}` : `${w.class}: ${seen}`;
    const why = w.migrating ? `a migrate was cut off (started ${w.migrating}): rerun it` : down;
    // A project without the hook starts its own stacks: that is no failure (RISA-5725).
    const none = `${why}, and the config sets no stackStart hook: left as it is (${toolCmd.prd} stack up ${w.name})`;
    part.actions.push(
      startable
        ? { step: "stack up", target: w.name, why }
        : { step: "leave-stack", target: w.name, why: none },
    );
  }
  return part;
}

function serversUp(servers: Classed[], recorded: boolean): Part {
  const part: Part = { actions: [], warnings: [] };
  for (const w of servers) {
    if (!w.webPort) {
      part.warnings.push(`${w.name} has no dev server port: no server to start`);
      continue;
    }
    if (w.serverRunning) continue;
    const why = recorded
      ? `the down record had :${w.webPort} running`
      : `prd: nothing listens on :${w.webPort}`;
    part.actions.push({ step: "serve", target: w.name, why });
  }
  return part;
}

/** The dispatcher reopened when it ran: the down record says so, its lock is stale, or an intent was kept. */
function dispatcherBack(facts: Facts, stale: LockFacts[]): Action[] {
  const intent = facts.dispatchIntent ?? null;
  if (facts.dispatcher?.running === true)
    return intent
      ? [{ step: "drop-dispatch-intent", why: "the dispatcher runs: the kept intent is done with" }]
      : [];
  const recorded = facts.downRecord?.dispatcher === true;
  const lockGone = stale.some((l) => l.kind === "dispatch");
  if (!recorded && !lockGone && !intent) return [];
  const why = recorded
    ? "the down record had the dispatcher running"
    : lockGone
      ? `the dispatcher's lock is stale (pid ${facts.dispatcher?.pid ?? "?"} is gone): it was running`
      : `an earlier recover kept its intent to reopen it${intent?.at ? ` (${intent.at})` : ""}`;
  const keep = { step: "keep-dispatch-intent", why: `before any lock is cleared: ${why}` };
  return [...(intent ? [] : [keep]), { step: "dispatch", why }];
}

const landingsToResume = (landings: LandingFacts[]): Action[] =>
  landings.map((l) => ({
    step: "resume-landing",
    target: l.branch,
    why: `its landing was cut off at the ${l.step ?? "unknown"} step${l.at ? ` (${l.at})` : ""}: ${toolCmd.prd} land --resume ${l.branch}, first`,
  }));

/** The merged slices gc may take, the sessions to carry on, and the down record once used. */
function afterwards(worktrees: Classed[], facts: Facts): Action[] {
  const managed = new Set(facts.managed ?? []);
  const merged = worktrees
    .filter((w) => w.class === "merged")
    .map((w) => ({
      step: "offer-gc",
      target: w.name,
      why: w.dirty ? `${w.why}; commit or discard its changes first` : w.why,
      ...(w.dirty ? { dirty: true } : {}),
    }));
  const open = recoveryOrder(worktrees.filter((w) => w.class === "prd" || w.class === "plan")).map((w) => ({
    step: "open-session",
    target: w.name,
    why: `session ${sessionName(w)}: tell it to carry on, or reopen it when none is live`,
    session: sessionName(w),
    ...(managed.has(sessionName(w)) ? { managed: true } : {}),
  }));
  const used = { step: "delete-down-record", target: facts.downRecordPath, why: "used once, then deleted" };
  return [...merged, ...open, ...(facts.downRecord ? [used] : [])];
}

/** The inventory's facts as its readers take them. */
function reported(
  facts: Facts,
  parts: {
    worktrees: Classed[];
    locks: Locks;
    landings: LandingFacts[];
    actions: Action[];
    dockerUp: boolean;
  },
) {
  const { actions, dockerUp } = parts;
  const dispatcherUp = facts.dispatcher?.running === true;
  return {
    worktrees: parts.worktrees.map((w) => ({
      name: w.name,
      class: w.class,
      why: w.why,
      branch: w.branch,
      dirty: !!w.dirty,
      stack: w.stack ?? null,
      containersUp: w.containersUp ?? 0,
      webPort: w.webPort ?? null,
      serverRunning: !!w.serverRunning,
      migrating: w.migrating ?? null,
    })),
    locks: parts.locks,
    docker: { running: dockerUp },
    testDb: { running: dockerUp && !!facts.testDb?.running },
    downRecord: facts.downRecord ?? null,
    dispatcher: {
      running: dispatcherUp,
      pid: dispatcherUp ? (facts.dispatcher?.pid ?? null) : null,
      reopen: actions.some((a) => a.step === "dispatch"),
      intent: facts.dispatchIntent ?? null,
    },
    recover: {
      running: facts.recover?.running === true,
      pid: facts.recover?.running ? (facts.recover.pid ?? null) : null,
    },
    disk: diskOf(facts),
    landings: parts.landings.map((l) => ({
      branch: l.branch,
      path: l.path ?? null,
      step: l.step ?? null,
      at: l.at ?? null,
    })),
  };
}

/**
 * The inventory: one entry per worktree, the locks split into stale and live,
 * the disk, warnings, and the ordered actions.
 */
export function inventory(facts: Facts) {
  const worktrees = (facts.worktrees ?? [])
    .map((w) => ({ ...w, ...classify(w) }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const locks = lockSplit(facts.locks ?? []);
  const dockerUp = facts.docker?.running ?? false;
  const recorded = !!facts.downRecord;
  const landings = (facts.landings ?? []).filter((l) => l.branch);

  const wanted = wantedUp(worktrees, facts.downRecord);
  const stacks = stacksUp(worktrees, wanted.stacks, {
    dockerUp,
    recorded,
    startable: facts.stackStart !== false,
  });
  const servers = serversUp(wanted.servers, recorded);
  const warnings = [
    ...readingWarnings(facts, { disk: diskOf(facts), takenOver: locks.takenOver, worktrees }),
    ...wanted.warnings,
    ...stacks.warnings,
    ...servers.warnings,
  ];
  const rank = (a: Action) => STEPS.indexOf(a.step);
  const actions = [
    ...engineAndLocks(dockerUp, locks.stale),
    ...testDatabase(facts, dockerUp),
    ...stacks.actions,
    ...servers.actions,
    ...dispatcherBack(facts, locks.stale),
    ...landingsToResume(landings),
    ...afterwards(worktrees, facts),
  ].sort((a, b) => rank(a) - rank(b)); // stable: keeps the order within a step

  return { ...reported(facts, { worktrees, locks, landings, actions, dockerUp }), warnings, actions };
}

/** One action as a line: "stack up t-2".  */
export const actionLine = (a: Action) => (a.target ? `${a.step} ${a.target}` : a.step);

/**
 * The inventory as text for `recover --dry-run`.
 */
export function formatInventory(inv: ReturnType<typeof inventory>) {
  const out = [];
  const rows = inv.worktrees.map((w) => [
    w.name,
    w.class,
    w.branch || "(detached)",
    w.dirty ? "dirty" : "clean",
    w.stack ? `${w.stack} (${w.containersUp} up)` : "none",
    w.webPort ? `:${w.webPort} ${w.serverRunning ? "running" : "stopped"}` : "-",
    w.why,
  ]);
  const head = ["NAME", "CLASS", "BRANCH", "STATE", "STACK", "SERVER", "WHY"];
  const widths = head.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)));
  const line = (r: string[]) =>
    r
      .map((c, i) => (i === r.length - 1 ? c : c.padEnd(widths[i])))
      .join("  ")
      .trimEnd();
  out.push(line(head));
  if (rows.length) for (const r of rows) out.push(line(r));
  else out.push("(no worktrees)");

  out.push("");
  out.push(`Docker: ${inv.docker.running ? "running" : "not running"}`);
  out.push(`shared test Postgres: ${inv.testDb.running ? "running" : "not running"}`);
  out.push(
    `disk: ${inv.disk.freeGb == null ? "unknown" : `${inv.disk.freeGb} GB free`} (line: ${inv.disk.minGb} GB)${inv.disk.low ? " · LOW" : ""}`,
  );
  out.push(`down record: ${inv.downRecord ? `from ${inv.downRecord.at ?? "an unknown time"}` : "none"}`);
  out.push(
    `dispatcher: ${inv.dispatcher.running ? `running (pid ${inv.dispatcher.pid})` : inv.dispatcher.reopen ? "not running (recover reopens it)" : "not running"}${inv.dispatcher.intent ? " · intent kept" : ""}`,
  );
  out.push(`recover: ${inv.recover?.running ? `running (pid ${inv.recover.pid})` : "not running"}`);

  const lockLine = (l: LockFacts) =>
    `  ${l.kind.padEnd(7)} ${l.path}${l.holder ? ` (${l.holder})` : ""}${l.why ? `: ${l.why}` : ""}`;
  if (inv.locks.stale.length) out.push("", "stale locks (cleared):", ...inv.locks.stale.map(lockLine));
  if (inv.locks.live.length) out.push("", "live locks (left alone):", ...inv.locks.live.map(lockLine));
  if (inv.landings.length)
    out.push(
      "",
      `cut-off landings (${toolCmd.prd} land --resume <branch>, first):`,
      ...inv.landings.map(
        (l) => `  ${l.branch}: at ${l.step ?? "an unknown step"}${l.path ? ` (${l.path})` : ""}`,
      ),
    );
  if (inv.warnings.length) out.push("", "warnings:", ...inv.warnings.map((w) => `  ${w}`));

  out.push("", "actions:");
  if (inv.actions.length)
    inv.actions.forEach((a, i) => out.push(`  ${String(i + 1).padStart(2)}. ${actionLine(a)}: ${a.why}`));
  else out.push("  (none)");
  return out.join("\n");
}
