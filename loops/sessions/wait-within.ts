// A process a hook starts and waits for, but never longer than it may (RISA-5090): past the limit the wait
// ends, not the process, which goes on in a group of its own and finishes late, or is killed with all it
// started at an end of its own. A hook runs to its end with
// no turn of the event loop, so the exit is read from a file, not from the child's event.
import { spawn } from "node:child_process";
import { mkdtempSync, openSync, readSync, closeSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Between two looks at whether it has ended. */
const LOOK_MS = 20;

/** The process's exit code and what it said on stderr; no code: it still runs. */
export type Within = { code: number | null; said: string };

/** What the open file FD holds, read from its start: the child writes it by the same descriptor. */
function held(fd: number): string {
  const chunk = Buffer.alloc(64 * 1024);
  const parts: Uint8Array[] = [];
  for (let at = 0; ;) {
    const n = readSync(fd, chunk, 0, chunk.length, at);
    if (!n) return Buffer.concat(parts).toString("utf8");
    parts.push(Uint8Array.from(chunk.subarray(0, n)));
    at += n;
  }
}

/** $1: the seconds after which the whole group is killed. Its last act is the same, for the sleep that waits. */
const GROUP = `end=$1; shift
( sleep "$end" && kill -KILL 0 ) </dev/null 2>/dev/null 3>&- &
"$@" 3>&-
echo $? >&3
kill -KILL 0`;

/** Runs COMMAND with INPUT on stdin, and waits for it at most MS; it is killed ENDS seconds after its start. */
export function waitWithin(
  command: string[],
  { input, env, ms, ends }: { input: string; env: NodeJS.ProcessEnv; ms: number; ends: number },
): Within {
  const dir = mkdtempSync(join(tmpdir(), "risa-within-"));
  const fds: number[] = [];
  const open = (name: string, flags: string) => {
    const fd = openSync(join(dir, name), flags);
    fds.push(fd);
    return fd;
  };
  try {
    writeFileSync(join(dir, "input"), input, { mode: 0o600 });
    const [stdin, said, code] = [open("input", "r"), open("said", "w+"), open("code", "w+")];
    const child = spawn("sh", ["-c", GROUP, "sh", String(ends), ...command], {
      env,
      detached: true,
      stdio: [stdin, "ignore", said, code],
    });
    // One that can't start has no pid; its event comes after the hook has ended.
    child.on("error", () => {});
    child.unref();
    if (!child.pid) throw new Error(`${command[0]} can't be started`);
    const until = Date.now() + ms;
    const pause = new Int32Array(new SharedArrayBuffer(4));
    for (;;) {
      const ended = /^(\d+)\n/.exec(held(code));
      if (ended) return { code: Number(ended[1]), said: held(said) };
      if (Date.now() >= until) return { code: null, said: held(said) };
      Atomics.wait(pause, 0, 0, LOOK_MS);
    }
  } finally {
    // The process holds the files open: their names can go while it runs.
    for (const fd of fds) closeSync(fd);
    rmSync(dir, { recursive: true, force: true });
  }
}
