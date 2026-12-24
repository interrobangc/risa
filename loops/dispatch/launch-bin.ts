// Which code a launch runs (cut from base.ts): the release the project pins now, else this dispatcher's own;
// and the hash its own had when it started, read as this module loads.
import { join } from "node:path";
import { pinTarget } from "../fleet/door.ts";
import { HERE, codeHash } from "./code-stamp.ts";

/** This dispatcher's own tool folder: a checkout or a release install. */
export const OWN_ROOT = join(HERE, "..");

/**
 * The loops folder a launch (a start, plan, reopen, resume, keep-alive, requested
 * session or rotate) runs its scripts from, read at launch time (RISA-1125): the release
 * the project at MAIN pins now (fleet/pin.ts pinTarget, bin/risa's reading of the pin) when
 * this dispatcher runs from another release and the pinned one is installed, else its
 * own (OWN's). The staleness check re-execs only between ticks, and only when the code
 * hash moved, so a pin moved by this tick's pickup or landing, or a release whose .mjs
 * files hash the same as the last, would otherwise launch the old release's session.sh.
 */
export function launchBin({
  main,
  env = process.env,
  own = OWN_ROOT,
}: {
  main: string;
  env?: NodeJS.ProcessEnv;
  own?: string;
}) {
  const t = pinTarget({ toolRoot: own, env, cwd: main });
  return t.kind === "run" ? join(t.root, "loops") : join(own, "loops");
}

/** The hash this dispatcher's code had when it started (read now, before any landing). */
export const CODE_AT_START = codeHash(OWN_ROOT);
