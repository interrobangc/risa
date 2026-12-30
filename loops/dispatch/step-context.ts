// The context follow-up as a step of the tick (cut from steps.ts, RISA-5075): it reads the sessions, their
// size records and the questions out, dispatch-context.ts decides, and the act goes through the step's door.
// Not while limited: a rotation, or its question's helper, opens a claude.
import { statSync } from "node:fs";
import { getAsk } from "../attention/door.ts";
import { LEAD_ROLE, briefProblem, contextDirOf, isLead, limitsFor, sizeRecord } from "../sessions/door.ts";
import { toolCmd } from "../config/config.ts";
import { CONTEXT_OPTIONS, CONTEXT_SESSION, commandUnder, contextDecision } from "./dispatch-context.ts";
import type { ContextAction, ContextEntry, RotationGates } from "./dispatch-context.ts";
import { positive, readState } from "./state.ts";
import { briefFileOf, sayAsked, stepDoor } from "./step-door.ts";
import type { StepDoor } from "./step-door.ts";
import type { Say, Step, StepFacts } from "./step.ts";

type ContextFacts = Parameters<typeof contextDecision>[0] & { entries: Record<string, ContextEntry> };

/** The limit the follow-up starts at, the hard one: the hook alone handles the soft one. */
const hardLimit = (env: NodeJS.ProcessEnv) => limitsFor("prd", { env }).hard ?? 225_000;

/** What the decision is made from. */
function readContext({ p, g, env, handed }: StepFacts, gates: RotationGates, say: Say): ContextFacts {
  const dir = contextDirOf(p.sessions);
  const limit = hardLimit(env);
  const entries = readState(p.state).context ?? {};
  // A builder is left out: it is never nudged, asked about or rotated for its size.
  const sized = g.records.filter((r) => r.record.builder !== true);
  const sessions = sized.map((r) => ({
    name: r.name,
    pid: r.record.pid ?? 0,
    kind: r.record.kind,
    role: r.record.role,
    topic: r.record.topic,
    managed: r.record.managed === true,
    live: r.live,
    rotating: r.record.rotating === true,
  }));
  const live = sessions.filter((s) => s.live);
  const asked = Object.values(entries).flatMap((e) => (e.askId ? [e.askId] : []));
  const sizes = Object.fromEntries(live.map((s) => [s.name, sizeRecord(dir, s.name, s.pid)]));
  // A lead that was nudged is rotated with no question.
  const nudged = (s: (typeof live)[number]) => isLead(s) && !!sizes[s.name]?.nudgeDeliveredAt;
  // The process table only when a rotation could follow; unreadable holds every rotation.
  const running = new Set<string>();
  if (asked.length || live.some(nudged)) {
    let table: ReturnType<typeof g.processes> | null = null;
    try {
      table = g.processes();
    } catch (e) {
      // held below
      say(`steps: the process list couldn't be read: ${e instanceof Error ? e.message : String(e)}`);
    }
    for (const s of live)
      if (!table || commandUnder(s.pid, table, handed.commandLineArgs)) running.add(s.name);
  }
  // A backlog session's brief, when it could be used: a bad one is no brief, never a failed rotation.
  const briefs: Record<string, number> = {};
  for (const s of live) {
    if (s.kind !== "backlog" || !(entries[s.name]?.askId || nudged(s))) continue;
    const file = briefFileOf(p.sessions, s.name);
    if (!briefProblem(file)) briefs[s.name] = statSync(file).mtimeMs;
  }
  return {
    sessions,
    sizes,
    entries,
    asks: Object.fromEntries(asked.map((id) => [id, getAsk(p.asks, id)])),
    running,
    briefs,
    paused: g.facts.paused,
    limit,
    // The inbox session has no hard limit of its own (RISA-1270): its follow-up starts at
    // the orchestrator's, as a backlog session's does.
    inboxLimit: limitsFor("inbox", { env }).hard ?? limit,
    leadLimit: limitsFor(LEAD_ROLE, { env }).hard ?? limit,
    waitMs: positive(env.RISA_CONTEXT_NUDGE_MIN, 15) * 60_000,
    now: g.facts.now,
    gates,
  };
}

type Facts = Pick<ContextFacts, "entries" | "limit" | "now"> & { dryRun: boolean };

