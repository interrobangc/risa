// skeptic-dir.ts: where the skeptic records live, the one rule (RISA-3101, RISA-3117).
// skeptics.mjs re-exports skepticDir; routes.ts builds its shell default from SKEPTIC_VAR
// and SKEPTIC_FOLDER, so the route lookup (run on every command) loads nothing more.
import { join } from "node:path";

/** The variable that overrides the folder. */
export const SKEPTIC_VAR = "RISA_SKEPTIC_DIR";

/** The folder's name under the main checkout's `.loops`. */
export const SKEPTIC_FOLDER = ".skeptic";

/**
 * The skeptic records' folder: RISA_SKEPTIC_DIR when set, else `<main>/.loops/.skeptic`. MAIN is
 * the main checkout, or a function giving it, called only with no override.
 */
export const skepticDir = (
  main: string | (() => string),
  env: Record<string, string | undefined> = process.env,
): string => env[SKEPTIC_VAR] || join(typeof main === "function" ? main() : main, ".loops", SKEPTIC_FOLDER);
