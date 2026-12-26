// A dispatcher tick's shared reads (RISA-3585, RISA-4427): within withTickMemo (one tick: its
// gather, its steps, its finish) a read named by a key runs once and every caller shares it;
// the memo is dropped when the tick returns, never kept across ticks. Outside one, every read
// runs as it always did. A read that throws is not kept.
//
//   withTickMemo(fn)        FN with a memo open (a call inside an open one shares it)
//   tickRead(key, read)     READ's result, once per KEY while a memo is open
//   tickForget(key)         drops KEY's result, so the next tickRead reads again
//   tickSpan()              what a module that keeps a read itself marks it with: the read serves
//                           while the mark is the same; null outside a tick
//   sessionsMayHaveChanged()  the tick ran what may start or end a session: a new span

/** The open tick's reads by key; null: none open. */
let memo: Map<string, unknown> | null = null;
/** The open tick's part since its last act on a session; null: none open. */
let span: object | null = null;

/**
 * FN's result with a tick's memo open while it runs; dropped when FN returns. A call inside
 * an open one shares it.
 */
export function withTickMemo<T>(fn: () => T): T {
  if (memo) return fn();
  memo = new Map();
  span = {};
  try {
    return fn();
  } finally {
    memo = null;
    span = null;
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

/** The mark of a read of the running sessions made now: it serves until the tick ends or acts on one. Null outside a tick. */
export const tickSpan = (): object | null => span;

/** Said by what the tick runs once it returns, when it may have started or ended a session: what was read before is out of date. */
export function sessionsMayHaveChanged(): void {
  if (span) span = {};
}
