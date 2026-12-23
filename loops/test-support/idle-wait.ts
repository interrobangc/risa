// A preload for a `messages --wait` child whose test acts once the wait is idle: no read of the
// mailbox is due until its next full poll. A watch that gives no event isn't enough: until the
// first one the wait reads every 250 ms for 2 s (messaging's wait.ts WATCH_SETTLE_MS), so mail filed
// "after the first pass" could still be taken (RISA-3778).

/** Below the 60 s polls these tests set, and far above any settle read's. */
const IDLE_MS = 30_000;

/**
 * The preload's source: fs.watch gives one event, the turn after the wait arms its first watch,
 * which ends the settle window (a second would wake it again after RUN); RUN (JS after IMPORTS)
 * then runs once, as the wait arms its next full poll. The child's RISA_MESSAGES_POLL_MS must be
 * 60000.
 */
export function idleWait(run: string, imports = ""): string {
  return `import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
${imports}
const real = globalThis.setTimeout;
let armed = false;
let told = false;
let ran = false;
fs.watch = (dir, notice) => {
  if (!armed) real(() => {
    told = true;
    notice();
  }, 0);
  armed = true;
  return { on() {}, close() {} };
};
syncBuiltinESMExports();
globalThis.setTimeout = (fn, ms, ...args) => {
  const timer = real(fn, ms, ...args);
  if (told && !ran && ms > ${IDLE_MS}) {
    ran = true;
    ${run}
  }
  return timer;
};
`;
}
