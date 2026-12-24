// The facts a tick would gather, for one who asks from outside (RISA-5075): a standing topic's close is judged
// on the dispatcher's own (commands/close-verdict.ts). The gathering is loaded as it is asked for: it ends the
// process on a config that doesn't load.
import { createRequire } from "node:module";
import type { DispatchState } from "./state.ts";

type Facts = ReturnType<typeof import("./facts.ts").gather>["facts"];
const require = createRequire(import.meta.url);

/** The facts of MAIN's repo as they are now, and the pause its dispatcher keeps. */
export function gatherHere(main: string): { facts: Facts; paused: DispatchState["paused"] } {
  const { gather }: typeof import("./facts.ts") = require("./facts.ts");
  const { pathsOf, readState }: typeof import("./state.ts") = require("./state.ts");
  const p = pathsOf(main);
  const { facts } = gather(p);
  return { facts, paused: readState(p.state).paused };
}
