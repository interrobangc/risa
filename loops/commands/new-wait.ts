// new-wait.ts: what a start's wait for a slice slot (build's waitAtStart, build/slot-wait.ts) reads and does for
// commands/new.sh: each claim of a slot (scheduling/slice-budget.ts, the budget's reading its answer), the
// clock, the pause, and this start's file in the queue of the machine's waiting starts.
//
// The file is named for the script's own pid, as it always was: other starts (an older release's too) drop the
// file of a pid that is gone. The wait lives no longer than that script: once its pid is gone the wait ends
// where it stands, claiming no more, and what it left (the claim, the file) is the script's and the other
// starts' to clear, as when the script itself was ended in its wait.
import { spawn } from "node:child_process";
import { mkdirSync, readdirSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import type { StartWait } from "../build/door.ts";
import { slotWait } from "../build/door.ts";
import { say } from "./new-first.ts";
import type { Asked } from "./rm-read.ts";

const BUDGET = fileURLToPath(new URL("../scheduling/slice-budget.ts", import.meta.url));
const UNREAD = "couldn't read whether ";

const captured = (text: string) => text.replace(/\n+$/, "");

/** Whether PID is a live process this user may signal, as the shell's `kill -0` answered. */
export function alive(pid: string): boolean {
  if (!/^[0-9]+$/.test(pid)) return false;
  try {
    process.kill(Number(pid), 0);
    return true;
  } catch {
    // fallback: gone, or another user's, which the shell's kill refused the same way
    return false;
  }
}

/**
 * One claim of a slot for the slice: the budget's reading, then the slices whose merge git couldn't read (the
 * wait says those); the rest of what the claim said goes to stderr, and a claim that failed is said and reads
 * as unread.
 */
export function claim(a: Asked): Promise<string> {
  const { main = "", loops = "", topic = "", n = "", queue = "" } = a;
  const args = ["--main", main, "--claim", `${loops}/${topic}-${n}`, "--state", queue];
  return new Promise((done) => {
    const child = spawn("node", [BUDGET, ...args], { stdio: ["inherit", "pipe", "pipe"] });
    const got = { out: "", err: "" };
    child.stdout.setEncoding("utf8").on("data", (d: string) => (got.out += d));
    child.stderr.setEncoding("utf8").on("data", (d: string) => (got.err += d));
    const ended = (code: number) => {
      const lines = got.err.split("\n").filter((l, i, all) => l || i < all.length - 1);
      for (const l of lines.filter((l) => !l.startsWith(UNREAD))) writeSync(2, `${l}\n`);
      if (code !== 0)
        writeSync(
          2,
          `couldn't read the slice budget or claim a slot for ${topic}-${n} (scheduling/slice-budget.ts exited ${code}): starting without a claim\n`,
        );
      const unread = lines.filter((l) => l.startsWith(UNREAD));
      done(captured([captured(got.out) || "unread - - - -", ...unread].join("\n")));
    };
    child.on("error", () => ended(127));
    child.on("close", (code: number | null) => ended(code ?? 1));
  });
}

/** This start's file in QUEUE, for the script whose pid is PID: entered, placed and left. */
export function queueFile(queue: string, pid: string, slice: string) {
  let file = "";
  return {
    enter(t0: number) {
      try {
        mkdirSync(queue, { recursive: true });
        file = join(queue, `${String(t0).padStart(12, "0")}-${pid}`);
        writeFileSync(file, `${slice}\n`);
      } catch {
        // fallback: no queue to stand in; the wait goes on and names no place
        file = "";
      }
      return !!file;
    },
    place() {
      const isFile = (path: string) => statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;
      if (!file || !isFile(file)) return 0;
      const names = readdirSync(queue).filter((name: string) => isFile(join(queue, name)));
      const { place, gone } = slotWait().queuePlace(names, file.slice(queue.length + 1), alive);
      for (const name of gone) rmSync(join(queue, name), { force: true });
      return place;
    },
    leave: () => rmSync(file, { force: true }),
  };
}

/** The pause between two readings: SECS as given, which must be seconds. */
async function pause(secs: string) {
  if (!/^[0-9]+(\.[0-9]+)?$/.test(secs)) throw new Error(`RISA_LOAD_POLL=${secs}: not a number of seconds`);
  await sleep(Number(secs) * 1000);
}

/** The wait of the start ASKED names, for the script whose pid is --pid; what it said and how long it took. */
export async function startWait(a: Asked, env: NodeJS.ProcessEnv) {
  const { topic = "", n = "", queue = "", pid = "" } = a;
  const slice = `${topic}-${n}`;
  // The script ended in its wait: this ends too, at once, and claims nothing more.
  const watch = setInterval(() => alive(pid) || process.exit(0), 250);
  const wait: StartWait = {
    slice,
    limits: slotWait().startLimits(env),
    read: () => claim(a),
    now: () => Math.floor(Date.now() / 1000),
    sleep: pause,
    say,
    progress: (what) => void writeSync(2, `slice ${slice}: ${what}…\n`),
    ...queueFile(queue, pid, slice),
  };
  try {
    return await slotWait().waitAtStart(wait);
  } finally {
    clearInterval(watch);
  }
}
