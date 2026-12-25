// The account mode in force on a machine (RISA-2660), from the fleet's row (providers' fleet-mode.ts) and
// the machine's own setting (`accountMode` in the machine config). Pure, with no imports.
//
// A fleet lock wins over everything; else the machine's own setting; else the fleet's mode; else
// `balanced`. With the fleet's row unread (the hub can't serve) the machine's setting stands, marked
// `unread`: a lock can't be ruled out, so a caller starts nothing and moves no lane.

/** The modes, as the fleet's row may hold them (providers' fleet-mode.ts checks a row against the same). */
export const ACCOUNT_MODES = ["balanced", "round-robin", "machine-locked", "fleet-locked"] as const;
export type AccountModeName = (typeof ACCOUNT_MODES)[number];
/** What a machine may set for itself: a fleet lock is the fleet's alone. */
export type MachineMode = Exclude<AccountModeName, "fleet-locked">;

export type ModeInForce = {
  mode: AccountModeName;
  /** The account a fleet lock names; null in every other mode. */
  account: string | null;
  from: "fleet" | "machine" | "default";
  /** The fleet's row couldn't be read. */
  unread: boolean;
};

export function modeInForce({
  fleet,
  machine,
}: {
  /** The fleet's row, null with none, "unread" when the hub can't serve. */
  fleet: { mode: AccountModeName; account?: string } | null | "unread";
  /** The machine's own setting, or null. */
  machine: MachineMode | null;
}): ModeInForce {
  const unread = fleet === "unread";
  const row = fleet === "unread" ? null : fleet;
  if (row?.mode === "fleet-locked")
    return { mode: "fleet-locked", account: row.account ?? null, from: "fleet", unread };
  if (machine) return { mode: machine, account: null, from: "machine", unread };
  if (row) return { mode: row.mode, account: null, from: "fleet", unread };
  return { mode: "balanced", account: null, from: "default", unread };
}

/** MODE in a line: the mode, a lock's account, and whose setting it is. */
export function modeText(m: ModeInForce): string {
  const from =
    m.from === "fleet" ? "the fleet's" : m.from === "machine" ? "this machine's own" : "the default";
  const head = m.mode === "fleet-locked" ? `fleet-locked to ${m.account}` : m.mode;
  return `${head} (${from}${m.unread ? "; the fleet's couldn't be read: the hub can't serve" : ""})`;
}
