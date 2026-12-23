// The skeptic records' folder rule, in one place (RISA-3128). The route lookup and the arms take it by
// path at every start (seal.json's `entering`), so it imports nothing heavy; others take the door.
import { join } from "node:path";

/** The variable that names the skeptic records' folder, and its folder under `.loops` when unset. */
export const SKEPTIC_DIR_VAR = "RISA_SKEPTIC_DIR";
export const SKEPTIC_FOLDER = ".skeptic";

/**
 * The skeptic records' folder: RISA_SKEPTIC_DIR when set, else `<main>/.loops/.skeptic`. MAIN is
 * the main checkout, or a function giving it, called only with no override (RISA-3101).
 */
export const skepticDir = (
  main: string | (() => string),
  env: Record<string, string | undefined> = process.env,
): string =>
  env[SKEPTIC_DIR_VAR] || join(typeof main === "function" ? main() : main, ".loops", SKEPTIC_FOLDER);

/** The folder RISA_SKEPTIC_DIR names, or null when it is unset: for a command only the front door runs. */
export const namedSkepticDir = (env: Record<string, string | undefined> = process.env): string | null =>
  env[SKEPTIC_DIR_VAR] || null;
