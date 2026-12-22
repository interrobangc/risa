// The slice slot of a slice picked up again (`risa prompt slice <topic> <n> --continue`, RISA-2912): a
// start through commands/new.sh waits for one there, but an agent spawned again goes through its
// prompt alone. It claims a slot on the slice's worktree (dispatch/slice-budget.ts), and while the
// machine's slices fill the budget it waits, saying so on stderr, at most RISA_SLICE_WAIT seconds
// (1800), asking each RISA_LOAD_POLL (15); past that the prompt follows anyway. A slot taken is handed
// on, in the claim's own start, to hold until the agent is live (RISA-4573). RISA_SLICE_QUEUE is the
// claims' folder, commands/new.sh's. A signal ends the wait at once: it claims nothing while it waits.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { machineConfigPath } from "../config/machine.ts";
import { PromptRefusal } from "../sessions/prompt-facts.ts";
import type { Env } from "../sessions/prompt-facts.ts";

const BUDGET = fileURLToPath(new URL("../dispatch/slice-budget.ts", import.meta.url));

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
  const queue =
    env.RISA_SLICE_QUEUE || join(dirname(machineConfigPath(env) ?? join(loops, "x")), ".slice-queue");
  const max = /^\d+$/.test(env.RISA_SLICE_WAIT ?? "") ? Number(env.RISA_SLICE_WAIT) : 1800;
  const poll = Number(env.RISA_LOAD_POLL || 15) * 1000;
  const start = Date.now();
  const waited = () => Math.floor((Date.now() - start) / 1000);
  const args = ["--main", main, "--claim", worktree, "--keep", worktree, "--state", queue];
  for (let first = true; ; first = false) {
    const { out, code } = await claim(args, env);
    if (code !== 0)
      throw new PromptRefusal(
        `slice ${slice}: --continue couldn't read the slice budget or claim a slot (dispatch/slice-budget.ts exited ${code})`,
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
