// The release a landing's restarted services run from (RISA-3551): the main checkout's pinned one,
// ~/.risa/releases/v<pin>, once it is installed. A landing that moved the pin itself runs from the
// old one, so its own release would write the old release's runner.
//
//   node service-root.ts <main checkout>   prints the release's folder, or nothing: the caller's own
import { homedir } from "node:os";
import { join } from "node:path";
import { serviceRunner } from "../jobs/door.ts";
import { isMain } from "../shared/is-main.mjs";
import { pinIn, pinnedConfig } from "../config/project-pin.ts";

/** MAIN's pinned release's folder when it is installed and can run a service, else null. */
export function serviceRoot(main: string, env: NodeJS.ProcessEnv = process.env): string | null {
  let pin: string | null = null;
  try {
    const file = pinnedConfig(env, main);
    pin = file ? pinIn(file) : null;
  } catch {
    // fallback: no pin readable (no config, one that doesn't parse): the caller's own release
  }
  if (!pin) return null;
  const folder = join(env.HOME || homedir(), ".risa", "releases", `v${pin.replace(/^v/, "")}`);
  return serviceRunner(folder) ? folder : null;
}

if (isMain(import.meta.url)) {
  const root = process.argv[2] ? serviceRoot(process.argv[2]) : null;
  if (root) console.log(root);
}
