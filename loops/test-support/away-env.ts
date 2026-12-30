// Away mode as a command under test sees it: this machine's copy of the row, in a home of the test's own, and a hub
// nobody answers at, so the copy is what counts. The project, bakery, and its sessions are fictional.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { asksDirOf } from "../attention/door.ts";
import { FIXTURE_CONFIG } from "./config-fixture.mjs";

const AT = "2026-12-29T22:00:00.000Z";

/**
 * The env, under ROOT, of bakery's session SESSION (null: the user's own terminal) with away mode ON and its cards
 * given to ACCEPTS, another of its sessions (null: they wait). RISA_ASKS_DIR is bakery's asks folder.
 */
export function awayEnv(root: string, session: string | null, accepts: string | null, on = true) {
  const main = join(root, "bakery");
  const sessions = join(main, ".loops", ".sessions");
  for (const dir of [join(root, ".risa"), sessions]) mkdirSync(dir, { recursive: true });
  const config = join(main, "risa.json");
  writeFileSync(
    config,
    JSON.stringify({ ...JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8")), name: "bakery" }),
  );
  const cards = on && accepts ? { project: "bakery", session: accepts } : null;
  const by = { machine: "galley", project: "bakery", session: "backlog" };
  const row = { on, since: AT, by, why: null, cards, at: AT };
  writeFileSync(join(root, ".risa", "away.json"), JSON.stringify(row));
  return {
    HOME: root,
    RISA_CONFIG: config,
    RISA_HUB_URL: "postgres://u:p@127.0.0.1:1/none",
    RISA_MACHINE_CONFIG: "",
    RISA_ASKS_DIR: asksDirOf(main, {}),
    RISA_SESSIONS_DIR: sessions,
    RISA_SESSION_NAME: session ?? "",
    RISA_SESSION: "",
    RISA_SESSION_PID: "",
    RISA_SESSION_ID: "",
  };
}
