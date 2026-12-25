// The tool as `risa sync` needs it, copied into a throwaway project: Risa's code run from a checkout of its
// own acts on that checkout's project, whatever the folder it is run in.
import { chmodSync, copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ROOT, copyBacklog, reachable, underDir } from "./test-backlog-files.mjs";
import { copyLoops } from "./test-loops-files.mjs";

const BIN_RISA = fileURLToPath(new URL("../../bin/risa", import.meta.url));

/**
 * The tool in DIR: loops/ (the front door, lib.sh, unsynced.sh and what sync runs), backlog's plan files
 * module, the ci/ modules the check plan imports, bin/risa.
 */
export function installTool(/** @type {string} */ dir) {
  copyLoops(dir, {
    roots: [
      "loops/commands/cli.ts",
      "loops/commands/launch.ts",
      "loops/config/machine.ts",
      "loops/config/config.ts",
      "loops/config/host.ts",
      "loops/landing/dev-brought.ts",
      "loops/landing/landing-tree.ts",
      "loops/landing/sync-changelog.ts",
      "loops/config/types-link.ts",
    ],
    extra: ["shared/lib.sh", "landing/unsynced.sh", "backlog-config.sh"],
  });
  copyBacklog(dir, { cli: false, roots: ["loops/planning/plan-sync.ts"] });
  // What the check plan imports from ci/ (what dev brought reads the plan's rules).
  for (const rel of underDir(reachable(["loops/landing/dev-brought.ts"]), join(ROOT, "ci"))) {
    mkdirSync(dirname(join(dir, "ci", rel)), { recursive: true });
    copyFileSync(join(ROOT, "ci", rel), join(dir, "ci", rel));
  }
  mkdirSync(join(dir, "bin"), { recursive: true });
  copyFileSync(BIN_RISA, join(dir, "bin/risa"));
  chmodSync(join(dir, "bin/risa"), 0o755);
  // The notice board runs in the front door: silenced, and no part of a block.
  mkdirSync(join(dir, "loops/attention"), { recursive: true });
  writeFileSync(
    join(dir, "loops/attention/notice-gate.ts"),
    'export const gateText = () => "";\nexport const statusText = gateText;\n',
  );
}
