// Where a ship's records lie (loops/landing/ship.ts), alone here so the release proposal reads the lock
// without loading a ship.
import { join } from "node:path";

/** The ships folder of the main checkout MAIN: RISA_SHIPS_DIR, else its .loops/.ships. */
export const shipsDirOf = (main: string, env: Record<string, string | undefined> = process.env): string =>
  env.RISA_SHIPS_DIR || join(main, ".loops", ".ships");
