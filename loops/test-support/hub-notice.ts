// hub-notice.ts: the tests' one reader of the hub-down notice. A send with no hub reachable
// says so once on stderr (store/live-backend.mjs viaHub's `down` line, kind `messages`);
// a test strips that line, and anything left on stderr is a fault (RISA-3425).

/** STDERR without the messages hub-down notice. */
export const unnoticed = (stderr: string): string =>
  stderr.replace(/^fleet: the hub can't serve the messages .*\n/m, "");
