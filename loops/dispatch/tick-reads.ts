// A dispatcher tick's shared reads (RISA-3585, RISA-4427): within withTickMemo (one tick: its
// gather, its steps, its finish) a read named by a key runs once and every caller shares it;
// the memo is dropped when the tick returns, never kept across ticks. Outside one, every read
// runs as it always did. A read that throws is not kept.
//
//   withTickMemo(fn)        FN with a memo open (a call inside an open one shares it)
//   tickRead(key, read)     READ's result, once per KEY while a memo is open
//   tickForget(key)         drops KEY's result, so the next tickRead reads again
//   gitCommonDir(cwd)       CWD's git common dir, absolute (resolved against CWD), or null
//                           outside a repo; a tickRead per CWD
import { spawnSync } from "node:child_process";
import { isAbsolute, resolve } from "node:path";

/** The open tick's reads by key; null: none open. */
let memo: Map<string, unknown> | null = null;

/**
 * FN's result with a tick's memo open while it runs; dropped when FN returns. A call inside
 * an open one shares it.
 */
export function withTickMemo<T>(fn: () => T): T {
  if (memo) return fn();
  memo = new Map();
  try {
    return fn();
  } finally {
    memo = null;
  }
}

/** READ's result: within an open tick once per KEY, else read each time. */
export function tickRead<T>(key: string, read: () => T): T {
  if (!memo) return read();
  if (memo.has(key)) return memo.get(key) as T;
  const v = read();
  memo.set(key, v);
  return v;
}

/** Drops KEY's read, so a caller that must see the repo as it is now reads it again. */
export function tickForget(key: string) {
  memo?.delete(key);
}

/**
 * CWD's git common dir (`git rev-parse --git-common-dir`, resolved against CWD), or null
 * outside a repo: job.ts's mainCheckout and the lander folder share one read a tick.
 */
export function gitCommonDir(cwd: string = process.cwd()): string | null {
  return tickRead(`common-dir\0${cwd}`, () => {
    const r = spawnSync("git", ["rev-parse", "--git-common-dir"], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    if (r.status !== 0) return null;
    const common = r.stdout.trim();
    return isAbsolute(common) ? common : resolve(cwd, common);
  });
}
