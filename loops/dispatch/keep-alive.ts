// The dispatcher's keep-alive: one session of each kept kind (`backlog`, `inbox`,
// and `tender` unless RISA_TENDER is `off`; `coordinator` with a hub configured: keptKinds)
// stays open, outside the PRD slots. Pure: the facts in, one decision per kind out;
// dispatch.mjs gathers and acts.
//
// A kind with a reason in `unready` isn't opened: the inbox session's bare
// directory before Claude Code has been told once, by hand, to trust it (its
// "trust this folder?" prompt defaults to "No, exit", so an unattended open
// would stop there). dispatch.mjs reads that from Claude Code's own files,
// never writing them.
//
// A kind is live with a live record under its name (liveness.ts liveState: a background
// session the daemon lists, whatever its process's args; or one whose session.sh is still
// starting it: its start claim, which dispatch.mjs reads as live, RISA-1961), or a record
// `rotating` within ROTATING_GRACE_MS. A record whose liveness can't be read (a failed ps or
// daemon read) counts as live: two sessions under one Remote Control name would fight over
// the main checkout. A second start under one name is refused by the record: a live one opens
// nothing, and session.sh --alone refuses a start while it lives (offload-runner-0).
//
// A session that dies within QUICK_DEATH_MS of being opened is a quick death.
// The third gets a question ("open again" or "stop keeping it alive") with its
// own marker (KEEP_SESSION) and state entry, so it is never read as a reopen
// question. "Stop" holds until the dispatcher next starts. One the account swap ended
// (its entry's `swapped`, set by the swap step after the open) is no death: it reopens on the
// current account with its count as it was (RISA-2574).
//
// The repo's work switch (machine.ts's workSwitch, the dispatcher's
// facts.work) off: no kind is opened, and the why says so. Session requests
// (sessions/request-decision.ts) read the same switch.
//
// Every checkout keeps its own backlog session standing: each project homed on this
// machine has one, whatever the other repos in the machine config (the on-demand
// front door of RISA-1169 is gone). A project homed elsewhere waits (dispatch.mjs's
// home gate, `unready`).
import { ROTATING_GRACE_MS } from "../sessions/door.ts";
import { WORK_VAR, hubUrlOf, loadMachineConfig } from "../config/machine.ts";
import type { Machine } from "../config/machine.ts";
import { COORDINATOR_KIND, KEPT_KINDS, TENDER_KIND } from "../shared/dispatch-names.ts";

/**
 * The kinds this environment keeps alive: KEPT_KINDS, plus the tender unless RISA_TENDER is `off`,
 * plus the coordinator when opts.hub (a hub URL is configured: live-backend.ts hubEnv).
 */
export const keptKinds = (
  env: Record<string, string | undefined> = process.env,
  { hub = false }: { hub?: boolean } = {},
) => [...KEPT_KINDS, ...(env.RISA_TENDER === "off" ? [] : [TENDER_KIND]), ...(hub ? [COORDINATOR_KIND] : [])];
/**
 * Whether a hub is configured, as live-backend.ts hubEnv reads it: RISA_HUB_URL when set (empty:
 * none), else the machine config's `hub.url`; an unreadable machine config is none. For keptKinds.
 */
export function hubConfigured(env: Record<string, string | undefined> = process.env) {
  let machine: Machine | null = null;
  try {
    if (env.RISA_HUB_URL === undefined) machine = loadMachineConfig({ env });
  } catch {
    /* none */
  }
  return Boolean(hubUrlOf(machine, env));
}
/** The answers the keep-alive question offers. */
export const KEEP_OPTIONS = ["open again", "stop keeping it alive"];
/** This many quick deaths in a row get the question instead of another open. */
export const MAX_QUICK_DEATHS = 3;
/** A session that dies this soon after opening died quickly; one that outlives it resets the count. */
export const QUICK_DEATH_MS = 30 * 60_000;
/** A session just opened has this long to start before it counts as dead. */
export const START_GRACE_MS = 2 * 60_000;

/**
 * Why nothing opens with the work switch off (machine.ts's workSwitch result), or null when it is on
 * or unknown.
 */
