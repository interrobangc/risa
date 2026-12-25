// `risa install <version>` (RISA-1017): the front of fleet's install (loops/fleet/install.ts), which
// says what an install does. bin/risa routes here before it loads any config or resolves any pin; an
// older release's ship runs this file of the release it installs, by this path, and
// loops/commands/launch.ts its own release's, so the path stays. It holds the words, the usage and the
// exits, and hands in what fleet may not know: whether the machine is busy, and the managed sessions the
// dispatcher cycles after a relink (sessions/release-cycle.ts). Both load only when a relink asks.
//
//   node landing/install.ts install <version> [--from <url>] [--no-link]
//     install=<folder> (or reused=<folder>), then link=relinked ~/.local/bin/risa: v<x> → v<version>
//     (or link=left …: <why>; with --no-link, link=ln -sf <folder>/bin/risa ~/.local/bin/risa)
//     then, relinked, autostart=reinstalled <dir> (or autostart=none, =current <dir>,
//     =failed …), then release-cycle <kind> (<repo>): … for each session the dispatcher
//     will cycle; then hook=<where> ok|failed (…)|skipped (…) for each install step
//     exit 75 with link=waits: <why> on a busy machine; 2 with one line on a refusal; 3, once all of that is done (with
//     --no-link, at once), when the machine check finds only account link problems (machine.ts's ACCOUNT_LINKS_EXIT: the
//     machine's, not the release's)
import { createRequire } from "node:module";
import { join } from "node:path";
import { isMain } from "../shared/is-main.mjs";

/** `risa install --help`: the usage. */
const INSTALL_USAGE = `risa install <version> [--from <url>] [--no-link]
  clone release v<version> into ~/.risa/releases/v<version> (from --from, else this tool's origin), install
  its optional peers, run its machine check and relink ~/.local/bin/risa to it (--no-link: print the line
  that links it instead); exit 75 when the machine is busy (run it again to link), 2 on a refusal`;

const require = createRequire(import.meta.url);

if (isMain(import.meta.url)) {
  const [verb, ...args] = process.argv.slice(2);
  // `--help` or `-h` (before a `--`): the usage, exit 0, before any version is read.
  const end = args.indexOf("--");
  if (
    verb === "install" &&
    (end === -1 ? args : args.slice(0, end)).some((a: string) => a === "--help" || a === "-h")
  ) {
    console.log(INSTALL_USAGE);
    process.exit(0);
  }
  if (verb !== "install") {
    console.error("usage: landing/install.ts install <version> [--from <url>] [--no-link]");
    process.exit(2);
  }
  // Loaded past the usage, which needs none of it.
  const { install, machineRepos } = await import("../fleet/door.ts");
  process.exitCode = await install(args, join(import.meta.dirname, "..", ".."), {
    busy: (env) => (require("./machine-busy.ts") as typeof import("./machine-busy.ts")).installBusy(env),
    cycle: async (folder, env, log) =>
      (await import("../sessions/door.ts")).cycleAfterRelink(folder, machineRepos(env), env, log),
  });
}
