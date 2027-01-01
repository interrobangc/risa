// What Claude Code wrote of a session, by how it is asked for (../transcripts.ts).
import { readFileSync } from "node:fs";
import { claudeProjects, projectFolder } from "./home.ts";
import type { Written } from "../transcripts.ts";
import { agentRunOf, refusedIn } from "./agent-run.ts";
import { entriesAfter, saidIn } from "./entries.ts";
import {
  agentLog,
  agentLogs,
  branchOf,
  described,
  folders,
  has,
  homeOf,
  logs,
  roots,
  runOf,
  titleOf,
  under,
} from "./logs.ts";
import { follow } from "./move.ts";
import { loginSignsOf, modelOf, notifiedAtOf, sizeOf, tailOf, turnsAfter } from "./turns.ts";
import { openingOf, usageOf } from "./usage.ts";

const logOf = (transcript: unknown) => (typeof transcript === "string" && transcript ? transcript : null);

export const wrote: Written = {
  run({ transcript }) {
    const log = logOf(transcript);
    return log && runOf(log);
  },
  model({ transcript }) {
    const log = logOf(transcript);
    return log && modelOf(log);
  },
  turnsFile: ({ transcript }) => logOf(transcript),
  turnFiles: null,
  turns: turnsAfter,
  entries: entriesAfter,
  said: saidIn,
  tail: tailOf,
  size: sizeOf,
  loginSigns(file) {
    const home = homeOf(file);
    return home ? { ...loginSignsOf(file), home } : null;
  },
  notifiedAt: notifiedAtOf,
  agentLog,
  agentRun: (file, text = readFileSync(file, "utf8")) => agentRunOf(text),
  refused: (file, ask, text = readFileSync(file, "utf8")) => refusedIn(text, ask),

  root: claudeProjects,
  roots,
  folderName: projectFolder,
  folders,
  logs,
  loose: () => [],
  under,
  agentLogs,
  has,

  // The log's folder says where it ran.
  place: (log, { whole = true } = {}) => ({ cwd: null, branch: branchOf(log, whole) }),
  opening: openingOf,
  usage: (log, text = readFileSync(log, "utf8")) => usageOf(text, log),
  described,
  title: titleOf,
  follow,
};
