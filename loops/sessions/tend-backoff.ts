// tend-backoff: `tend --watch`'s backoff while the asks can't be listed (RISA-4335). One
// outage printed `tend: can't list the asks` about 60 times; now the first failure says so
// once, each try after waits twice as long as the last (from the poll, up to BACKOFF_MAX_MS),
// and the first success says `tend: hub back after N tries` and starts the poll again.
import { asksProjectOf, onHub } from "../attention/door.ts";

/**
 * The project whose asks channel wakes the watch: that of the asks folder DIR on the hub, null on files, and
 * null on a config that doesn't load (read each time round: it may break while the watch runs).
 */
export function channelProject(dir: string, env: Record<string, string | undefined>): string | null {
  try {
    return onHub(dir) ? asksProjectOf(dir, env) : null;
  } catch {
    // fallback: an unreadable config: poll as on files
    return null;
  }
}

/** The longest wait between tries while the asks can't be listed. */
export const BACKOFF_MAX_MS = 5 * 60_000;

/** Counts the failed tries in a row and says the outage once, and its end once. */
export function asksBackoff({
  say = (line: string) => console.error(line),
  maxMs = BACKOFF_MAX_MS,
}: { say?: (line: string) => void; maxMs?: number } = {}) {
  let tries = 0;
  return {
    get tries() {
      return tries;
    },
    failed(e: unknown) {
      if (tries++ === 0)
        say(`tend: can't list the asks, backing off until they can: ${(e as Error)?.message ?? e}`);
    },
    ok() {
      if (tries) say(`tend: hub back after ${tries} ${tries === 1 ? "try" : "tries"}`);
      tries = 0;
    },
    /** The wait before the next try: the poll, doubled per failed try, capped. */
    waitMs(poll: number) {
      return tries ? Math.min(poll * 2 ** tries, Math.max(maxMs, poll)) : poll;
    },
  };
}

/**
 * The watch's loop: wait (`wait(ms, backingOff)`), read (`check`, which gives the new keys
 * and the error listing the asks, if any), and return the keys on the first read with some.
 */
export async function watchLoop({
  poll,
  wait,
  check,
  backoff = asksBackoff(),
}: {
  poll: number;
  wait: (ms: number, backingOff: boolean) => Promise<unknown>;
  check: () => Promise<{ keys: string[]; asksError?: unknown }>;
  backoff?: ReturnType<typeof asksBackoff>;
}) {
  for (;;) {
    await wait(backoff.waitMs(poll), backoff.tries > 0);
    const { keys, asksError } = await check();
    if (asksError) backoff.failed(asksError);
    else backoff.ok();
    if (keys.length) return keys;
  }
}
