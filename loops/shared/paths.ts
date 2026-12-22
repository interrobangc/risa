// A path's real place, and a JSON file edited where it is. Nothing here knows whose they are.
import {
  chmodSync,
  existsSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

/** PATH's real path; a path not there yet: its nearest existing parent's real path, plus the rest. */
export function realish(path: string) {
  const abs = resolve(path);
  let at = abs;
  while (!existsSync(at)) {
    const up = dirname(at);
    if (up === at) return abs;
    at = up;
  }
  const real = realpathSync(at);
  return at === abs ? real : join(real, relative(at, abs));
}

/** Whether PATH is DIR or under it (both real paths). */
export const isInside = (path: string, dir: string) =>
  path === dir || path.startsWith(dir.endsWith(sep) ? dir : `${dir}${sep}`);

/**
 * Edit the JSON file at PATH in place, atomically: the temp file is renamed onto the
 * real path (a link stays a link), with the file's mode. Returns the written value.
 * EDIT changes VALUE, or returns the value to write.
 */
export function editJsonFile(path: string, edit: (value: any) => any) {
  const real = realpathSync(path);
  const mode = statSync(real).mode & 0o7777;
  const value = JSON.parse(readFileSync(real, "utf8"));
  const returned = edit(value);
  const next = returned === undefined ? value : returned;
  const tmp = `${real}.tmp-${process.pid}`;
  try {
    writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, { mode });
    chmodSync(tmp, mode);
    renameSync(tmp, real);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
  return next;
}
