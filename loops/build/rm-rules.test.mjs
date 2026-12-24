// rm's rules on literal facts (./rm-rules.ts): each refusal alone and in its order, what follows, the branch's
// fate. No repository, stack or session is on disk: a fact a rule reads late is a function here, and the tests
// say which were read.
import { describe, expect, it } from "vitest";
import * as rules from "./rm-rules.ts";

const prefixes = { prd: "prd/", slice: "slice/", plan: "plan/", hotfix: "hotfix/" };

describe("what a name and its branch make it", () => {
  const of = (/** @type {string} */ name, /** @type {string} */ branch, gone = false) =>
    rules.namesOf({ name, branch, gone, prefixes });
  it("gives each kind its record, plan topic and cost topic", () => {
    expect(of("shelf", "prd/shelf")).toMatchObject({
      record: "prd-shelf",
      planTopic: "shelf",
      costTopic: "shelf",
    });
    expect(of("plan-shelf", "plan/shelf")).toMatchObject({ record: "plan-shelf", planTopic: "shelf", costTopic: "shelf" }); // prettier-ignore
    expect(of("hotfix-leak", "hotfix/leak")).toMatchObject({
      record: "hotfix-leak",
      planTopic: "",
      costTopic: "",
    });
    expect(of("shelf-2", "slice/shelf/2")).toMatchObject({ record: "", planTopic: "shelf", costTopic: "" });
    expect(of("odd", "wip")).toMatchObject({ record: "", planTopic: "", costTopic: "", homeTopic: "wip" });
  });
  it("reads a detached plan-<topic> checkout as its planner's, and nothing else detached", () => {
    expect(of("plan-shelf", "")).toMatchObject({ detachedPlan: "shelf", record: "plan-shelf", planTopic: "shelf", costTopic: "shelf" }); // prettier-ignore
    expect(of("shelf", "")).toMatchObject({ detachedPlan: "", record: "" });
  });
  it("has no cost ledger to record with the worktree gone", () => {
    expect(of("shelf", "prd/shelf", true)).toMatchObject({ record: "prd-shelf", costTopic: "" });
  });
});
