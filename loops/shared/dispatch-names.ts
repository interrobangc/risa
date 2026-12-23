// The `session` names of the dispatcher's own asks that both dispatch and scheduling compare: scheduling
// may not import dispatch. No imports.

/** The `session` of the asks the dispatcher files itself. */
export const DISPATCH_SESSION = "dispatch";
/** The `session` of the keep-alive's own question (keep-alive.ts): no topic's question, never a reopen one. */
export const KEEP_SESSION = "dispatch-keep";
