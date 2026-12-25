// What attention's reports and signals need of others (ReportPorts, FilePorts): the messages' send, the run
// log, the backlog's notices and git's word on a release. A program that loads this stops on a broken
// config with one line and exit 2 (message-send.ts).
import { spawnSync } from "node:child_process";
import { signalReport as signalWith } from "../attention/door.ts";
import type { FilePorts } from "../attention/door.ts";
import { appendEvent, readRunLog } from "../landing/door.ts";
import { sendNotices } from "./backlog-notices.ts";
import { send } from "./message-send.ts";

export const reportPorts: FilePorts = {
  send,
  log: { read: readRunLog, append: appendEvent },
  notices: (list) => sendNotices(list, () => {}),
  released(commit, version, repo) {
    const args = ["-C", repo, "merge-base", "--is-ancestor", commit, `v${version}`];
    const { status } = spawnSync("git", args);
    // Any other exit: the commit or the tag isn't in this checkout.
    return status === 0 ? true : status === 1 ? false : null;
  },
};

/** Attention's signal with its ports: what reports a fault the machinery sees itself. Never throws. */
export const signalReport = (
  signal: Parameters<typeof signalWith>[0],
  opts: Omit<Parameters<typeof signalWith>[1], "ports"> = {},
) => signalWith(signal, { ...opts, ports: reportPorts });
