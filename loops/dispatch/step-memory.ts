// What the dispatcher remembers between ticks, brought up to this tick's facts (RISA-5075): the heartbeat and
// what the facts recomputed, what the coordinator was told, and the counts of restarts and reopens.
import { existsSync } from "node:fs";
import { coordinatorTells, planRestartsKept } from "../scheduling/door.ts";
import { REOPEN_RESET_MS, nowOf } from "./cadence.ts";
import { setOnRun } from "./run.ts";
import { updateState } from "./state.ts";
import type { DispatchState } from "./state.ts";
import { stepDoor } from "./step-door.ts";
import type { StepDoor } from "./step-door.ts";
import type { Step, StepFacts } from "./step.ts";

type Gathered = StepFacts["g"];
type Update = Pick<StepDoor, "update">;
const differs = (a: unknown, b: unknown) => JSON.stringify(a) !== JSON.stringify(b);

/**
 * Until this tick ends, each command it waits on is a heartbeat (RISA-4618): the state's `busy`
 * names it and its limit while it runs, and its end moves `lastTickAt` on. Set only once the
 * facts are gathered, so a gather that keeps failing still reads as stuck.
 */
const beatRuns = ({ p, env }: Pick<StepFacts, "p" | "env">) =>
  setOnRun((busy) =>
    updateState(p.state, (s) => {
      const at = nowOf(env);
      if (busy) s.busy = { what: busy.what, at, until: at + busy.limitMs };
      else {
        delete s.busy;
        s.lastTickAt = at;
      }
    }),
  );

/**
 * The same for a command waited on before the facts are gathered (RISA-4750): `busy` while it runs, and its end
 * moves `lastTickAt` by the time it took, no further. Its minutes never read as a stuck tick, and a gather that
 * fails tick after tick still does.
 */
export const pauseRuns = ({ p, env }: Pick<StepFacts, "p" | "env">) => {
  let from = 0;
  setOnRun((busy) =>
    updateState(p.state, (s) => {
      const at = nowOf(env);
      if (busy) {
        from = at;
        s.busy = { what: busy.what, at, until: at + busy.limitMs };
        return;
      }
      delete s.busy;
      if (typeof s.lastTickAt === "number") s.lastTickAt += at - from;
    }),
  );
};

/** Keeps in the state what G recomputed: the stray folders still there, the standing memory, the self-ends. */
export function remember({ state, standing, selfEnds }: Gathered, door: Update, there = existsSync) {
  // A stray folder's logged refusal (RISA-2232) is forgotten once the folder is gone.
  if ((state.strayFolders ?? []).some((d) => !there(d)))
    door.update((s) => {
      s.strayFolders = (s.strayFolders ?? []).filter((d) => there(d));
      if (s.strayFolders.length === 0) delete s.strayFolders;
    });
  // The standing memory (RISA-1569): parked, kept or forgotten.
  if (differs(standing, state.standing ?? {})) door.update((s) => void (s.standing = standing));
  // The self-ended orchestrators' snapshots (RISA-3188).
  if (differs(selfEnds, state.selfEnds ?? {})) door.update((s) => void (s.selfEnds = selfEnds));
}

/**
 * The heartbeat (`status`'s last tick): every tick writes it, paused, limited or not; the stuck watch keeps
 * its own `stuck.lastTickAt`. With the hub down the gather wrote it (gather-tick.ts), and nothing is
 * remembered from facts read without the backlog.
 */
export const memoryStep: Step<object, void> = {
  name: "heartbeat",
  runs: ({ dryRun }) => !dryRun,
  fails: "throws",
  step(facts) {
    const { g, mode } = facts;
    if (mode.hubDown) return beatRuns(facts);
    const door = stepDoor(facts);
    if (g.state.hubDown) door.update((s) => void delete s.hubDown);
    door.update((s) => {
      s.lastTickAt = g.facts.now;
      s.cpu = g.brake.mark;
    });
    beatRuns(facts);
    remember(g, door);
  },
};

/** What the coordinator was TOLD kept in the state, and what is due told; WAS what the state held. */
export function tellDue(
  { told, due }: ReturnType<typeof coordinatorTells>,
  { was, now }: { was: DispatchState["coordinatorTold"]; now: number },
  door: Pick<StepDoor, "update" | "tellOnce">,
  say: (line: string) => void,
) {
  if (differs(told, was ?? {}))
    door.update((s) => {
      s.coordinatorTold = told;
      if (Object.keys(told).length === 0) delete s.coordinatorTold;
    });
  for (const t of due) {
    say(`${t.topic}: parked on a start the coordinator ordered`);
    door.tellOnce(t.key, t.text, now, say);
  }
}

/**
 * The coordinator's messages (RISA-2257): a key whose cause passed goes, and a start it ordered that is
 * parked on another topic's hot files is told to its mailbox once.
 */
export const toldStep: Step<object, void> = {
  name: "coordinator",
  runs: ({ dryRun, hubDown }) => !dryRun && !hubDown,
  fails: "throws",
  step(facts, _earlier, say) {
    const { facts: read, state } = facts.g;
    const was = state.coordinatorTold;
    tellDue(coordinatorTells(was, read), { was, now: read.now }, stepDoor(facts), say);
  },
};

/** The planners' restart counts that end: a topic's, once its row's draft clears (a finished plan). Pure. */
export const restartsOver = (counts: Record<string, number>, rows: Gathered["facts"]["rows"]) => {
  const kept = planRestartsKept(counts, rows);
  return Object.keys(counts).filter((t) => !(t in kept));
};

/**
 * The sessions whose reopen count ends: one live long enough has recovered, one without a worktree is stale.
 * A detached plan checkout's session is read from its folder's name (plan-<topic>). A failed start's count
 * (Claude's or Codex's) has no worktree (its start undid it): it stays (RISA-4035). Pure.
 */
export function reopensOver({ facts, records }: Pick<Gathered, "facts" | "records">): string[] {
  const here = new Set(
    facts.worktrees.map((w) => (w.detached ? w.name : w.branch.replace(/^(prd|plan)\/(.*)$/, "$1-$2"))),
  );
  return Object.keys(facts.reopens).filter((name) => {
    if (facts.codexFailed?.[name] !== undefined) return false;
    if (!here.has(name)) return true;
    const r = records.find((x) => x.name === name);
    return r?.live && facts.now - Date.parse(r.record.started ?? "") >= REOPEN_RESET_MS;
  });
}

/** The counts that end, dropped from the state and from this tick's facts: the pick reads them. */
export const countsStep: Step<object, void> = {
  name: "counts",
  runs: ({ dryRun, hubDown }) => !dryRun && !hubDown,
  fails: "throws",
  step(facts) {
    const door = stepDoor(facts);
    const read = facts.g.facts;
    const restarts = read.planRestarts ?? {};
    const done = restartsOver(restarts, read.rows);
    if (done.length) door.update((s) => done.forEach((t) => void delete s.planRestarts?.[t]));
    for (const t of done) delete restarts[t];
    const over = reopensOver(facts.g);
    if (over.length) door.update((s) => over.forEach((n) => void delete s.reopens?.[n]));
    for (const n of over) delete read.reopens[n];
  },
};
