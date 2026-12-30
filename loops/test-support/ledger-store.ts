// The ledger of the user's words as a command under test reads it: a bare repo standing in for the inbox store, named
// by a machine config of the test's own. The projects and the words are fictional.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { storeFor } from "../store/private-store-write.ts";
import { FIXTURE_CONFIG } from "./config-fixture.mjs";
import { runGroup } from "./test-temp.mjs";

const AT = "2026-11-02T09:00:00.000Z";

/** The standing orders a ledger here holds, by what is wrong with each; `live` and `elsewhere` differ by PROJECT. */
export const ORDERS = { live: "p1", dropped: "p2", elsewhere: "p3", unknown: "p9" };

/** A store under ROOT whose ledger holds ORDERS, PROJECT's own `live` one with no `pastRounds` mark: the env that reads it,
 * and where its remote and the clones made of it are. */
export function ledgerStore(root: string, project: string) {
  const remote = join(root, "ledger.git");
  const made = runGroup("git", ["init", "-q", "--bare", "-b", "main", remote], { encoding: "utf8" });
  if (made.status !== 0) throw new Error(`the ledger's store wasn't made: ${made.stderr}`);
  const clones = join(root, "ledger-clones");
  const keeper = join(root, "keeper");
  mkdirSync(keeper, { recursive: true });
  const config = {
    ...JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8")),
    name: "keeper",
    inbox: { repo: remote },
  };
  writeFileSync(join(keeper, "risa.json"), JSON.stringify(config));
  const machine = join(root, "ledger-machine.json");
  writeFileSync(machine, JSON.stringify({ repos: [{ path: keeper }] }));
  const env = {
    RISA_MACHINE_CONFIG: machine,
    RISA_INBOX_STORE: clones,
    GIT_AUTHOR_NAME: "Ledger Test",
    GIT_AUTHOR_EMAIL: "ledger@example.invalid",
    GIT_COMMITTER_NAME: "Ledger Test",
    GIT_COMMITTER_EMAIL: "ledger@example.invalid",
  };
  const by = { machine: "galley", project: "keeper", session: "backlog" };
  const pref = (id: string, scope: string, droppedAt: string | null = null) => ({
    id,
    text: "keep the ovens going",
    scope,
    at: AT,
    by,
    droppedAt,
  });
  const prefs = [
    pref(ORDERS.live, project),
    pref(ORDERS.dropped, "all", AT),
    pref(ORDERS.elsewhere, "somewhere-else"),
  ];
  storeFor(remote, { env: { ...process.env, ...env } }).write(
    "fleet-ledger.json",
    () => JSON.stringify({ v: 1, seq: prefs.length, prefs }),
    "ledger",
    { log: () => {} },
  );
  return { env, remote, clones };
}
