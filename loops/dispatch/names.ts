// The names on the dispatcher's own asks that others look for. No imports but the shared names.
export { DISPATCH_SESSION } from "../shared/dispatch-names.ts";

/** The `session` of the stuck questions and reports: apart from the reopen and context ones. */
export const STUCK_SESSION = "dispatch-stuck";
/** The answers the question about an idle standing topic offers (RISA-1124): no mid-wave rotation. */
export const STUCK_IDLE_OPTIONS = ["close it out", "leave it"];
/** The one-shot helper that pushes the dispatcher's own asks. */
export const HELPER_SESSION = "dispatch-push";
/** The marker of the home's reports (home.ts). */
export const HOME_SESSION = "dispatch-home";
/** The marker of the report a lifted `--pause --until` files. */
export const HOLD_SESSION = "dispatch-hold";
