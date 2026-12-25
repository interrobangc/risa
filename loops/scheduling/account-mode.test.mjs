// The account mode in force on a machine (account-mode.ts, RISA-2660): the fleet's row against the
// machine's own setting. Pure: values in, a value out.
import { describe, expect, it } from "vitest";
import { FLEET_MODES } from "../providers/fleet-mode.ts";
import { ACCOUNT_MODES, modeInForce, modeText } from "./account-mode.ts";

describe("modeInForce", () => {
  it("knows the modes the fleet's row may hold", () => {
    expect([...ACCOUNT_MODES]).toEqual([...FLEET_MODES]);
  });

  it("a fleet lock beats a machine's own setting", () => {
    expect(
      modeInForce({ fleet: { mode: "fleet-locked", account: "personal" }, machine: "machine-locked" }),
    ).toEqual({ mode: "fleet-locked", account: "personal", from: "fleet", unread: false });
  });

  it("a machine's own setting beats any other fleet mode", () => {
    expect(modeInForce({ fleet: { mode: "balanced" }, machine: "round-robin" })).toEqual({
      mode: "round-robin",
      account: null,
      from: "machine",
      unread: false,
    });
    expect(modeInForce({ fleet: { mode: "round-robin" }, machine: "balanced" })).toMatchObject({
      mode: "balanced",
      from: "machine",
    });
  });

  it("with no setting of its own a machine follows the fleet's", () => {
    for (const mode of /** @type {const} */ (["balanced", "round-robin", "machine-locked"]))
      expect(modeInForce({ fleet: { mode }, machine: null })).toEqual({
        mode,
        account: null,
        from: "fleet",
        unread: false,
      });
  });

  it("no setting anywhere is balanced, from the default", () => {
    expect(modeInForce({ fleet: null, machine: null })).toEqual({
      mode: "balanced",
      account: null,
      from: "default",
      unread: false,
    });
  });

  it("an unread fleet row answers the machine's setting, marked unread", () => {
    expect(modeInForce({ fleet: "unread", machine: "machine-locked" })).toEqual({
      mode: "machine-locked",
      account: null,
      from: "machine",
      unread: true,
    });
    expect(modeInForce({ fleet: "unread", machine: null })).toMatchObject({
      mode: "balanced",
      from: "default",
      unread: true,
    });
  });

  it("says a lock's account and whose setting it is", () => {
    const text = modeText(
      modeInForce({ fleet: { mode: "fleet-locked", account: "personal" }, machine: null }),
    );
    expect(text).toContain("personal");
    expect(text).toContain("fleet");
  });
});
