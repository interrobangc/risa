#!/usr/bin/env node
// The Node finder (the rest of the host layer is host.ts): plain JavaScript with no .ts
// import, because bin/risa and lib.sh's use_node run it on a Node too old to strip types,
// to find nvm's newer one.
//   node host.mjs node-dir <version>   prints the bin folder of nvm's newest Node
//       <version> (24, 24.22 or 24.22.3); exit 1 when nvm has none, 2 on a wrong line.
// Env: NVM_DIR (default ~/.nvm).
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { isMain } from "../shared/is-main.mjs";

/** Version parts as numbers: "v24.22.3" → [24, 22, 3]. */
const versionOf = (/** @type {string} */ name) => name.slice(1).split(".").map(Number);
const byVersion = (/** @type {string} */ a, /** @type {string} */ b) => {
  const [x, y] = [versionOf(a), versionOf(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++)
    if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
};

/**
 * The bin folder of nvm's newest installed Node WANT (24, 24.22 or 24.22.3), or null.
 * @param {string} want
 */
export function nvmNode(want, env = process.env) {
  const versions = join(env.NVM_DIR || join(homedir(), ".nvm"), "versions/node");
  const v = `v${String(want).replace(/^v/, "")}`;
  let names;
  try {
    names = readdirSync(versions);
  } catch (e) {
    const { code, message } = /** @type {NodeJS.ErrnoException} */ (e);
    if (code !== "ENOENT" && code !== "ENOTDIR")
      console.error(`host: reading ${versions} failed: ${message}`);
    return null;
  }
  const found = names
    .filter((n) => n === v || n.startsWith(`${v}.`))
    .filter((n) => existsSync(join(versions, n, "bin")))
    .sort(byVersion);
  const newest = found[found.length - 1];
  return newest ? join(versions, newest, "bin") : null;
}

if (isMain(import.meta.url)) {
  const [cmd, want, ...rest] = process.argv.slice(2);
  if (cmd !== "node-dir" || !want || rest.length) {
    console.error("usage: host.mjs node-dir <version>");
    process.exit(2);
  }
  const dir = nvmNode(want);
  // exitCode, not exit: the line reaches a pipe before the process ends.
  if (dir) console.log(dir);
  process.exitCode = dir ? 0 : 1;
}
