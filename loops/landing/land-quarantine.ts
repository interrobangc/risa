// A landing's quarantine drop (RISA-1416): the lines of CI's quarantine list
// (paths.quarantine) naming the items the landing closes leave the trunk with it,
// so a fixed test runs again everywhere, not only after a tidy. The list is read
// as tidy and filing's prune read it (ci-lists.mjs, quarantineLines); a line naming
// any other item stays, and so do comments and blank lines.
//
//   node landing/land-quarantine.ts <file> <id>[,<id>…]
//
// rewrites FILE without those lines when it has any and prints each removed line;
// a missing file, or none to remove, changes nothing and prints nothing. land.sh
// commits the change (the local merge's own commit, or a trunk commit after the PR
// path's dev-sync).
import { existsSync, readFileSync, writeFileSync } from "node:fs";

import { backlogIds } from "../config/config.ts";
import { isMain } from "../shared/is-main.mjs";
import { ciQuarantine } from "../testing/door.ts";

const { dropQuarantine } = await ciQuarantine();

/**
 * TEXT without the entries naming one of IDS, each line's id read as NORMALIZE
 * gives it (a former prefix's id is its own).
 */
export function dropLanded(
  text: string,
  ids: Iterable<string>,
  normalize: (id: string) => string = (id) => id,
) {
  const closing = new Set([...ids].map(normalize));
  return dropQuarantine(text, (item) => !!item && closing.has(normalize(item)));
}

function main(argv: string[]) {
  const [file, list = ""] = argv;
  if (!file) {
    console.error("usage: land-quarantine.ts <file> <id>[,<id>…]");
    process.exit(2);
  }
  const ids = list.split(",").filter(Boolean);
  if (!ids.length || !existsSync(file)) return;
  let normalize = (id: string) => id;
  try {
    normalize = backlogIds().normalize;
  } catch {
    // fallback: no readable config: ids as written
  }
  const out = dropLanded(readFileSync(file, "utf8"), ids, normalize);
  if (!out.removed.length) return;
  writeFileSync(file, out.text);
  for (const line of out.removed) console.log(line);
}

if (isMain(import.meta.url)) main(process.argv.slice(2));
