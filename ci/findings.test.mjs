// What a CI failure says in the backlog (findings.mjs): the trunk's failures and a verdict's flakes
// as findings, and the topic flakes go under. The commands that file them: blame.test.mjs and
// ci-file.test.mjs.
import { describe, expect, it } from "vitest";

import { devFindings, flakeTopicFor, sortFlakes } from "./findings.mjs";
import { findingKey } from "./finding-key.mjs";
import { tierData } from "./tier-data.mjs";

const UNIT = "scripts/loops/a.test.mjs";
const flake = { job: "unit", file: UNIT, name: "one", brake: false };

describe("the trunk's failures", () => {
  it("name the trunk, the brake and who found them", () => {
    const test = { job: "unit", file: UNIT, name: "one" };
    const placed = { ...test, key: findingKey(test), brake: true };
    const [found] = devFindings([placed], { branch: "b", topic: "t" });
    expect(found).toMatchObject({ key: placed.key, prd: "t", quarantine: null });
    expect(found?.title).toBe(`CI: ${UNIT}: one fails on dev`);
    expect(found?.note).toBe("Fails on dev too (a brake); found by b.");
    expect(devFindings([], { branch: "b" })).toEqual([]);
  });
});

describe("a verdict's flakes", () => {
  it("file one finding for a flake two jobs saw", () => {
    const out = sortFlakes([flake, { ...flake, job: "other" }], [], { branch: "b" });
    expect(out.findings).toHaveLength(1);
  });

  it("file a browser check's with no quarantine entry", () => {
    const spec = tierData().browserCheckFile("sign-in");
    const { findings } = sortFlakes([{ job: "browser", file: spec, name: null, brake: false }], [], {
      branch: "rc/1",
    });
    expect(findings[0]?.quarantine).toBeNull();
    expect(findings[0]?.note).toContain("a browser check is filed, never quarantined");
  });

  it("quote the failure's message, and a test with none adds nothing", () => {
    const message = "AssertionError: expected 812 to be below 500\n  at search.test.ts:40";
    const [filed] = sortFlakes([{ ...flake, message }], [], { branch: "b" }).findings;
    expect(filed.note).toContain("; found by b. First failure: AssertionError: expected 812");
    const [bare] = sortFlakes([flake], [], { branch: "b" }).findings;
    expect(bare.note).not.toContain("First failure");
  });
});

describe("the flake topic (RISA-1875)", () => {
  const topicOf = (/** @type {string} */ topic) =>
    sortFlakes([flake], [], { branch: "b", topic }).findings[0].prd;

  it("is the config's key, else fixes-test, else fixes-tooling from the registry", () => {
    expect(topicOf(flakeTopicFor("fixes-flaky", ["fixes-test"]))).toBe("fixes-flaky");
    expect(topicOf(flakeTopicFor(undefined, ["fixes-bug", "fixes-tooling", "fixes-test"]))).toBe(
      "fixes-test",
    );
    expect(topicOf(flakeTopicFor(undefined, ["fixes-bug"]))).toBe("fixes-tooling");
  });
});
