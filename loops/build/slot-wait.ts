// The slice slot of a slice picked up again (`risa prompt slice <topic> <n> --continue`, RISA-2912): a
// start through commands/new.sh waits for one there, but an agent spawned again goes through its
// prompt alone. It claims a slot on the slice's worktree (scheduling/slice-budget.ts), and while the
// machine's slices fill the budget it waits, saying so on stderr, at most RISA_SLICE_WAIT seconds
// (1800), asking each RISA_LOAD_POLL (15); past that the prompt follows anyway. A slot taken is handed
// on, in the claim's own start, to hold until the agent is live (RISA-4573). RISA_SLICE_QUEUE is the
// claims' folder, commands/new.sh's. A signal ends the wait at once: it claims nothing while it waits.
//
// The wait of a start (commands/new.sh, through commands/new-front.ts wait) is waitAtStart: the same budget
// and limits, its own lines, a place in the queue of the machine's waiting starts, and a claim the start's
// script keeps or gives back. The two look alike and say different things: neither is the other's.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { sliceQueue } from "../scheduling/door.ts";
import { PromptRefusal } from "../sessions/door.ts";
import type { Env } from "../sessions/door.ts";

const BUDGET = fileURLToPath(new URL("../scheduling/slice-budget.ts", import.meta.url));

/** One claim: its output and how it ended, what it says on stderr passed on. */
const claim = (args: string[], env: Env) =>
  new Promise<{ out: string; code: number | null }>((done, fail) => {
    const child = spawn(process.execPath, [BUDGET, ...args], {
      env: env as NodeJS.ProcessEnv,
      stdio: ["ignore", "pipe", "inherit"],
    });
    let out = "";
    child.stdout.setEncoding("utf8").on("data", (d: string) => (out += d));
    child.on("error", fail);
    child.on("close", (code: number | null) => done({ out, code }));
  });

/** What waits: SLICE, its name in the lines; the WORKTREE the slot is for; the MAIN checkout it counts in; LOOPS, the project's own .loops. */
export type Waiting = { slice: string; worktree: string; main: string; loops: string };

/** Takes a slot for the slice, or waits for one. One that can't be asked for refuses. */
export async function waitForSlot({ slice, worktree, main, loops }: Waiting, env: Env): Promise<void> {
  if (!existsSync(BUDGET))
    throw new PromptRefusal(
      `slice ${slice}: --continue can't take a slice slot: ${BUDGET} is missing (reinstall Risa)`,
    );
  const queue = sliceQueue(env as NodeJS.ProcessEnv, loops);
  const max = /^\d+$/.test(env.RISA_SLICE_WAIT ?? "") ? Number(env.RISA_SLICE_WAIT) : 1800;
  const poll = (/^\d+(\.\d+)?$/.test(env.RISA_LOAD_POLL ?? "") ? Number(env.RISA_LOAD_POLL) : 15) * 1000;
  const start = Date.now();
  const waited = () => Math.floor((Date.now() - start) / 1000);
  const args = ["--main", main, "--claim", worktree, "--keep", worktree, "--state", queue];
  for (let first = true; ; first = false) {
    const { out, code } = await claim(args, env);
    if (code !== 0)
      throw new PromptRefusal(
        `slice ${slice}: --continue couldn't read the slice budget or claim a slot (scheduling/slice-budget.ts exited ${code})`,
      );
    const [state, count, budget, , live = ""] = out.trim().split(/\s+/);
    if (state !== "full") {
      if (!first)
        console.error(`slice ${slice}: a slice slot came free after ${waited()}s (${count} of ${budget})`);
      return;
    }
    if (first)
      console.error(
        `slice ${slice}: waiting up to ${max}s for a slice slot (${count} of ${budget} live, held by ${live.replaceAll(",", ", ")}; RISA_SLICE_WAIT) before the --continue prompt…`,
      );
    if (waited() >= max) {
      console.error(
        `slice ${slice}: gave up waiting for a slice slot after ${waited()}s (still ${count} of ${budget}): the prompt follows anyway`,
      );
      return;
    }
    await sleep(poll);
  }
}

/**
 * A start's limits: the longest wait and the seconds between two "still waiting" lines, each its default when
 * the variable isn't a number, and the pause between two readings as given (15 when unset or empty).
 */
export const startLimits = (env: Env): { max: number; every: number; poll: string } => ({
  max: /^[0-9]+$/.test(env.RISA_SLICE_WAIT ?? "") ? Number(env.RISA_SLICE_WAIT) : 1800,
  every: /^[1-9][0-9]*$/.test(env.RISA_SLICE_WAIT_EVERY ?? "") ? Number(env.RISA_SLICE_WAIT_EVERY) : 60,
  poll: env.RISA_LOAD_POLL || "15",
});

/**
 * A reading of the slice budget: its first line's five words (the state, the live count, the budget, the stale
 * slices and the live ones, each list by commas or "-"), and the lines after it, which name the slices whose
 * merge git couldn't read. A word the line lacks is "".
 */
export function startReading(text: string) {
  const at = text.indexOf("\n");
  const first = (at < 0 ? text : text.slice(0, at)).trim();
  const [, state = "", count = "", budget = "", stale = "", live = ""] =
    /^(\S*)[ \t]*(\S*)[ \t]*(\S*)[ \t]*(\S*)[ \t]*(.*)$/.exec(first) ?? [];
  return { state, count, budget, stale, live, unread: at < 0 ? "" : text.slice(at + 1) };
}

/**
 * A start's place among the machine's waiting starts, and the files of waiters that are gone. A waiter's file
 * is named `<its start's second, twelve digits>-<its pid>`; those before MINE count while their pid is alive.
 * @param names the files in the queue's folder
 */
export function queuePlace(names: string[], mine: string, alive: (pid: string) => boolean) {
  let place = 1;
  const gone: string[] = [];
  for (const name of names) {
    if (!name.includes("-") || !(name < mine)) continue;
    if (alive(name.slice(name.lastIndexOf("-") + 1))) place++;
    else gone.push(name);
  }
  return { place, gone };
}
