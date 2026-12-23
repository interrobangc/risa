#!/usr/bin/env node
// `autostart install|remove|status`: the front of fleet's autostart job (loops/fleet/autostart.ts). An
// older release's install imports this file from the release it installs, for the five readers below,
// and runs it by this path, so it stays here. It hands in what fleet may not know: the dispatcher's own
// service unit (autostart-service.ts) and the account's usage reading.
//
//   node autostart.ts install --main DIR   write the host's files and load them (a
//       job already loaded is unloaded first, so a second install changes nothing
//       but the PATH it found); it runs once now (launchd's RunAtLoad, systemd's
//       start --no-block); on systemd it names `loginctl enable-linger $USER`, which keeps
//       the timer running after logout
//   node autostart.ts remove --main DIR    unload it and delete its files
//   node autostart.ts status --main DIR    installed and loaded, each tool the
//       job needs resolving on its PATH, the stay-down mark, the watchdog's
//       last decision and attempt; exit 1 when something is off
import { autostartMain, jobLabel } from "../fleet/door.ts";
import { isMain } from "../shared/is-main.mjs";

export { jobMainOf, jobToolOf, otherRelease, runsRelease, where } from "../fleet/door.ts";

if (isMain(import.meta.url)) {
  const service = await import("./autostart-service.ts");
  autostartMain(process.argv.slice(2), {
    service,
    usage: async (main, env) => {
      const { readUsage, usageFolder } = await import("../usage/door.ts");
      return readUsage(env.RISA_USAGE_DIR || usageFolder(main), { env });
    },
  }).catch((e) => {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(1);
  });
} else {
  // An install that imports this file says `autostart=failed` when the import throws, and `none` when a
  // reader does: a config that doesn't load (the job's name is in it) must be the first.
  jobLabel();
}
