// The hub calls of a dispatcher's tick, all on one connection (RISA-5272): withHeldHub holds a hub
// (hub-worker.ts) while FN runs, and a call made through here meanwhile goes over it in place of a Node
// of its own (hub.ts hubCall). Outside a tick a call is hubCall's. The thread keeps one connection for the
// whole process, so nobody but the tick may drop it while the tick runs: what holds a hub for a
// command of its own takes heldOrOwn(). Both are handed hub-worker.ts's heldHub: the hub's child, which
// loads this by live-backend.ts, never needs that module.
import type { heldHub } from "./hub-worker.ts";
import { hubCall } from "./hub.ts";

type Held = ReturnType<typeof heldHub>;

/** The tick's hub, while one is open. */
let open: Held | null = null;

/** Unused this long, the connection is made anew: one that died in silence (the machine slept) would hold the next call to its limit. */
export const IDLE_MS = 5_000;

/** HELD, its connection dropped before a call that comes IDLE_MS or more after the last one. */
function fresh(held: Held): Held {
  let last = Date.now();
  return {
    call(...ask) {
      if (Date.now() - last >= IDLE_MS) held.drop();
      try {
        return held.call(...ask);
      } finally {
        last = Date.now();
      }
    },
    drop: held.drop,
  };
}

/** Runs FN with one hub, HOLD's, held for every call made in it, dropped as FN ends or throws; inside an open one, FN shares that. */
export function withHeldHub<T>(hold: () => Held, fn: () => T): T {
  if (open) return fn();
  const held = fresh(hold());
  open = held;
  try {
    return fn();
  } finally {
    open = null;
    held.drop();
  }
}

/** hubCall over the hub held now, else in a child of its own: chosen at each call, not when the caller was made. */
export const hubCallNow: typeof hubCall = (op, args, opts) =>
  open ? open.call(op, args, opts) : hubCall(op, args, opts);

/** The hub held now, whose drop is the tick's to make and so does nothing here; else HOLD's, the caller's own. */
export const heldOrOwn = (hold: () => Held): Held => (open ? { call: open.call, drop: () => {} } : hold());
