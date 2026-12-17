// The session list's facts (offload-hub-turns-2, RISA-4085): one `presence` fact per live
// session, which fleet_read.session_list (db/migrations/023-session-list.sql) reads.
//
// - presenceFacts(rows, project, { machine, store, sessions, accounts, home }): one fact of
//   kind `presence` per activity row of PROJECT, keyed `<project>/<name>`: { id, project,
//   session, run, tool, model, account, context, store, presence, since }. id is
//   `<machine>/<project>/<name>`; run the row's sessionId for a Codex row, else its transcript's
//   file name less `.jsonl` (null without one), as turn-publish.ts numbers runs; tool the row's
//   cli or `claude`; account, for a Claude row, the `account` of the session fact (SESSIONS,
//   scanSessions') with the row's pid, for a Codex row the name in ACCOUNTS whose folder is the
//   row's configDir (state-scan.ts accountOf), else null (and null without one); context the row's context use as
//   given; store STORE (the project's storeNameOf); presence and since the row's state and since.
import { homedir } from "node:os";
import { isCodex } from "../sessions/headless.ts";
import type { MachineAccount } from "../config/machine.ts";
import { claudeRunOf } from "../sessions/transcript-tail.ts";
import { accountOf } from "./state-scan.ts";

type Row = Record<string, any>;

export function presenceFacts(
  rows: Row[],
  project: string,
  {
    machine,
    store,
    sessions,
    accounts = [],
    home = homedir(),
  }: {
    machine: string;
    store: string;
    sessions: { pid: number; account?: string | null }[];
    accounts?: MachineAccount[];
    home?: string;
  },
) {
  return rows.map((r) => {
    const codex = isCodex(r);
    const run = codex
      ? (r.sessionId ?? null)
      : typeof r.transcript === "string" && r.transcript
        ? claudeRunOf(r.transcript)
        : null;
    let account: string | null;
    if (codex) {
      // No config dir names no account: accountOf's default (~/.claude) is Claude's, not Codex's.
      const found = r.configDir ? accountOf(r.configDir, accounts, home) : null;
      account = accounts.some((a) => a.name === found) ? found : null;
    } else account = sessions.find((s) => Number(s.pid) === Number(r.pid))?.account ?? null;
    return {
      kind: "presence",
      key: `${project}/${r.name}`,
      fact: {
        id: `${machine}/${project}/${r.name}`,
        project,
        session: r.name,
        run,
        tool: r.cli ?? "claude",
        model: r.model ?? null,
        account,
        context: r.context ?? null,
        store,
        presence: r.state ?? null,
        since: r.since ?? null,
      },
    };
  });
}
