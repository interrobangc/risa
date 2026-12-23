#!/usr/bin/env node
// `risa workspace`: the front of fleet's workspace command (loops/fleet/workspace.ts). It hands in what
// fleet may not know: whether the machine is busy, whether a checkout is marked to stay down, the
// dispatcher running there, where sessions keeps its state, and the run log's rename.
//
//   risa workspace migrate --dry-run   the plan: the fleet folder, each project's
//       `from -> to` or `already there`, each step, what would refuse a real run now
//       (the plan's problems and blockers, each ending with the command that clears it)
//       and the other files that name an old path; changes nothing, exit 0
//   risa workspace migrate             the move: with any problem or blocker (with a
//       journal, the plan is the journal's and each project is checked at whichever of its
//       paths exists) each is printed and nothing changes, exit 1; else every step runs (a
//       failure names the step and its error, the journal stays, exit 1), then what is left
//       for the user: per moved project `risa recover` and `risa service restart <name>`
//       per service, the Claude folders left behind or not moved, the files still naming an
//       old path, the fleet folder's one trust prompt; the journal goes, exit 0. Nothing to
//       move: the fleet folder's CLAUDE.md alone is written, exit 0.
//       RISA_WORKSPACE_STOP_AFTER=<step id> (tests): exit 3 after that step, journal kept.
//   risa workspace add <git url> [--name <name>] [--yes]
//       clone a project into a holding folder of its own (~/.risa/incoming/, on the fleet folder's
//       filesystem), show its Claude hooks, and on a yes (typed at a terminal, or
//       --yes, never --yes inside a Claude session) rename it into the fleet folder,
//       register it in the machine config ({ path, work: true }) and rewrite the fleet
//       folder's CLAUDE.md; a refusal or a no removes the holding folder, exit 1
//
// Run it from the home folder: there no project's pin applies, so the release the `risa`
// link points at runs; inside a project pinned to an older release the word is unknown.
import { lockHolder, pathsOf, stayDownMark } from "../dispatch/door.ts";
import { workspaceMain } from "../fleet/door.ts";
import { SESSION_STATE } from "../sessions/door.ts";
import { isMain } from "../shared/is-main.mjs";
import { runLogIn } from "../shared/run-log-path.ts";
import { machineBusy } from "./machine-busy.ts";
import { renameTranscripts } from "./run-log.ts";

/** The dispatcher running in the checkout at DIR, and the command that stops it, or null. */
const dispatcher = (dir: string) => {
  const pid = lockHolder(pathsOf(dir).lock);
  return pid ? { pid, stop: "risa dispatch --stop" } : null;
};

if (isMain(import.meta.url))
  process.exitCode = workspaceMain(process.argv.slice(2), {
    readers: { busy: (env) => machineBusy({ env }), stayDown: stayDownMark, dispatcher },
    sessionState: SESSION_STATE,
    renameInRunLog: (loops, moved) => renameTranscripts(runLogIn({}, loops), moved),
  });
