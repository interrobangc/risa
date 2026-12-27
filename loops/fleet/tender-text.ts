// What the state tender's log lines may hold: no hub password, and no token of a store's URL.

/**
 * TEXT with what every URL holds before its `@` masked, whatever signs but a space are in it: a store's token may be
 * its user as well as its password. A hub URL keeps its user, to tell which of two hub logins failed.
 */
export const scrub = (text: string) =>
  String(text).replace(/([a-z][a-z0-9+.-]*:\/\/)(\S*)@/gi, (_, lead: string, who: string) => {
    const user = /^postgres/i.test(lead) ? /^[^:]*:/.exec(who)?.[0] : null;
    return `${lead}${user ?? ""}***@`;
  });

/** Tells LOG of a round's LINES, scrubbed, each when the round before didn't have it: one changing fault repeats no other's. */
export function toldOnce(log: (line: string) => void): (lines: string[]) => void {
  let before = new Set<string>();
  return (lines) => {
    const said = new Set(lines.map(scrub));
    for (const line of said) if (!before.has(line)) log(line);
    before = said;
  };
}

/** An error's message for the log, every URL in it redacted: a driver's may name one whole. */
export const message = (e: unknown) => scrub(e instanceof Error ? e.message : String(e));
