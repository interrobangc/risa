// A failed check whose tests timed out says whether the machine's browser timers are slow now
// (RISA-6296): else a fault of the machine looks like one in the branch. It measures the project's own
// headless Chromium, since Node's timers don't show it: on 2026-12-31 a quiet Mac (load 2.5) whose
// display was off took 3.9 s for 60 frames and 3.5 s for 200 timeouts of 0 ms, both about 1 s
// elsewhere, while 100 Node timers of 1 ms took their usual 0.13 s.
//
// CLI: node browser-timers.ts --out <the check's output> --top <its checkout>   check-run.sh runs it
//     after a failed check. It prints one line when the timers are slow, or when they couldn't be
//     measured; nothing when they are fine, no test timed out or the checkout's root has no Playwright.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { isMain } from "../shared/is-main.mjs";
import { PAST_LIMIT } from "../tooling-run.ts";

/** Milliseconds for 60 animation frames, and for 200 timeouts of 0 ms one after another. */
export type Timers = { frames: number; timeouts: number };

/** What both take where nothing slows them: 60 frames a second, and Chromium's 4 ms at least a nested timeout. */
const USUAL: Timers = { frames: 1000, timeouts: 1000 };
/** Slow from twice the usual: a busy machine whose timers were fine stayed within a tenth of it. */
const SLOW = 2;
/** The longest the whole measure may take, its browser's start included. */
const LIMIT_MS = 30_000;

/** Vitest's words for a test or a hook past its limit, and Playwright's for a step and for a test. */
const TIMED_OUT = new RegExp(`\\b(?:${PAST_LIMIT.source}|(?:Timeout|Test timeout of) \\d+ ?ms exceeded)`);

/** Whether a test's time limit is among OUT's failures. */
export const anyTimedOut = (out: string): boolean => TIMED_OUT.test(out);

/** The line for timers T, or null when they are fine. */
export function sayTimers({ frames, timeouts }: Timers): string | null {
  if (frames < SLOW * USUAL.frames && timeouts < SLOW * USUAL.timeouts) return null;
  const ms = (n: number) => `${Math.round(n)} ms`;
  return (
    `This machine's browser timers are slow now, so browser tests may time out whatever the branch changes: ` +
    `60 frames took ${ms(frames)} and 200 timeouts ${ms(timeouts)}, about ${ms(USUAL.frames)} each as a rule. ` +
    `A Mac whose display is off can do this: wake it, then run the timed-out files alone.`
  );
}

type Browser = {
  newPage(): Promise<{ evaluate(js: string): Promise<Timers> }>;
  close(): Promise<void>;
};
type Playwright = { chromium: { launch(): Promise<Browser> } };

/** The Playwright the checkout TOP installs at its root, or null: one that a workspace's package alone has isn't looked for. */
function playwrightOf(top: string): Playwright | null {
  const need = createRequire(join(top, "package.json"));
  for (const name of ["playwright", "@playwright/test", "playwright-core"]) {
    let path: string;
    try {
      path = need.resolve(name);
    } catch {
      // fallback: this one isn't installed, so the next name is tried
      continue;
    }
    return need(path) as Playwright;
  }
  return null;
}

// Run in the page: a string, as its names are the browser's.
const MEASURE = `(async () => {
  const time = async (n, next) => {
    const from = performance.now();
    for (let i = 0; i < n; i++) await new Promise(next);
    return performance.now() - from;
  };
  const frames = await time(60, (done) => requestAnimationFrame(done));
  return { frames, timeouts: await time(200, (done) => setTimeout(done, 0)) };
})()`;

async function measure(playwright: Playwright): Promise<Timers> {
  const browser = await playwright.chromium.launch();
  try {
    return await (await browser.newPage()).evaluate(MEASURE);
  } finally {
    await browser.close();
  }
}

if (isMain(import.meta.url)) {
  const args = process.argv.slice(2);
  const opt = (name: string) => args[args.indexOf(name) + 1] ?? "";
  try {
    const playwright = anyTimedOut(readFileSync(opt("--out"), "utf8")) ? playwrightOf(opt("--top")) : null;
    if (playwright) {
      const late = new Promise<never>((_, no) => {
        setTimeout(() => no(new Error(`no answer in ${LIMIT_MS / 1000} s`)), LIMIT_MS);
      });
      const said = sayTimers(await Promise.race([measure(playwright), late]));
      if (said) console.log(said);
    }
  } catch (e) {
    const why = (e as Error).message.split("\n")[0];
    console.log(`Tests timed out, and this machine's browser timers couldn't be measured: ${why}`);
  }
  // Playwright ends a browser still open as this process exits.
  process.exit(0);
}
