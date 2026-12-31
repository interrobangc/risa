import { existsSync, readFileSync } from "node:fs";

/**
 * FILE's whole lines, [] before there is one. A line another process is still writing has no newline
 * yet: it is left out, so a wait that parses each line tries again instead of failing on a cut one (RISA-6289).
 */
export const wholeLines = (file: string): string[] =>
  existsSync(file) ? readFileSync(file, "utf8").split("\n").slice(0, -1).filter(Boolean) : [];
