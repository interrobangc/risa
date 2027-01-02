// An idle thread's timer: DUE is called once the thread has been idle for MS, and the thread stays due until a turn
// starts or the timer is set again. What a wake does, and who has a say in it, is the driver's.
import { OWED_OPENING } from "./owed-texts.ts";

/** How long an idle thread waits before it is due a carry-on turn, ms (RISA_CODEX_WAKE_MS overrides). */
export const WAKE_MS = 15 * 60_000;

/** The most carry-on turns in a row with nobody to say whether the session is over (RISA-4848): each is paid for. */
export const MAX_BLIND_WAKES = 3;

/** A timer wake's turn. */
export const CARRY_ON_TEXT =
  "No new messages arrived while you waited. Carry on with your work where you left off; if you are still waiting on something, check it, then end your turn again to wait.";

/** Whether PROMPT, as a hook is given it, opens with words the driver put there itself: no person typed it (RISA-6383). Pure. */
export const driverWrote = (prompt: string): boolean =>
  [CARRY_ON_TEXT, OWED_OPENING].some((own) => prompt.trimStart().startsWith(own));

export interface WakeTimer {
  /** The thread is idle from now. */
  set(): void;
  /** A turn started. */
  clear(): void;
  due(): boolean;
}

/** The timer of one thread, not set yet. */
export function wakeTimer(ms: number, onDue: () => void): WakeTimer {
  let timer: NodeJS.Timeout | null = null;
  let isDue = false;
  const clear = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    isDue = false;
  };
  return {
    set() {
      clear();
      timer = setTimeout(() => {
        isDue = true;
        onDue();
      }, ms);
    },
    clear,
    due: () => isDue,
  };
}