export const workOffWhy = (work: { on: boolean; why: string } | null | undefined) =>
  work && !work.on ? `the work switch is off (${work.why}; ${WORK_VAR}=1 turns it on for one process)` : null;

export type KeepEntry = {
  deaths?: number;
  openedAt?: number;
  asked?: { id: string };
  stopped?: boolean;
  /** When the account swap ended it (scheduling's swapActions). */
  swapped?: number;
};
export type KeepState = Record<string, KeepEntry>;
export type KeepSession = {
  name: string;
  live: boolean;
  /** Its liveness can't be read (a failed ps or daemon read): read as live. */
  unknown?: boolean;
  rotating?: boolean;
  rotatingAt?: number | string | null;
  /** When the session signed off with `risa bye` (its record's `bye`). */
  bye?: number | string | null;
};
export type KeepDecision = {
  kind: string;
  action: "open" | "ask" | "none";
  why: string;
  deaths?: number;
  reset?: boolean;
  text?: string;
  options?: string[];
};

const asTime = (t: number | string | null | undefined) =>
  typeof t === "number" ? t : typeof t === "string" ? Date.parse(t) : NaN;

/** What the keep-alive question's answer means: "open", "stop", or null (unclear). */
export function keepAnswerAction(answer: string | null | undefined) {
  const a = String(answer ?? "")
    .trim()
    .toLowerCase();
  if (a === KEEP_OPTIONS[0] || /^(1|open|again|yes)\b/.test(a)) return "open";
  if (a === KEEP_OPTIONS[1] || /^(2|stop)\b/.test(a)) return "stop";
  return null;
}

/** The state with every "stop keeping it alive" dropped: a dispatcher start begins again. */
export function clearKeepStops(keep: KeepState | undefined) {
  const next: KeepState = {};
  for (const [kind, entry] of Object.entries(keep ?? {})) if (!entry.stopped) next[kind] = entry;
  return next;
}

/** What the end of KIND's session since its last open means, SINCEOPEN ms ago: a question, or another open. */
function onEnd(kind: string, e: KeepEntry, s: KeepSession | undefined, sinceOpen: number): KeepDecision {
  // A sign-off with `risa bye` since the last open is a clean end, not a death, and ends the run (RISA-1494).
  const byeAt = asTime(s?.bye);
  const signedOff = !Number.isNaN(byeAt) && byeAt >= (e.openedAt ?? -Infinity);
  // Ended by the account swap since the last open: no death, the count left as it was (RISA-2574).
  const swapped = typeof e.swapped === "number" && e.swapped >= (e.openedAt ?? -Infinity);
  const deaths =
    (e.deaths ?? 0) >= MAX_QUICK_DEATHS
      ? e.deaths
      : signedOff
        ? 0
        : swapped
          ? (e.deaths ?? 0)
          : sinceOpen < QUICK_DEATH_MS
            ? (e.deaths ?? 0) + 1
            : 0;
  if ((deaths as number) >= MAX_QUICK_DEATHS)
    return {
      kind,
      action: "ask" as const,
      why: `${kind} died ${MAX_QUICK_DEATHS} times soon after opening`,
      deaths,
      text: `The ${kind} session died ${MAX_QUICK_DEATHS} times within ${QUICK_DEATH_MS / 60_000} minutes of opening. Open it again, or stop keeping it alive until the dispatcher next starts?`,
      options: KEEP_OPTIONS,
    };
  const why = swapped
    ? `${kind} was ended by the account swap`
    : deaths
      ? `${kind} died soon after opening (${deaths} of ${MAX_QUICK_DEATHS})`
      : signedOff
        ? `${kind} signed off (risa bye)`
        : `no live ${kind} session`;
  return {
    kind,
    action: "open" as const,
    why,
    deaths,
  };
}

