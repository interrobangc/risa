// request-error.ts: a request's refusal, and how many backlog sessions may run at once: what a reader of
// requests needs without the requests themselves (the door loads session-requests.ts on a call).

/** A request that can't be made, read or changed: one line for whoever asked. */
export class RequestError extends Error {
  readonly requestRefused = true;
}

/** Whether E is a request's refusal, one from the door's second copy of this module under a test too. */
export const isRequestError = (e: unknown): e is RequestError => e instanceof Error && "requestRefused" in e;

export const DEFAULT_MAX_BACKLOG_SESSIONS = 4;
