#!/usr/bin/env node
// tidy [--yes] [--json]: collects the facts (tidy-sources.ts) build's tidy sorts, prints the
// safe and ask lists, and with --yes removes the safe ones (tidy-acts.ts) and files the ask
// list as one report in the asks queue.
//
//   --json   the lists as JSON ({ safe, ask, kept }); nothing changes
//   --facts  the raw facts as JSON
//   --tabs   Risa's ended iTerm2 tabs instead (sessions/tabs.ts): listed; closed
//            only with --close
//   --yes    remove the safe ones (rm.sh, the testDb hook's drop-db, git fetch
//            --prune, the stackLeftovers hook's remove, deleting tickets, logs and ended records,
//            `ended` on a dead headless record (markEnded: only while its pid is the one read
//            and a second liveState still finds it dead),
//            an old ended job's record, log, exit and folder (`<id>.json`, `.log`,
//            `.exit`, `.d` in the jobs dir), backlog archive for finished items, a moved
//            asks folder's sent ask files the hub holds (attention/asks-import.ts clearSentAsks: a
//            running move or a hub that can't be read leaves them, not a failure); a dead
//            lease only through queueing's dropStale, which keeps one retaken since; an
//            unused release: removeRelease; a loose .loops/ file a week untouched), then
//            file the ask list with `ask --report --unless-same` (none when it's empty;
//            none while this machine's newest standing tidy report has the same text)
//
// Reading runs git, the hooks' read-only forms (stackEngine status, stackReady,
// testDb facts and orphans, stackLeftovers), `lsof` (processes' working
// directories and listening ports), `ps` and the backlog's
// `list --json` and the registry's; it writes nothing. The main checkout is
// the repo this file is in. Env: TRUNK (the configured trunk), RISA_SESSIONS_DIR,
// RISA_TMP_ROOT (the sessions' temp folders' root, else ~/.risa/tmp; collectSessionTmp),
// RISA_ASKS_DIR, RISA_LEASE_ROOT, RISA_JOBS_DIR (jobs/reader.ts), RISA_JOB_KEEP_DAYS
// (an ended job older than its state's keep is safe: done 1 day; failed, stopped
// and lost 3; this sets one for all; jobs/prune.ts). The landed topics come from landing's door
// (landedTopics, landedWithCode), the live claudes from `ps` and
// each process's cwd (the providers' sessionPids), the dispatcher from its lock; under
// `inbox.planning`, the branches whose tree still carries plans/ files
// (collectPlanningLeaks). The asks folder (RISA_ASKS_DIR, else the main checkout's
// .loops/.asks) is sorted by clearableAsks, which reads no hub. The release folders
// (RISA_RELEASES_DIR, else ~/.risa/releases) and what keeps them come from
// collectReleases.
import { execFileSync, spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "../shared/is-main.mjs";
import { sweepMain } from "../sessions/door.ts";
import { formatTidy, reportText, tidy } from "../build/door.ts";
import { toolCmd } from "../config/config.ts";
import { asksDirOf } from "../attention/door.ts";
import { collectTidyFacts } from "./tidy-sources.ts";
import { act } from "./tidy-acts.ts";

const HERE = dirname(fileURLToPath(import.meta.url));

function main() {
  const argv = process.argv.slice(2);
  // Risa's ended iTerm2 tabs, a sweep of their own (sessions/tabs.ts, RISA-4128).
  if (argv.includes("--tabs")) process.exit(sweepMain(argv));
  let mode = "text";
  let yes = false;
  for (const a of argv) {
    if (a === "--yes" || a === "-y") yes = true;
    else if (a === "--json") mode = "json";
    else if (a === "--facts") mode = "facts";
    else if (a === "-h" || a === "--help") {
      console.log(
        `${toolCmd.prd} tidy [--yes] [--json]: list leftovers (safe, ask); --yes removes the safe ones\n${toolCmd.prd} tidy --tabs [--close] [--json]: list Risa's ended iTerm2 tabs; --close closes them`,
      );
      return;
    } else {
      console.error(`tidy: unknown argument ${a} (--yes, --json, --tabs)`);
      process.exit(2);
    }
  }
  if (yes && mode !== "text") {
    console.error("tidy: --yes prints text; drop --json");
    process.exit(2);
  }
  const mainDir =
    process.env.RISA_MAIN ||
    execFileSync("git", ["-C", HERE, "worktree", "list", "--porcelain"], { encoding: "utf8" })
      .split("\n")[0]
      .replace(/^worktree /, "");
  const facts = collectTidyFacts({ main: mainDir });
  if (mode === "facts") return console.log(JSON.stringify(facts, null, 2));
  const lists = tidy(facts);
  if (mode === "json") return console.log(JSON.stringify(lists, null, 2));
  console.log(formatTidy(lists));
  if (!yes) {
    if (lists.safe.length) console.log(`\nNothing changed. ${toolCmd.prd} tidy --yes removes the safe ones.`);
    return;
  }
  console.log("");
  const failed = act(lists.safe, mainDir, lists.ask);
  if (lists.ask.length) {
    const r = spawnSync(
      process.execPath,
      [
        join(HERE, "ask-front.ts"),
        "ask",
        "--topic",
        "tidy",
        "--session",
        "tidy",
        "--report",
        reportText(lists.ask),
        "--unless-same",
      ],
      {
        cwd: mainDir,
        stdio: ["ignore", "inherit", "inherit"],
        env: {
          ...process.env,
          RISA_ASKS_DIR: asksDirOf(mainDir),
        },
      },
    );
    if (r.status !== 0) {
      console.error(`tidy: couldn't file the report (${toolCmd.prd} ask --report)`);
      process.exit(1);
    }
  } else console.log("Nothing to ask about: no report filed.");
  // The last line, by which the dispatcher says how its tidy went (dispatch/step-tidy.ts).
  const { length } = lists.safe;
  if (failed) {
    console.error(`tidy: ${failed} not removed, of ${length} safe`);
    process.exit(1);
  }
  console.log(`tidy: went through ${length} safe`);
}

if (isMain(import.meta.url)) main();
