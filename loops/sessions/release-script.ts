// A session script or a command in another release's loops folder, which may hold
// it under sessions/ (commands/) or flat; and the loops folder a session script sits in, either way.
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

/** NAME's path in LOOPSDIR: sessions/NAME when that release has it, else the flat one. */
export function releaseScript(loopsDir: string, name: string): string {
  const nested = join(loopsDir, "sessions", name);
  return existsSync(nested) ? nested : join(loopsDir, name);
}

/** NAME's path in LOOPSDIR: commands/NAME when that release has it, else, for a .ts NAME, its .mjs there, else the flat one (.mjs). */
export function releaseCommand(loopsDir: string, name: string): string {
  const mjs = name.replace(/\.ts$/, ".mjs");
  const nested = [name, mjs].map((n) => join(loopsDir, "commands", n)).find((p) => existsSync(p));
  return nested ?? join(loopsDir, mjs);
}

/** releaseAsk: ask's path in LOOPSDIR: commands/ask-front.ts when that release has it, else asks/ask.ts, else the flat ask.mjs. */
export function releaseAsk(loopsDir: string): string {
  const nested = [join(loopsDir, "commands", "ask-front.ts"), join(loopsDir, "asks", "ask.ts")];
  return nested.find((p) => existsSync(p)) ?? join(loopsDir, "ask.mjs");
}

/** The loops folder SCRIPT (a session script's path) sits in: sessions/'s parent, else its own folder. Pure. */
export function scriptLoops(script: string): string {
  const dir = dirname(script);
  return basename(dir) === "sessions" ? dirname(dir) : dir;
}

/**
 * Whether the release of WRAPPER (its session.sh) knows a mark, and so a named backlog prompt: both came with
 * RISA-5728. One that isn't there is no older release.
 */
export const releaseMarks = (wrapper: string): boolean => knows(wrapper, "--interactive");

/** Whether the release of WRAPPER keeps who chose a session's model (RISA-5259): an older one refuses the option. */
export const releaseModelBy = (wrapper: string): boolean => knows(wrapper, "--model-by");

const knows = (wrapper: string, option: string): boolean =>
  !existsSync(wrapper) || readFileSync(wrapper, "utf8").includes(option);

/** session.sh's words for BY, who chose the model a line starts on, each after a space; "" for none, or where WRAPPER's release has no such option. */
export const modelByWords = (wrapper: string, by: string | undefined): string =>
  by && releaseModelBy(wrapper) ? ` --model-by ${by}` : "";
