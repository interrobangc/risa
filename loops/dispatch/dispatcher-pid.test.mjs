// dispatcher-here.ts dispatcherHere, which the tender and the offers take: the dispatcher lock's
// pid read as the dispatcher reads it (lock-holder's pidAlive): a zombie is stopped, a live
// process alive (RISA-2512, RISA-2518).
import { once } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { dispatcherHere } from "./dispatcher-here.ts";
import { spawnGroup, testTempDir } from "../test-support/test-temp.mjs";

// A zombie: the background subshell prints its pid, waits for stdin's EOF and exits;
// its parent has exec'd into sleep, which never reaps it. Stdout ends once the parent
// has exec'd (the subshell's stdout is /dev/null); stderr once the subshell has exited.
const SCRIPT =
  "exec 5<&0; ( exec >/dev/null; read x <&5 ) & echo $!; exec sleep 60 0</dev/null 5<&- >/dev/null 2>/dev/null";

const text = async (/** @type {import("node:stream").Readable} */ s) => {
  let out = "";
  s.on("data", (d) => (out += d));
  await once(s, "end");
  return out;
};

/** A zombie and its live parent (sleep), from SCRIPT. */
const zombieAndParent = async () => {
  const child = spawnGroup("sh", ["-c", SCRIPT], { stdio: ["pipe", "pipe", "pipe"], limit: 60 });
  const exited = text(child.stderr);
  const zombie = Number((await text(child.stdout)).trim());
  child.stdin.end();
  await exited;
  return { zombie, parent: /** @type {number} */ (child.pid) };
};

describe("the dispatcher's lock, as the tender and the offers read it", () => {
  it("reads one naming a zombie or a gone pid as not alive, and the zombie's live parent as alive", async () => {
    const main = testTempDir("tend-pid-");
    mkdirSync(join(main, ".loops"));
    const { zombie, parent } = await zombieAndParent();
    const done = spawnGroup("true", [], { limit: 10 });
    await once(done, "exit");
    const gone = /** @type {number} */ (done.pid);
    expect(() => process.kill(zombie, 0)).not.toThrow(); // a zombie, not yet reaped
    for (const [pid, alive] of /** @type {const} */ ([
      [zombie, false],
      [parent, true],
      [gone, false],
    ])) {
      writeFileSync(join(main, ".loops", ".dispatch.lock"), `${pid}\n`);
      expect(dispatcherHere(main)).toMatchObject({ pid, alive });
    }
  });
});
