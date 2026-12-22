// A quiet run (RISA-4065): a timing run that wants a machine of its own. It marks itself before its
// take, which holds the others off (lease-admit.ts), and once it has its lease waits for the 1-minute
// load to fall to its bound, up to a ceiling, or until the load shows no way there (RISA-4614: a run
// waited 20 minutes at a load of 22 to 32 while two checks held leases, then ran at 32.19). Then it
// runs either way, told which. A timing pass once polled 3 h for a load of 4 that other loops' checks
// kept at 4.4 to 143.
import { minSecs } from "../shared/age.ts";
import { waitTurn } from "./core.ts";
import { loadOf, loadText } from "./lease-admit.ts";
import type { Env } from "./lease-files.ts";

/** A quiet run's limits: loads in hundredths, times in ms. */
export type Bounds = {
  /** the load it runs at */
  load: number;
  /** the load its hold on the others starts at */
  near: number;
  /** its ceiling, from its start */
  maxMs: number;
  /** the time between two looks at whether the load is on its way: by the default a 1-minute load has lost 95% of any work that ended */
  lookMs: number;
};

/** The bounds ENV sets, on CORES: by default a quarter of them, and twice that for the hold. */
export function quietBounds(env: Env, cores: number): Bounds {
  const load = loadOf(env.RISA_LEASE_QUIET_LOAD) || Math.max(100, cores * 25);
  const near = loadOf(env.RISA_LEASE_QUIET_NEAR) ?? 0;
  const secs = (value: string | undefined, otherwise: number) =>
    /^\d+$/.test(value ?? "") ? Number(value) * 1000 : otherwise * 1000;
  return {
    load,
    near: near >= load ? near : load * 2,
    maxMs: secs(env.RISA_LEASE_QUIET_MAX, 1200),
    lookMs: secs(env.RISA_LEASE_QUIET_LOOK, 180) || 180_000,
  };
}

/** What a quiet run starts at: the load ("unread" when it can't be), and whether that is within its bound. */
export type Quiet = { load: string; quiet: boolean };

/**
 * Waits for the load to fall to the bound, saying what it does. SINCE: the run's start, epoch ms.
 * HOLDERS names the other live leases, a line each; while its hold stands and one of them is left it
 * waits on, since that holder's end brings the load down.
 */
export async function quietWait({
  kind,
  bounds,
  cores,
  since,
  pollMs,
  readLoad,
  holders,
  sleep,
  now = Date.now,
  say = console.error,
}: {
  kind: string;
  bounds: Bounds;
  cores: number;
  since: number;
  pollMs: number;
  readLoad: () => number | null;
  holders: () => string[];
  sleep: (ms: number) => Promise<unknown>;
  now?: () => number;
  say?: (line: string) => void;
}): Promise<Quiet> {
  const [bound, ceiling] = [loadText(bounds.load), minSecs(Math.floor(bounds.maxMs / 1000))];
  const waited = (from: number) => minSecs(Math.floor((now() - from) / 1000));
  let load: number | null = null;
  let told = false;
  let from: { at: number; load: number } | null = null;

  /** Whether the load's fall since the last look, kept up to the ceiling, misses the bound with nothing left to bring it down. */
  const noWay = (at: number, seen: number): string | null => {
    if (!from) from = { at, load: seen };
    if (at - from.at < bounds.lookMs || at - since >= bounds.maxMs) return null;
    const was = from;
    from = { at, load: seen };
    if ((was.load - seen) * (since + bounds.maxMs - at) >= (seen - bounds.load) * (at - was.at)) return null;
    const left = holders();
    if (seen <= bounds.near && left.length) return null;
    return (
      `Quiet run: the 1-minute load went from ${loadText(was.load)} to ${loadText(seen)} in ${waited(was.at)}, ` +
      `no way to ${bound} before the ceiling (${ceiling}); ending the wait after ${waited(since)}, ` +
      `running at ${loadText(seen)}. Leases held: ${left.join("; ") || "none but its own"}.`
    );
  };

  const { end } = await waitTurn({
    attempt: () => {
      load = readLoad();
      if (load === null) {
        say("Quiet run: can't read the 1-minute load; running now.");
        return true;
      }
      if (load <= bounds.load) return true;
      if (!told)
        say(
          `Quiet run: waiting for the 1-minute load ${loadText(load)} to fall to ${bound} on ${cores} cores ` +
            `(up to ${ceiling} from the start), holding new ${kind} takes off while it is within ${loadText(bounds.near)}.`,
        );
      told = true;
      const why = noWay(now(), load);
      if (why) say(why);
      return why ? true : null;
    },
    pollMs,
    sleep,
    now,
    limitMs: bounds.maxMs - (now() - since),
  });
  const at = load === null ? "unread" : loadText(load);
  const quiet = load !== null && load <= bounds.load;
  if (quiet)
    say(`Quiet run: running at a 1-minute load of ${at}, within ${bound}${told ? `, after waiting ${waited(since)}` : ""}.`); // prettier-ignore
  else {
    if (end !== "turn")
      say(
        `Quiet run: past its ceiling (${ceiling}), running anyway at a 1-minute load of ${at}, over ${bound}.`,
      );
    say("This is NOT a quiet timing (RISA_QUIET=0): read its times as a busy machine's.");
  }
  return { load: at, quiet };
}
