// hub-notice.ts: the tests' one reader of the hub-down notice. A send with no hub reachable
// says so once on stderr (store/live-backend.ts viaHub's `down` line, kind `messages`), and so does its look for
// the machine that reads it (`seats`, `leads`, `claims`); a test strips that line, and anything left on stderr is a fault (RISA-3425).

/** STDERR without a send's hub-down notices. */
export const unnoticed = (stderr: string): string =>
  stderr.replace(/^fleet: the hub can't serve the (?:messages|seats|leads|claims) .*\n/gm, "");
