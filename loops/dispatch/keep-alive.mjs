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
// A kind is live with a live record under its name (or one whose session.sh is still
// starting it: its start claim, which dispatch.mjs reads as live, RISA-1961), a record `rotating` within
// ROTATING_GRACE_MS, or a claude process with `--remote-control <kind>` (a
// session opened by hand that has no record, or lost it to a newer one; for
// backlog also a captain's name, captain.mjs, the main session's display name). An
// unreadable process list counts as live: two sessions under one Remote Control
// name would fight over the main checkout.
//
// A session that dies within QUICK_DEATH_MS of being opened is a quick death.
// The third gets a question ("open again" or "stop keeping it alive") with its
// own marker (KEEP_SESSION) and state entry, so it is never read as a reopen
// question. "Stop" holds until the dispatcher next starts. One the account swap ended
// (its entry's `swapped`, set by the swap step after the open) is no death: it reopens on the
// current account with its count as it was (RISA-2574).
//
// The repo's work switch (machine.mjs's workSwitch, the dispatcher's
// facts.work) off: no kind is opened, and the why says so. Session requests
// (sessions/session-requests.ts) read the same switch.
//
// Every checkout keeps its own backlog session standing: each project homed on this
// machine has one, whatever the other repos in the machine config (the on-demand
// front door of RISA-1169 is gone). A project homed elsewhere waits (dispatch.mjs's
// home gate, `unready`).
import { CAPTAINS, CAPTAIN_SESSION } from "../sessions/captain.mjs";
import { ROTATING_GRACE_MS } from "./dispatch-pick.mjs";
import { runs } from "../sessions/sessions.mjs";
import { CLAUDE } from "../config/host.mjs";
import { WORK_VAR, hubUrlOf, loadMachineConfig } from "../config/machine.mjs";

/**
 * The two-letter machine tag v0.1.3 and v0.1.4 put before a backlog or inbox Remote Control name
 * (`NA-inbox`). Nothing adds it now; the matchers still accept it so a session named then is kept
 * alive and found until it rotates. Drop it once no machine runs those releases.
 */
export const MACHINE_TAG = "[A-Z]{2}-";

/**
 * The persona a display name leads with (`Adm Ross · `, session-names.mjs, RISA-1039): the
 * matchers skip it to the session's own name. The old order put it after the project.
 */
export const PERSONA_TAG = "[A-Z][A-Za-z]*(?: [A-Z][A-Za-z]*)+ · ";

/** The kinds kept alive; each one's session is named after it. */
export const KEPT_KINDS = ["backlog", "inbox"];
/** The tender (queue-tender): kept beside them unless RISA_TENDER is `off`. */
export const TENDER_KIND = "tender";
/** The kinds this environment keeps alive: KEPT_KINDS, plus the tender unless RISA_TENDER is `off`. */
/**
 * The coordinator (agent-roles): kept beside them when a hub is configured (its notes are hub
 * rows only). Not in KEPT_KINDS, so the drain ends it at a usage limit like the tender.
 */
export const COORDINATOR_KIND = "coordinator";
/**
 * The kinds this environment keeps alive: KEPT_KINDS, plus the tender unless RISA_TENDER is `off`,
 * plus the coordinator when opts.hub (a hub URL is configured: live-backend.mjs hubEnv).
 */
export const keptKinds = (
  /** @type {Record<string, string | undefined>} */ env = process.env,
  /** @type {{ hub?: boolean }} */ { hub = false } = {},
) => [...KEPT_KINDS, ...(env.RISA_TENDER === "off" ? [] : [TENDER_KIND]), ...(hub ? [COORDINATOR_KIND] : [])];
/**
 * Whether a hub is configured, as live-backend.mjs hubEnv reads it: RISA_HUB_URL when set (empty:
 * none), else the machine config's `hub.url`; an unreadable machine config is none. For keptKinds.
 */
