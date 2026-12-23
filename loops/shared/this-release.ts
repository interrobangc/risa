// This release's version, as its own package.json names it.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** This release's version, from its package.json; null when unreadable. */
export function releaseOf(): string | null {
  try {
    return (
      JSON.parse(readFileSync(fileURLToPath(new URL("../../package.json", import.meta.url)), "utf8"))
        .version ?? null
    );
  } catch {
    // fallback: a copy with no readable package.json has no version; each caller says what null means to it
    return null;
  }
}
