// The main checkout made whole before a ship runs from it (RISA-4851). The ship heads the landing
// line by then, so nothing new lands; but a landing leaves the line at its merge and only then
// brings the main checkout up to date, and one made on another machine reaches this checkout only
// by the dispatcher's next pickup. Either would rewrite the files under the ship's hooks.
//
//   settle({ config, project, main, cli, log, warn, … })  waits for each live landing on this machine to end (its
//     journal, dropped after its last step), but not one queued behind the ship (a resume that owes
//     a quarantine commit), which waits for the ship and moves nothing till then; at most SETTLE_MINUTES, then runs `risa dev-sync`, so a
//     later pickup finds nothing to move. A landing still running past the limit throws
//     QueueRefused, a journal that can't be read QueueDown. A dev-sync that refuses is a WARN line:
//     whatever stopped it stops the pickup too. LIST, QUEUED, SYNC, SLEEP and NOW are the tests'.
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import type { JournalRecord } from "./journal-files.ts";
import { JournalDown, journalOf, landingPids } from "./journal-store.ts";
import { QueueDown, QueueRefused, list as lineOf } from "./land-line.ts";
import { pidAlive } from "./line-hold.ts";

/** How long a ship waits for a merged landing's last steps. */
export const SETTLE_MINUTES = 30;
const POLL_MS = 2_000;

/** `risa dev-sync` in MAIN, by the front door CLI: whether it passed, and its last line. */
function devSync(main: string, cli: string) {
  const r = spawnSync(process.execPath, [cli, "dev-sync", "a ship"], { cwd: main, encoding: "utf8" });
  const said = `${r.stdout ?? ""}${r.stderr ?? ""}`.trim().split("\n").at(-1) ?? "";
  return { ok: r.status === 0, line: r.error?.message ?? said };
}

/** Wait out the landings under way here, then bring MAIN up to origin's trunk. */
export async function settle({
  config,
  project,
  main,
  cli,
  log,
  warn,
  list = () => journalOf({ config, root: join(main, ".loops") }).list(),
  queued = async () => (await lineOf({ project, config, live: true })).map((e) => e.branch),
  sync = () => devSync(main, cli),
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  now = Date.now,
}: {
  config: Record<string, any>;
  project: string;
  main: string;
  /** the front door's file, handed in: named here, every fixture that copies the door would copy it too */
  cli: string;
  log: (line: string) => void;
  warn: (line: string) => void;
  list?: () => JournalRecord[];
  queued?: () => Promise<unknown[]>;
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
    if (live.length) {
      const behind = await queued();
      live = live.filter((r) => !behind.includes(r.branch));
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