export function hubConfigured(/** @type {Record<string, string | undefined>} */ env = process.env) {
  let machine = null;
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
/** A tab just opened has this long to start before it counts as dead. */
export const START_GRACE_MS = 2 * 60_000;

/**
 * Why nothing opens with the work switch off (machine.mjs's workSwitch result), or null when it is on
 * or unknown.
 */
export const workOffWhy = (/** @type {{ on: boolean, why: string } | null | undefined} */ work) =>
  work && !work.on ? `the work switch is off (${work.why}; ${WORK_VAR}=1 turns it on for one process)` : null;

/**
 * @typedef {{ deaths?: number, openedAt?: number, asked?: { id: string }, stopped?: boolean,
 *   swapped?: number }} KeepEntry swapped: when the account swap ended it (drain-core.mjs swapActions)
 * @typedef {Record<string, KeepEntry>} KeepState
 * @typedef {{ name: string, live: boolean, rotating?: boolean, rotatingAt?: number | string | null,
 *   bye?: number | string | null }} KeepSession bye: when the session signed off with `risa bye` (its record's `bye`)
 * @typedef {{ kind: string, action: "open" | "ask" | "none", why: string, deaths?: number,
 *   reset?: boolean, text?: string, options?: string[] }} KeepDecision
 */

const asTime = (/** @type {number | string | null | undefined} */ t) =>
  typeof t === "number" ? t : typeof t === "string" ? Date.parse(t) : NaN;

/**
 * Whether a ps command line is a claude process under exactly this Remote
 * Control name (`backlog`, not `backlog-x` or `backlog - x`). A prompt that only
 * quotes the flag in backticks doesn't match. A name qualified with its project
 * (`Adm Morrow · backlog (risa)`, session-names.mjs) counts only for PROJECT, the
 * config's `name` session.sh qualifies it with (RISA-1230); one with no suffix, or
 * no PROJECT given, matches as before.
 */
export function hasRemoteControl(
  /** @type {string} */ args,
  /** @type {string} */ name,
  /** @type {string} */ claude = CLAUDE,
  /** @type {string | null | undefined} */ project = null,
) {
  if (!runs(args, claude)) return false;
  const word = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(
    `(?:^|\\s)--remote-control[ =](?:${PERSONA_TAG})?(?:${MACHINE_TAG})?${word}(?=\\s|$)(?!\\s+-\\s)`,
    "g",
  );
  for (const m of args.matchAll(re)) {
    const own = /^ \(([^()]+)\)/.exec(args.slice((m.index ?? 0) + m[0].length))?.[1];
    if (!project || own === undefined || own === project) return true;
  }
  return false;
}

/** The Remote Control names a kept kind's session may run under: its own, and for backlog each captain's. */
export const remoteNamesOf = (/** @type {string} */ kind) =>
  kind === CAPTAIN_SESSION ? [kind, ...CAPTAINS] : [kind];

/** What the keep-alive question's answer means: "open", "stop", or null (unclear). */
export function keepAnswerAction(/** @type {string | null | undefined} */ answer) {
  const a = String(answer ?? "")
    .trim()
    .toLowerCase();
  if (a === KEEP_OPTIONS[0] || /^(1|open|again|yes)\b/.test(a)) return "open";
  if (a === KEEP_OPTIONS[1] || /^(2|stop)\b/.test(a)) return "stop";
  return null;
}

/** The state with every "stop keeping it alive" dropped: a dispatcher start begins again. */
export function clearKeepStops(/** @type {KeepState | undefined} */ keep) {
  /** @type {KeepState} */
  const next = {};
  for (const [kind, entry] of Object.entries(keep ?? {})) if (!entry.stopped) next[kind] = entry;
  return next;
}

/**
 * One decision per kept kind.
 * @param {{ kinds?: string[], sessions?: KeepSession[], processes?: string[] | null, keep?: KeepState,
 *   paused?: boolean, off?: boolean, now: number, work?: { on: boolean, why: string } | null, claude?: string, unready?: Record<string, string>,
 *   project?: string | null }} facts PROJECT: the config's `name`, so another project's qualified session isn't this one's
 * @returns {KeepDecision[]}
 */
export function keepAliveDecision({
  kinds = keptKinds(),
  sessions = [],
  processes = null,
  keep = {},
  paused = false,
  off = false,
  now,
  claude = CLAUDE,
  unready = {},
  work = null,
  project = null,
}) {
  const workOff = workOffWhy(work);
  return kinds.map((kind) => {
    const none = (/** @type {string} */ why, reset = false) => ({
      kind,
      action: /** @type {const} */ ("none"),
      why,
      ...(reset ? { reset } : {}),
    });
    if (off) return none("RISA_KEEP_SESSIONS is off");
    if (workOff) return none(workOff);
    if (paused) return none("the dispatcher is paused");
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
    if (processes === null) return none("the process list can't be read");
    if (processes.some((args) => remoteNamesOf(kind).some((n) => hasRemoteControl(args, n, claude, project))))
      return none("live, opened by hand", recovered);
    if (e.asked) return none(`waits on ask ${e.asked.id}`);
    if (unready[kind]) return none(unready[kind]);
    const sinceOpen = e.openedAt === undefined ? Infinity : now - e.openedAt;
    if ((e.deaths ?? 0) < MAX_QUICK_DEATHS && sinceOpen < START_GRACE_MS) return none("just opened");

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
    if (/** @type {number} */ (deaths) >= MAX_QUICK_DEATHS)
      return {
        kind,
        action: /** @type {const} */ ("ask"),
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
      action: /** @type {const} */ ("open"),
      why,
      deaths,
    };
  });
}

/**
 * @typedef {{ paused: boolean, accountAt: string | number | null | undefined }} KeepOpenFacts
 *   paused: the dispatcher state's pause; accountAt: the account state file's `at` (account.mjs)
 */

/**
 * Why a keep-alive open the tick decided must not run, or null: the pause or the account state
 * changed after the tick read its facts (TICK), as read again just before the open (NOW). A
 * session opened then could open paused, or on the account a swap just left (RISA-2574). Pure.
 * @param {KeepOpenFacts} tick @param {KeepOpenFacts} now
 */
export function keepOpenStale(tick, now) {
  if (Boolean(now.paused) !== Boolean(tick.paused))
    return now.paused
      ? "the dispatcher was paused after this tick read its facts"
      : "the pause changed after this tick read its facts";
  if (String(now.accountAt ?? "") !== String(tick.accountAt ?? ""))
    return "the account state changed after this tick read its facts (a swap): a later tick opens it on the current account";
  return null;
}
