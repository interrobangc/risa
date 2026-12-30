// The names both dispatch and scheduling compare, the `session` of the dispatcher's own asks and the kinds
// it keeps alive, which sessions asks too: neither may import dispatch. No imports.

/** The `session` of the asks the dispatcher files itself. */
export const DISPATCH_SESSION = "dispatch";
/** The `session` of the keep-alive's own question (keep-alive.ts): no topic's question, never a reopen one. */
export const KEEP_SESSION = "dispatch-keep";

/** The kinds kept alive; each one's session is named after it. */
export const KEPT_KINDS = ["backlog", "inbox"];
/** The tender (queue-tender): kept beside them unless RISA_TENDER is `off`. */
export const TENDER_KIND = "tender";
/**
 * The coordinator (agent-roles): kept beside them when a hub is configured (its notes are hub
 * rows only). Not in KEPT_KINDS, so the drain ends it at a usage limit like the tender.
 */
export const COORDINATOR_KIND = "coordinator";

type Env = Record<string, string | undefined>;
/** Whether the dispatcher keeps any session alive: RISA_KEEP_SESSIONS isn't `off`. */
export const sessionsKept = (env: Env): boolean => env.RISA_KEEP_SESSIONS !== "off";
/**
 * The kinds this environment keeps alive: KEPT_KINDS, plus the tender unless RISA_TENDER is `off`,
 * plus the coordinator when opts.hub (a hub URL is configured), less the backlog when opts.shared (the project
 * shares the main backlog chat: a live one of its own is left to its user, and none is opened).
 */
export const keptKinds = (
  env: Env = process.env,
  { hub = false, shared = false }: { hub?: boolean; shared?: boolean } = {},
): string[] => [
  ...KEPT_KINDS.filter((kind) => !(shared && kind === "backlog")),
  ...(env.RISA_TENDER === "off" ? [] : [TENDER_KIND]),
  ...(hub ? [COORDINATOR_KIND] : []),
];
/** Whether a project here has a coordinator set up: its dispatcher keeps one. HUB: whether a hub is configured. */
export const coordinatorKept = (env: Env, hub: boolean): boolean =>
  sessionsKept(env) && keptKinds(env, { hub }).includes(COORDINATOR_KIND);
