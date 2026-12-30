// backlog-calls.mjs: part of `ci` (ci.mjs has the map). The backlog's three commands as CI's
// filing and landing's sweep use them, each a child process on the backlog's front. The client
// (ci-io.mjs) knows none: whoever starts a command joins them to its Io (ci.mjs's main,
// landing/ci-check.ts and landing/ci-ports.ts's trunkSweep).
import { spawnSync } from "node:child_process";
import { join } from "node:path";

import { loadConfig } from "../loops/config/config.ts";
import { TS_HOOK_ARGS } from "../loops/shared/ts-hook-args.ts";
import { flakeTopicFor } from "./findings.mjs";

/**
 * @typedef {{ id: string, commit?: string }} BacklogRow an item as `backlog list --json` prints it
 * @typedef {{ flakeTopic: () => string, fileFindings: (findings: any[], push: boolean) => { filed: { key: string, id: string, created: boolean }[], removed: string[], pushed: boolean | null, missed?: string[], refused?: { id: string, file: string, name: string, detail: string }[], failed?: { id: string, file: string, name: string, detail: string }[], stale?: string | null, unchecked?: boolean } | null, backlogItems: () => BacklogRow[] | null }} BacklogCalls
 * @typedef {import("./ci-io.mjs").Io & Partial<BacklogCalls>} FilingIo the client's Io with the calls
 *   joined; without one, what needs it is not filed or swept, and says so where it matters
 */

const FRONT = join(import.meta.dirname, "..", "loops/commands/backlog-front.ts");

/**
 * What `backlog ARGS` printed on its last line, parsed; null when it failed or can't be read.
 * @param {string[]} args
 * @param {{ timeout: number, input?: string }} opts
 */
function backlogJson(args, opts) {
  const r = spawnSync(process.execPath, [...TS_HOOK_ARGS, FRONT, ...args], { encoding: "utf8", ...opts });
  if (r.status !== 0) return null;
  try {
    return JSON.parse(r.stdout.trim().split("\n").at(-1) ?? "");
  } catch {
    // fallback: null is "can't be read", which the callers handle
    return null;
  }
}

/** The real calls. @returns {BacklogCalls} */
export const backlogCalls = () => ({
  /** The backlog's locked write (`backlog ci-file`). */
  fileFindings: (findings, push) =>
    backlogJson(["ci-file", ...(push ? ["--push"] : [])], {
      input: JSON.stringify({ findings }),
      // A new quarantine entry runs the project's stale-entry check on a scratch tree first.
      timeout: 300_000,
    }),
  /**
   * The topic CI flakes are filed under (flakeTopicFor): the config's backlog.flakeTopic, else
   * read from the registry's topics (`backlog prd list --json`); none read, the default.
   */
  flakeTopic: () => {
    const key = loadConfig().config.backlog?.flakeTopic;
    if (key) return key;
    const rows = backlogJson(["prd", "list", "--json"], { timeout: 60_000 });
    const topics = Array.isArray(rows) ? rows.map((/** @type {any} */ x) => String(x?.topic ?? "")) : [];
    return flakeTopicFor(undefined, topics);
  },
  /** Every item, archived ones too (`backlog list --all --json`); null when it can't be read. */
  backlogItems: () => {
    const rows = backlogJson(["list", "--all", "--json"], { timeout: 60_000 });
    return Array.isArray(rows) ? rows : null;
  },
});
