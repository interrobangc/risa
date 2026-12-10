// sessions/tend.ts lockFacts: the dispatcher lock's pid read as the dispatcher reads it
// (dispatch-tick's pidAlive): a zombie is stopped, a live process alive (RISA-2512).
import { once } from "node:events";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { lockFacts } from "./tend.ts";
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

describe("tend lockFacts", () => {
  it("reads a lock naming a zombie pid as not alive and its live parent as alive", async () => {
    const dir = testTempDir("tend-pid-");
    const lock = join(dir, ".dispatch.lock");
    const child = spawnGroup("sh", ["-c", SCRIPT], { stdio: ["pipe", "pipe", "pipe"], limit: 60 });
    const exited = text(child.stderr);
    const zombie = Number((await text(child.stdout)).trim());
    child.stdin.end();
    await exited;
    expect(() => process.kill(zombie, 0)).not.toThrow(); // a zombie, not yet reaped
    writeFileSync(lock, `${zombie}\n`);
    expect(lockFacts(lock)).toEqual({ pid: zombie, alive: false });
    writeFileSync(lock, `${child.pid}\n`);
    expect(lockFacts(lock)).toEqual({ pid: child.pid, alive: true });
  });
});
