// The tag proposal's rules (tag-rules.ts): the version, the breaking rule, and when it is due.
import { describe, expect, it } from "vitest";
import { breakingSince, closedSince, nextVersion, proposalDue } from "./tag-rules.ts";
import { HOUR, T0 } from "../test-support/tag-fixture.ts";

describe("nextVersion", () => {
  it("takes the next patch, or the next minor below 1.0 and the next major from 1.0 when breaking", () => {
    expect(nextVersion("v0.1.0", false)).toBe("0.1.1");
    expect(nextVersion("v0.4.2", true)).toBe("0.5.0");
    expect(nextVersion("v1.2.3", false)).toBe("1.2.4");
    expect(nextVersion("v1.2.3", true)).toBe("2.0.0");
  });
});

describe("a topic closed since the tag (RISA-5423)", () => {
  it("makes the next version a minor, below a breaking change's from 1.0", () => {
    expect(nextVersion("v0.49.7", false, true)).toBe("0.50.0");
    expect(nextVersion("v1.2.3", false, true)).toBe("1.3.0");
    expect(nextVersion("v1.2.3", true, true)).toBe("2.0.0");
  });

  it("is a finished one with an item landed among the commits, not one finished before", () => {
    const commits = ["abc1234def", "0f0f0f0f0f"];
    const items = [
      { prd: "clinic-hours", commit: "7777777, abc1234" },
      { prd: "old-topic", commit: "9999999" },
      { prd: "still-open", commit: "0f0f0f0" },
      { prd: "no-commit", commit: "" },
    ];
    expect(closedSince(["clinic-hours", "old-topic", "no-commit"], items, commits)).toEqual(["clinic-hours"]);
  });
});

describe("breakingSince", () => {
  it("reads a `!` subject or a BREAKING CHANGE body line, nothing else", () => {
    expect(breakingSince(["feat(ship)!: a new flag"])).toBe(true);
    expect(breakingSince(["fix!: a change"])).toBe(true);
    expect(breakingSince(["fix(ship): a change\n\nBREAKING CHANGE: the flag is gone"])).toBe(true);
    expect(breakingSince(["fix(ship): a change\n\nno BREAKING CHANGE: here", "feat(x): y (ACME-1)"])).toBe(
      false,
    );
    expect(breakingSince([])).toBe(false);
  });
});

describe("proposalDue", () => {
  const fix = (/** @type {string} */ id, /** @type {number} */ ago) => ({ id, title: id, at: T0 - ago });
  const base = { lastTag: "v0.1.0", breaking: false, open: false, notYet: null, now: T0 };

  it("is null with no fixes", () => {
    expect(proposalDue({ ...base, fixes: [] })).toBeNull();
  });

  it("waits until the newest fix has settled an hour", () => {
    expect(proposalDue({ ...base, fixes: [fix("ACME-1", 3 * HOUR), fix("ACME-2", HOUR / 2)] })).toBeNull();
    expect(proposalDue({ ...base, fixes: [fix("ACME-1", 3 * HOUR), fix("ACME-2", HOUR)] })).toEqual({
      version: "0.1.1",
      ids: ["ACME-1", "ACME-2"],
      breaking: false,
    });
  });

  it("is null while a proposal is open", () => {
    expect(proposalDue({ ...base, open: true, fixes: [fix("ACME-1", 2 * HOUR)] })).toBeNull();
  });

  it("is null when a Not yet saw every fix, and due again for one new fix", () => {
    const seen = ["ACME-1", "ACME-2"];
    const old = [fix("ACME-1", 5 * HOUR), fix("ACME-2", 4 * HOUR)];
    expect(proposalDue({ ...base, notYet: seen, fixes: old })).toBeNull();
    expect(
      proposalDue({ ...base, breaking: true, notYet: seen, fixes: [...old, fix("ACME-3", 2 * HOUR)] }),
    ).toEqual({ version: "0.2.0", ids: ["ACME-1", "ACME-2", "ACME-3"], breaking: true });
  });
});
