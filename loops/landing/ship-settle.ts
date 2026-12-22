// The main checkout made whole before a ship runs from it (RISA-4851). The ship heads the landing
// line by then, so nothing new lands; but a landing leaves the line at its merge and only then
// brings the main checkout up to date, and one made on another machine reaches this checkout only
// by the dispatcher's next pickup. Either would rewrite the files under the ship's hooks.
//
//   settle({ config, main, log, warn, … })  waits for each live landing on this machine to end (its
//     journal, dropped after its last step), at most SETTLE_MINUTES, then runs `risa dev-sync`, so a
//     later pickup finds nothing to move. A landing still running past the limit throws
//     QueueRefused, a journal that can't be read QueueDown. A dev-sync that refuses is a WARN line:
//     whatever stopped it stops the pickup too. LIST, SYNC, SLEEP and NOW are the tests'.
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { JournalRecord } from "./journal-files.ts";
import { JournalDown, journalOf, landingPids } from "./journal-store.ts";
import { QueueDown, QueueRefused } from "./land-line.ts";
import { pidAlive } from "./line-hold.ts";

/** How long a ship waits for a merged landing's last steps. */
export const SETTLE_MINUTES = 30;
const POLL_MS = 2_000;

const CLI = fileURLToPath(new URL("../commands/cli.ts", import.meta.url));

/** `risa dev-sync` in MAIN: whether it passed, and its last line. */
function devSync(main: string) {
  const r = spawnSync(process.execPath, [CLI, "dev-sync", "a ship"], { cwd: main, encoding: "utf8" });
  const said = `${r.stdout ?? ""}${r.stderr ?? ""}`.trim().split("\n").at(-1) ?? "";
  return { ok: r.status === 0, line: r.error?.message ?? said };
}

/** Wait out the landings under way here, then bring MAIN up to origin's trunk. */
export async function settle({
  config,
  main,
  log,
  warn,
  list = () => journalOf({ config, root: join(main, ".loops") }).list(),
  sync = () => devSync(main),
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  now = Date.now,
}: {
  config: Record<string, any>;
  main: string;
  log: (line: string) => void;
  warn: (line: string) => void;
  list?: () => JournalRecord[];
  sync?: () => { ok: boolean; line: string };
  sleep?: (ms: number) => Promise<unknown>;
  now?: () => number;
}) {
  const until = now() + SETTLE_MINUTES * 60_000;
  let said = false;
  for (;;) {
    let live: JournalRecord[];
    try {
      live = list().filter((r) => [...landingPids([r])].some(pidAlive));
    } catch (e) {
      if (e instanceof JournalDown) throw new QueueDown(e.message, { cause: e });
      throw e;
    }
    if (!live.length) break;
    const names = live.map((r) => r.branch ?? "?").join(", ");
    if (now() >= until)
      throw new QueueRefused(`the landing of ${names} is still finishing after ${SETTLE_MINUTES} min`);
    if (!said) log(`ship: waiting for the landing of ${names} to finish in the main checkout`);
    said = true;
    await sleep(POLL_MS);
  }
  const r = sync();
  if (r.ok) log(r.line);
  else warn(`ship: the main checkout couldn't be brought up to date, the ship goes on: ${r.line}`);
}
