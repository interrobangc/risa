// Whether a failed `codex exec` says that Codex itself is out: logged out, or its allowance or
// credits used up. Its own last words alone are read, the `ERROR:` lines it ends with (0.177.4, seen
// against a stub API): the run's transcript comes before them on the same stream, and may quote any of this.

import type { TurnError } from "./rpc.ts";

/** How many of the last lines that say something are Codex's own: it says its error twice. */
const LAST = 4;
const OWN = /^error: (.+)$/i;

const LOGGED_OUT =
  /^not logged in\b|^unexpected status 401\b|access token could not be refreshed|session could not be refreshed|sign in again/i;
// A throttled run ("exceeded retry limit, last status: 429") and a busy service are no outage: they pass.
const SPENT =
  /hit your (?:usage limit|spend cap)\b|^quota exceeded\b|^to use codex with your chatgpt plan, upgrade|reached its spend limit|out of credits/i;

/** Whether a turn's ERROR says that its login was refused: by Codex's own word for it, an HTTP 401, or its message. Pure. */
export function loginRefused({ codexErrorInfo: info, message }: TurnError): boolean {
  if (info === "unauthorized") return true;
  if (info && typeof info === "object" && Object.values(info).some((v) => v?.httpStatusCode === 401))
    return true;
  return LOGGED_OUT.test(message ?? "");
}

/** Why Codex is out, by what a failed run SAID; null: it failed for another reason. Pure. */
export function codexOutage(said: string): string | null {
  const lines = said
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(-LAST);
  for (const line of lines.reverse()) {
    const own = OWN.exec(line)?.[1];
    if (!own) continue;
    if (LOGGED_OUT.test(own)) return `Codex is logged out (${own})`;
    if (SPENT.test(own)) return `Codex has used up its allowance or credits (${own})`;
  }
  return null;
}
