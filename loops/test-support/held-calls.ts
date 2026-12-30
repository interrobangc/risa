// A test file's hub calls over one kept connection (store/hub-worker.ts), as the dispatcher's tick makes its own, in
// place of a Node process a call: 4 ms each on the test Postgres where a process takes half a second. The hub is the
// same real one. The file asks for it before its imports:
//
//   vi.mock("../store/tick-hub.ts", async (real) =>
//     (await import("../test-support/held-calls.ts")).heldCalls(await real()));
//
// A module that a context's door loads on call (`require`) is Node's own copy, which no mock reaches: what runs one
// goes in onHeldHub. The file's clean-up drops the connection (dropCalls) before the hub's database goes; lead-fixture.ts's does.
import { createRequire } from "node:module";
import { heldHub } from "../store/hub-worker.ts";

const held = heldHub();
const nodes: typeof import("../store/tick-hub.ts") = createRequire(import.meta.url)("../store/tick-hub.ts");

/** REAL, store/tick-hub.ts's exports, with every call made over the kept connection. */
export const heldCalls = <T extends object>(real: T) => ({ ...real, hubCallNow: held.call });

/** FN's answer, the calls of the modules a door loaded over the kept connection too, until FN returns. */
export const onHeldHub = <T>(fn: () => T): T => nodes.withHeldHub(() => held, fn);

/** Closes the connection; nothing where no call was made. */
export const dropCalls = (): void => held.drop();
