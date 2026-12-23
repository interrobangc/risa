// What the state tender does on its hub connection beside the facts, each never throwing and never
// closing the hub, its fault logged once per change (a hub below the migration it needs would say it
// every scan):
//
// - scan(db): lists the hub's NEXT_KIND rows and hands them to stageFromHub (hub-rotate.ts) with
//   `hub.url` read at that scan; the tender fact then carries the hubNext and hubNow returned (shown).
//   Nothing when PINNED: a hub URL set by hand at start-up is never staged or promoted.
// - owe() at each connect, then put(db): the tender's lasting row (records kind TENDER_KIND, key the
//   machine's name, { release }); a put that fails (a transient fault, a hub without the records table)
//   is tried again at each call until one succeeds (RISA-1621).
// - send(db, rows): the scanned rows to the turn publisher (`turns`).
import { loadMachineConfig } from "../config/machine.ts";
import { releaseOf } from "../shared/this-release.ts";
import { NEXT_KIND, TENDER_KIND, stageFromHub } from "../store/hub-rotate.ts";
import type { Fact } from "./state-facts.ts";
import { withHubFacts } from "./tender-facts.ts";
import type { Scanned, Scanners } from "./tender-facts.ts";
import { message, scrub } from "./tender-text.ts";

export function tenderHub({
  call,
  turns,
  machine,
  env,
  pinned,
  log,
}: Pick<Scanners, "call" | "turns"> & {
  machine: string;
  env: Record<string, string | undefined>;
  pinned: boolean;
  log: (line: string) => void;
}) {
  let hub: { hubNext: string | null; hubNow: string | null } = { hubNext: null, hubNow: null };
  let hubFault = "";
  let owed = false;
  let tenderFault = "";
  let turnsFault = "";

  return {
    /** The facts as published: the tender fact carrying the hub's fingerprints. */
    shown: (facts: Fact[] | null) => (facts && !pinned ? withHubFacts(facts, hub) : facts),

    async scan(db: any) {
      if (pinned || !db) return;
      let secret = "";
      try {
        const rows = await call(db, "records.list", { kind: NEXT_KIND });
        const row = rows.find((r: any) => typeof r?.record?.password === "string");
        secret = row?.record?.password ?? "";
        let current = null;
        try {
          current = loadMachineConfig({ env })?.hub?.url ?? null;
        } catch {
          // fallback: no readable machine config names no URL to stage against; the scan itself says it
          current = null;
        }
        const next = stageFromHub({ rows, url: current, env });
        if (next.hubNext && next.hubNext !== hub.hubNext)
          log(`staged the hub's next password (fingerprint ${next.hubNext})`);
        if (next.hubNow && hub.hubNow && next.hubNow !== hub.hubNow)
          log(`switched hub.url to the staged password (fingerprint ${next.hubNow})`);
        hub = next;
        hubFault = "";
      } catch (e) {
        const text = message(e);
        const line = `the hub's next password couldn't be read or staged: ${secret ? text.split(secret).join("***") : text}`;
        if (line !== hubFault) log(line);
        hubFault = line;
      }
    },

    owe() {
      owed = true;
    },

    async put(db: any) {
      if (!db || !owed) return;
      try {
        await call(db, "records.put", { kind: TENDER_KIND, key: machine, record: { release: releaseOf() } });
        owed = false;
        tenderFault = "";
      } catch (e) {
        const line = `the tender's row couldn't be put on the hub, trying again each scan: ${message(e)}`;
        if (line !== tenderFault) log(line);
        tenderFault = line;
      }
    },

    async send(db: any, rows: (Scanned & { at: number }) | null) {
      if (!db || !rows) return;
      const faults: string[] = [];
      try {
        await turns({
          ...rows,
          machine,
          call: (op, args) => call(db, op, args),
          log: (line) => faults.push(line),
        });
      } catch (e) {
        faults.push(`the turn publisher failed: ${message(e)}`);
      }
      const line = faults.map(scrub).join("; ");
      if (line && line !== turnsFault) log(line);
      turnsFault = line;
    },
  };
}