/** One decision per kept kind. */
export function keepAliveDecision({
  kinds = keptKinds(),
  sessions = [],
  keep = {},
  held = null,
  off = false,
  now,
  unready = {},
  work = null,
}: {
  kinds?: string[];
  sessions?: KeepSession[];
  keep?: KeepState;
  held?: string | null;
  off?: boolean;
  now: number;
  work?: { on: boolean; why: string } | null;
  unready?: Record<string, string>;
}): KeepDecision[] {
  const workOff = workOffWhy(work);
  return kinds.map((kind) => {
    const none = (why: string, reset = false) => ({
      kind,
      action: "none" as const,
      why,
      ...(reset ? { reset } : {}),
    });
    if (off) return none("RISA_KEEP_SESSIONS is off");
    if (workOff) return none(workOff);
    if (held) return none(held);
    const e = keep[kind] ?? {};
    if (e.stopped) return none("stopped until the dispatcher next starts");

    // A session that has outlived the quick window clears the count.
    const recovered = (e.deaths ?? 0) > 0 && !e.asked && now - (e.openedAt ?? now) >= QUICK_DEATH_MS;
    const s = sessions.find((x) => x.name === kind);
    if (s?.live) return none("live", recovered);
    if (s?.rotating) {
      const at = asTime(s.rotatingAt);
      if (Number.isNaN(at) || now - at < ROTATING_GRACE_MS) return none("being rotated");
    }
    if (s?.unknown) return none("its record's liveness can't be read");
    if (e.asked) return none(`waits on ask ${e.asked.id}`);
    if (unready[kind]) return none(unready[kind]);
    const sinceOpen = e.openedAt === undefined ? Infinity : now - e.openedAt;
    if ((e.deaths ?? 0) < MAX_QUICK_DEATHS && sinceOpen < START_GRACE_MS) return none("just opened");

    return onEnd(kind, e, s, sinceOpen);
  });
}

export type KeepOpenFacts = {
  /** The account state file's `at`. */
  accountAt: string | number | null | undefined;
};

/**
 * Why a keep-alive open the tick decided must not run, or null: the account state changed after
 * the tick read its facts (TICK), as read again just before the open (NOW). A session opened then
 * could open on the account a swap just left (RISA-2574). A pause doesn't stop it (RISA-2867). Pure.
 */
export function keepOpenStale(tick: KeepOpenFacts, now: KeepOpenFacts) {
  if (String(now.accountAt ?? "") !== String(tick.accountAt ?? ""))
    return "the account state changed after this tick read its facts (a swap): a later tick opens it on the current account";
  return null;
}

/** What keeps a kept session that is down from opening here, and when it opens again. */
export const DOWN_CAUSES = {
  off: "It opens once the dispatcher is started again without it.",
  usage: "It opens by itself once the usage has room again.",
  login: "It opens by itself once that account is logged in.",
};
export type DownCause = keyof typeof DOWN_CAUSES;

/**
 * How one kept session stands: `held`, down with nothing here able to open it; `down`, and free to be opened, or
 * just opened and not up yet; `unread`, its liveness can't be told; `over`, live, or not for this machine to open
 * (kept elsewhere, stopped, waiting on its own question).
 */
export type KeptStand =
  { stand: "held"; cause: DownCause; why: string } | { stand: "down" | "unread" | "over" };

/**
 * How each kept session stands (RISA-5515), in FACTS as keepAliveDecision takes them, its `unready` without the
 * logins': LOGINHELD says why KIND's account is out, or null. Pure.
 */
export function keptStands(
  facts: Parameters<typeof keepAliveDecision>[0],
  loginHeld: (kind: string) => string | null,
): Record<string, KeptStand> {
  const { sessions = [], keep = {}, off, held } = facts;
  // Asked as if nothing held it and it wasn't just opened: what then opens, or asks, is down.
  const asked = Object.fromEntries(
    Object.entries(keep).map(([kind, { openedAt: _at, ...entry }]) => [kind, entry]),
  );
  const standOf = (kind: string, action: KeepDecision["action"]): KeptStand => {
    if (sessions.some((s) => s.name === kind && s.unknown)) return { stand: "unread" };
    if (action === "none") return { stand: "over" };
    if (off)
      return {
        stand: "held",
        cause: "off",
        why: "RISA_KEEP_SESSIONS is off in the dispatcher's environment",
      };
    if (held) return { stand: "held", cause: "usage", why: held };
    const login = loginHeld(kind);
    return login ? { stand: "held", cause: "login", why: login } : { stand: "down" };
  };
  const decisions = keepAliveDecision({ ...facts, keep: asked, off: false, held: null });
  return Object.fromEntries(decisions.map(({ kind, action }) => [kind, standOf(kind, action)]));
}
