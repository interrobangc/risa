// The names both dispatch and scheduling compare, the `session` of the dispatcher's own asks and the kinds
// it keeps alive: scheduling may not import dispatch. No imports.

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
