// The session list's facts (offload-hub-turns-2, RISA-4085): one `presence` fact per live
// session, which fleet_read.session_list (db/migrations/023-session-list.sql) reads.
//
// - presenceFacts(rows, project, { machine, store, sessions, accounts, home }): one fact of
//   kind `presence` per activity row of PROJECT, keyed `<project>/<name>`: { id, project,
//   session, run, tool, model, liveModel, account, context, store, presence, since, userAt }. id is
//   `<machine>/<project>/<name>`; run its program's id for the row's run
//   (providers' door, null without one, or for a program this release doesn't know), as messaging's turn-publish.ts numbers runs; tool the row's
//   cli or `claude`; account, for a Claude row, the `account` of the session fact (SESSIONS,
//   scanSessions') with the row's pid, for a Codex row the name in ACCOUNTS whose folder is the
//   row's configDir (state-scan.ts accountOf), else null (and null without one); context the row's context use as
//   given; model and liveModel the row's (what it was started with, and the full id it runs on now); store STORE (the project's storeNameOf); presence and since the row's state and since; userAt when the user last typed
//   there, null with no such time.
import { homedir } from "node:os";
import type { MachineAccount } from "../config/machine.ts";
import { adapterFor, onOwnAccount, programOf, unknownProgram } from "../providers/door.ts";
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
    const own = onOwnAccount(r);
    const run = unknownProgram(r) ? null : adapterFor(r).wrote.run(r);
    let account: string | null;
    if (own) {
      // No config dir names no account: accountOf's default is a listed one's, not this program's.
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
        tool: programOf(r),
        model: r.model ?? null,
        liveModel: r.liveModel ?? null,
        account,
        context: r.context ?? null,
        store,
        presence: r.state ?? null,
        since: r.since ?? null,
        userAt: r.userAt ?? null,
      },
    };
  });
}
