// The steps past a merge (land-after.ts) on values: their order, what each record covers, what a
// resume doesn't repeat, and the ends. loops/land-resume.test.mjs cuts real landings off.
import { describe, expect, it } from "vitest";

import {
  installRefusal,
  installsNothing,
  landAfter,
  needsInstall,
  restartSkip,
  stepsAfter,
} from "./land-after.ts";

const PR = {
  path: "pr",
  branch: "prd/garden",
  kind: "prd",
  number: "7",
  code: true,
  report: true,
  flakes: true,
  resume: false,
  noticed: false,
  splitsFiled: false,
  quarantined: false,
};
/** landAfter's answer, and every act in order; ANSWERS are what the asked ones say. */
const run = async (landed, from = "mark", answers = {}, queued = false) => {
  const did = [];
  const says = {
    quarantineQueues: false,
    devSync: true,
    fileFlakes: true,
    dropJournal: true,
    flakeRetry: "",
    ...answers,
  };
  const acts = new Proxy(
    { resumeCommand: "risa land --resume prd/garden" },
    {
      get: (own, name) =>
        own[name] ??
        ((...args) => {
          did.push([name, ...args].join(" "));
          return says[name];
        }),
    },
  );
  return { result: await landAfter({ ...PR, ...landed }, from, acts, queued), did };
};
const END = [
  "staleQuarantine",
  "topicDone",
  "install",
  "landed",
  "owedRun",
  "services",
  "dropJournal",
  "codeRabbit",
  "nextSteps",
];
const exit = (code) => ({ outcome: "go", values: { exit_code: code } });

describe("the steps past the merge", () => {
  it("a PR's, each recorded just before it runs, then what follows them all", async () => {
    const { result, did } = await run({});
    expect(did).toEqual([
      ...["record mark", "mark", "record to-test", "report", "record notice", "notice", "note noticed"],
      ...["record dev-sync", "flakeRetry", "devSync", "dropQuarantine", "record flakes", "fileFlakes"],
      ...["record splits", "fileSplits", "note splitsFiled", ...END],
    ]);
    expect(result).toEqual(exit("0"));
  });

  it("a local one syncs nothing; a hotfix marks its items, a plan neither splits nor marks a topic", async () => {
    expect(stepsAfter("local")).toEqual(["mark", "to-test", "notice", "flakes", "splits"]);
    expect((await run({ path: "local", kind: "hotfix" })).did).toContain("hotfixItems");
    const plan = (await run({ path: "local", kind: "plan", code: false, flakes: false })).did;
    for (const act of [
      "devSync",
      "fileSplits",
      "topicDone",
      "hotfixItems",
      "notice",
      "fileFlakes",
      "codeRabbit",
    ])
      expect(plan).not.toContain(act);
  });

  it("steps with nothing to do, in a row, share the first one's record", async () => {
    const { did } = await run({ path: "local", kind: "plan", code: false, flakes: false });
    expect(did.filter((d) => /^(record|pass)/.test(d))).toEqual([
      ...["record mark", "record to-test", "pass notice", "pass flakes", "pass splits"],
    ]);
  });
});

describe("a resume", () => {
  it.each(["mark", "to-test", "notice", "dev-sync", "flakes", "splits"])("enters at %s", async (step) => {
    const { did } = await run({ resume: true }, step);
    expect(did[0]).toBe(`record ${step}`);
    expect(did.slice(-END.length)).toEqual(END);
  });

  it("doesn't post, file or drop again what the journal says ran", async () => {
    const { did } = await run({ resume: true, noticed: true, splitsFiled: true, quarantined: true });
    for (const act of ["notice", "fileSplits", "dropQuarantine", "quarantineQueues"])
      expect(did).not.toContain(act);
    expect(did).toContain("say notice: its step ran before the cut-off");
    expect(did).toContain("say splits: its step ran before the cut-off");
  });

  it("stops at dev-sync for the landing queue when the quarantine's commit is owed, and goes on from there", async () => {
    const first = await run({ resume: true }, "dev-sync", { quarantineQueues: true });
    expect(first.result).toEqual({ outcome: "go", values: { queue: "quarantine" } });
    expect(first.did).toEqual(["record dev-sync", "quarantineQueues"]);
    const second = await run(
      { resume: true, quarantined: true },
      "dev-sync",
      { quarantineQueues: true },
      true,
    );
    expect(second.did).toContain("devSync");
    expect(second.result).toEqual(exit("0"));
  });

  it("a step its path doesn't have is a refusal, nothing done", async () => {
    const { result, did } = await run({ path: "local" }, "dev-sync");
    expect(result).toMatchObject({ outcome: "refuse", cause: "resume", exit: 1 });
    expect(did).toEqual([]);
  });
});

describe("how it ends", () => {
  it("a stopped dev-sync refuses with the way on, the flakes named, nothing after it run", async () => {
    const { result, did } = await run({}, "mark", { devSync: false, flakeRetry: "risa ci file" });
    expect(result).toMatchObject({ outcome: "refuse", cause: "queue", exit: 1 });
    expect(result.why).toContain("PR #7 is merged on GitHub");
    expect(result.why).toContain("risa land --resume prd/garden");
    expect(result.why).toContain("then files the flakes: `risa ci file`)");
    expect(did.at(-1)).toBe("devSync");
  });

  it("5 with flakes unfiled, all else done; 3 with the journal's record left", async () => {
    const flakes = await run({}, "mark", { fileFlakes: false });
    expect(flakes.result).toEqual(exit("5"));
    expect(flakes.did.slice(-END.length)).toEqual(END);
    const left = await run({}, "mark", { dropJournal: false, fileFlakes: false });
    expect(left.result).toEqual(exit("3"));
    expect(left.did).not.toContain("nextSteps");
  });
});

describe("the main checkout past a landing", () => {
  const LANDED = "a".repeat(40);
  const no = () => false;
  const yes = () => true;

  it("restarts services only on the trunk, at or past the landed commit", () => {
    const at = { landed: LANDED, head: LANDED, ref: "refs/heads/main", holds: no };
    expect(restartSkip(at, "main")).toBe("");
    expect(restartSkip({ ...at, head: "b", holds: yes }, "main")).toBe("");
    expect(restartSkip({ ...at, head: "b" }, "main")).toContain("isn't at the landed tip aaaaaaa");
    expect(restartSkip({ ...at, ref: "HEAD" }, "main")).toContain("isn't on main");
  });

  it("installs only when a manifest changed and the checkout is safe", () => {
    expect(needsInstall(["web/package.json"])).toBe(true);
    expect(needsInstall(["pnpm-lock.yaml"])).toBe(true);
    expect(needsInstall(["web/pnpm-lock.yaml", "docs/package.json.md"])).toBe(false);
    expect([" true ", ":", "exit 0", "pnpm install"].map(installsNothing)).toEqual([true, true, true, false]);
    const at = { branch: "main", holds: yes, status: () => "" };
    expect(installRefusal(at, LANDED, "main")).toBe("");
    expect(installRefusal({ ...at, branch: "x" }, LANDED, "main")).toBe("it isn't on main");
    expect(installRefusal({ ...at, holds: no }, LANDED, "main")).toContain("landed tip aaaaaaa");
    expect(installRefusal({ ...at, status: () => null }, LANDED, "main")).toContain("couldn't read");
    expect(installRefusal({ ...at, status: () => " M package.json" }, LANDED, "main")).toContain(
      "uncommitted",
    );
  });
});