/** Files A's question, then notes it and pushes it. */
function askOne(a: Extract<ContextAction, { type: "ask" }>, door: StepDoor, say: Say) {
  const asked = door.ask({
    topic: a.topic,
    text: a.text,
    session: CONTEXT_SESSION,
    options: CONTEXT_OPTIONS,
    recommend: a.recommend,
  });
  if ("failed" in asked) return say(`context: filing the question for ${a.session} failed: ${asked.failed}`);
  door.update((s) => {
    s.context = { ...s.context, [a.session]: { pid: a.pid, askId: asked.id } };
  });
  say(`context: ${a.session} asked (${asked.id})`);
  sayAsked(asked, door, say);
}

type Rotation = Extract<ContextAction, { type: "rotate" | "rotate-backlog" | "rotate-inbox" }>;

/** Rotates A's session; a refusal is said, and reported once. */
function rotateOne(a: Rotation, { entries, now }: Facts, door: StepDoor, say: Say, note: Note) {
  // A backlog or inbox session: `rotate --self` finds its caller by ancestry, so the tick
  // starts its rotate-into.sh, detached: it ends the session, then starts the fresh one.
  const refused =
    a.type === "rotate"
      ? door.rotate({ topic: a.topic, midWave: true, reason: "context" })
      : door.rotateInto({
          session: a.session,
          pid: a.pid,
          reason: "context",
          ...(a.type === "rotate-backlog" ? { brief: a.brief } : {}),
        });
  const reported = entries[a.session]?.reported === true;
  // A lead had no question, so no entry with its pid.
  note(a.session, {
    pid: a.pid,
    triedAt: now,
    gated: undefined,
    ...(refused === null ? {} : { reported: true }),
  });
  if (refused === null) return say(`context: ${a.session} rotating`);
  say(`context: rotating ${a.session} was refused: ${refused}`);
  if (!reported)
    door.report({
      topic: a.topic,
      text: `${a.session} is over the context limit, and its rotation was refused: ${refused}`,
      session: CONTEXT_SESSION,
    });
}

type Note = (session: string, fields: Partial<ContextEntry>) => void;

/** Applies ACTIONS in order through DOOR, or says what it would on a dry run. Returns whether it did anything. */
export function actOnContext(actions: ContextAction[], facts: Facts, door: StepDoor, say: Say): boolean {
  const { entries, limit, now, dryRun } = facts;
  const note: Note = (session, fields) =>
    door.update((s) => {
      s.context = { ...s.context, [session]: { ...s.context?.[session], ...fields } as ContextEntry };
    });
  let acted = false;
  for (const a of actions) {
    if (a.type === "hold") {
      say(
        `context: ${a.session} waits to rotate: a ${toolCmd.prd} or ${toolCmd.backlog} command is running under it`,
      );
      continue;
    }
    // The home is another machine's: no fresh session here; the line once per reason (RISA-1084).
    if (a.type === "gated") {
      const fresh = entries[a.session]?.gated !== a.why;
      if (dryRun || fresh) say(`context: ${a.session} isn't rotated here: ${a.why}`);
      if (dryRun || !fresh) continue;
      note(a.session, { pid: a.pid, gated: a.why });
      acted = true;
      continue;
    }
    if (dryRun) {
      if (a.type !== "answered") say(`context: would ${a.type} ${a.session}`);
      continue;
    }
    acted = true;
    if (a.type === "clear") {
      if (a.askId) door.settle(a.askId, now);
      door.update((s) => void delete s.context?.[a.session]);
      say(`context: ${a.session} cleared`);
    } else if (a.type === "nudge") {
      door.nudge({ session: a.session, pid: a.pid, limit, now });
      say(`context: ${a.session} nudged`);
    } else if (a.type === "answered") {
      note(a.session, { answer: a.answer });
      say(`context: ask ${a.askId} means ${a.answer} for ${a.session}`);
    } else if (a.type === "ask") askOne(a, door, say);
    else rotateOne(a, facts, door, say, note);
  }
  return acted;
}

/** Returns whether it did anything. `gates`: what stops a rotation on this machine (rotationGate). */
export const contextStep: Step<{ gates: RotationGates }> = {
  name: "context",
  runs: (mode) => !mode.limited && !mode.hubDown,
  fails: "said",
  step(facts, { gates }, say) {
    if (facts.env.RISA_CONTEXT_WATCH === "off") return false;
    const read = readContext(facts, gates, say);
    const { entries, limit, now } = read;
    const act = { entries, limit, now, dryRun: facts.mode.dryRun };
    return actOnContext(contextDecision(read), act, stepDoor(facts), say);
  },
};
