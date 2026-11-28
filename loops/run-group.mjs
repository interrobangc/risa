// node run-group.mjs MS CMD [ARGS...]: dispatch.mjs's run() (RISA-1098). CMD runs in a
// process group of its own (a new session: node's `detached`), with this process's stdio.
// It ending in time ends this process the same way (its exit code, or its signal), and any
// process it left running is left alone, as before. Past MS the whole group is killed
// (SIGKILL), this waits until none of it is left, writes TIMED_OUT to stderr and exits 124,
// so the caller's failure path starts with nothing of the command alive. A descendant that
// moved itself to another group or session is out of reach. A TERM, INT or HUP sent here
// takes the group with it too.
import { spawn } from "node:child_process";
import { realpathSync, writeSync } from "node:fs";
import { constants } from "node:os";

/** The line a timeout ends stderr with; run() reads it (with exit 124) as timed out. */
export const TIMED_OUT = "run-group: timed out, process group killed";
/** The longest the wait for a killed group to be gone may take. */
const GONE_WAIT_MS = 2000;

/** Whether any process of group PGID is left. @param {number} pgid */
const groupAlive = (pgid) => {
  try {
    process.kill(-pgid, 0);
    return true;
  } catch (e) {
    return /** @type {NodeJS.ErrnoException} */ (e).code === "EPERM";
  }
};

/** Kills group PGID, then calls DONE once it is gone (or the wait's cap is reached). */
const killGroup = (/** @type {number} */ pgid, /** @type {() => void} */ done) => {
  try {
    process.kill(-pgid, "SIGKILL");
  } catch {
    /* already gone */
  }
  const until = Date.now() + GONE_WAIT_MS;
  const poll = () => (!groupAlive(pgid) || Date.now() > until ? done() : setTimeout(poll, 10));
  poll();
};

// Run as a script (its path may come through a link), never when imported for TIMED_OUT.
if (process.argv[1] && realpathSync(process.argv[1]) === import.meta.filename) {
  const [ms, cmd, ...args] = process.argv.slice(2);
  const child = spawn(cmd, args, { stdio: "inherit", detached: true });
  let ending = false;
  const end = (/** @type {() => void} */ fn) => {
    if (ending) return;
    ending = true;
    clearTimeout(timer);
    fn();
  };
  const timer = setTimeout(
    () =>
      end(() => {
        const timedOut = () => {
          writeSync(2, `\n${TIMED_OUT}\n`);
          process.exit(124);
        };
        if (child.pid) killGroup(child.pid, timedOut);
        else timedOut();
      }),
    Number(ms),
  );
  child.on("error", (e) =>
    end(() => {
      writeSync(2, `${cmd}: ${e.message}\n`);
      process.exit(127);
    }),
  );
  child.on("exit", (code, signal) =>
    end(() => {
      if (signal) {
        // Die of the same signal, so the caller reads it as before; one node ignores falls through.
        for (const s of ["SIGTERM", "SIGINT", "SIGHUP"]) process.removeAllListeners(s);
        process.kill(process.pid, signal);
        process.exit(128 + (constants.signals[signal] ?? 0));
      }
      process.exit(code ?? 1);
    }),
  );
  for (const s of /** @type {const} */ (["SIGTERM", "SIGINT", "SIGHUP"]))
    process.on(s, () =>
      end(() =>
        child.pid ? killGroup(child.pid, () => process.exit(128 + constants.signals[s])) : process.exit(1),
      ),
    );
}
