// The words a unit file is written in, for the watchdog's job (autostart.ts) and the dispatcher's
// service unit (dispatch's own): the program it runs, each host's quoting, and what both units share.
// Reads nothing.
import { dirname, join } from "node:path";

/** The seconds between two runs of the watchdog's job. */
export const INTERVAL_SECS = 300;
/**
 * The launchd ProcessType of both units (RISA-4891). Every process a unit starts inherits its
 * priority, detached ones included (the claude daemon, its sessions, the jobs), and nothing lifts
 * it later: Background held them all at priority 4, several times slower on a busy machine.
 */
export const PROCESS_TYPE = "Standard";
/** A text inside a plist's element. Pure. */
export const xml = (s: string) =>
  s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

/** A word systemd reads as one: quoted, with \\ and " escaped (and $, for a command line). Pure. */
export const unitWord = (s: string, command = false) => {
  const q = s.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
  return `"${command ? q.replaceAll("$", "$$$$") : q}"`;
};
/** systemd's specifiers (%) taken literally. Pure. */
export const unitText = (s: string) => s.replaceAll("%", "%%");
/** A path as one word of an ExecStart line. Pure. */
export const execWord = (path: string) => unitText(unitWord(path, true));
/** The bin/risa of the release whose loops/ folder TOOL is. Pure. */
export const risaBin = (tool: string) => join(dirname(tool), "bin", "risa");
