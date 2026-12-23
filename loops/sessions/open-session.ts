// The session opener's old path. What chooses is open-choice.ts, and its program commands/open-front.ts,
// which open-session.sh starts. The dispatcher's resume (dispatch/resume.ts wake) starts this file by path
// and reads its JSON, and its release may not be this one, so the path, both forms and the exits stay:
//
//   node open-session.ts <worktree dir> [--carry-on]
//   node open-session.ts --main <name> <main checkout>
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { isMain } from "../shared/is-main.mjs";

if (isMain(import.meta.url)) {
  const front = fileURLToPath(new URL("../commands/open-front.ts", import.meta.url));
  const r = spawnSync(process.execPath, [...process.execArgv, front, ...process.argv.slice(2)], {
    stdio: "inherit",
  });
  if (r.error) console.error(`open: ${r.error.message}`);
  process.exitCode = r.status ?? 1;
}
