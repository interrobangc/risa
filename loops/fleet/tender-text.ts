// What the state tender's log lines may hold: no hub password, and no token of a store's URL.

/** TEXT with every URL's user and password masked: a token may be either, and hold any sign but a space. */
export const scrub = (text: string) => String(text).replace(/([a-z][a-z0-9+.-]*:\/\/)\S*@/gi, "$1***@");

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
