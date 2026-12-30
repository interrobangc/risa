// The orchestrator's model at its two callers (fix-lander slice 12, RISA-1884): the
// dispatcher's start line (sessionLine, on dispatch-fixture.mjs's repo with a machine config
// naming `sessions.landerModel`) and the opener's facts (commands/start-facts.ts). All fictional: a bakery project, topic `crust`.
// Tests ./lander-model.ts through both.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { sessionLine } from "../dispatch.mjs";
import { calls, ok, openCalls, root, setRows, useDispatchRepo } from "../dispatch/dispatch-fixture.mjs";
import { rowFacts } from "../commands/start-facts.ts";
import { startChoice } from "../sessions/start-choice.ts";
import { testTempDir } from "../test-support/test-temp.mjs";

const FLAGGED = { topic: "crust", flags: ["standing", "lander"] };
const PLAIN = { topic: "crust", flags: ["standing"] };
const FABLE_ROW = { topic: "crust", flags: ["builder", "builder-fable"] };

describe("sessionLine's orchestrator model", () => {
  const s = /** @type {const} */ ({ kind: "prd", topic: "t", dir: "/l/t", wrapper: "/b/session.sh" });
  it("names the model passed, and opus with none, as before", () => {
    expect(sessionLine({ ...s, agent: { cli: "claude", model: "sonnet" } })).toContain(
      "-- --model sonnet --remote-control prd-t ",
    );
    expect(sessionLine(s)).toBe(
      `cd /l/t && /b/session.sh prd-t --auto --managed -- --model opus --remote-control prd-t "$(/b/prompt.sh orchestrator t --auto)"`,
    );
  });
});

describe("the dispatcher's start of an orchestrator", () => {
  useDispatchRepo();
  const machine = () => {
    const file = join(root, "machine-lander.json");
    writeFileSync(file, JSON.stringify({ repos: [], sessions: { landerModel: "sonnet" } }));
    return { RISA_MACHINE_CONFIG: file, STUB_NEW_MAKE: "1" };
  };
  /** The start's session.sh arguments: its background launch, no tab. */
  const startLine = (/** @type {Record<string, any>} */ row) => {
    setRows([{ state: "planned", waiting: 5, ...row }]);
    const out = ok(["--once"], machine());
    expect(out).toMatch(/^\S+Z start crust/);
    expect(openCalls()).toEqual([]);
    const started = calls("session");
    expect(started).toHaveLength(1);
    return started[0];
  };

  it("a flagged topic's start line carries the machine's model", () => {
    expect(startLine(FLAGGED)).toContain(
      "--model-by row --headless -- --model sonnet --remote-control prd-crust ",
    );
  });

  it("a builder-fable topic's start line names Fable (RISA-5141)", () => {
    expect(startLine(FABLE_ROW)).toContain(
      "--model-by row --headless -- --model fable --remote-control prd-crust ",
    );
  });

  it("an unflagged topic's is today's line, byte for byte", () => {
    const line = startLine(PLAIN);
    // sessionLine's background line as session.sh gets it: after its folder and wrapper, the
    // prompt the stub prompt.sh prints (nothing).
    const head = "cd /d && /w/session.sh ";
    const full = sessionLine({
      kind: "prd",
      topic: "crust",
      dir: "/d",
      wrapper: "/w/session.sh",
      headless: true,
    });
    expect(full.startsWith(head)).toBe(true);
    expect(line).toBe(full.slice(head.length).replace(/"\$\(.*\)"$/, ""));
    expect(line).toContain("-- --model opus --remote-control prd-crust ");
  });
});

describe("the opener's orchestrator model", () => {
  /** The opener's facts and choice for crust on RECORD, its row's flags FLAGS, the machine's key KEY; READS row reads. */
  const opener = (
    /** @type {any} */ record,
    /** @type {string[] | null} */ flags,
    /** @type {string | undefined} */ key = undefined,
  ) => {
    const main = testTempDir("lander-callers-");
    const file = join(main, "machine.json");
    writeFileSync(file, JSON.stringify({ repos: [], ...(key ? { sessions: { landerModel: key } } : {}) }));
    const env = { ...process.env, RISA_MACHINE_CONFIG: file };
    const row = rowFacts(
      { kind: "prd", topic: "crust", main, record },
      // No flags handed in and no registry there: the row doesn't read.
      { env, ...(flags ? { flags } : {}) },
    );
    return startChoice({ kind: "prd", when: "reopen", ...row });
  };

  it("a lander topic takes the machine's key over its saved model; handed back, the usual one", () => {
    expect(opener({ lander: "open", model: "haiku" }, FLAGGED.flags, "sonnet")).toMatchObject({
      model: "sonnet",
    });
    expect(opener({ landerBack: 3, model: "sonnet" }, FLAGGED.flags, "sonnet")).toMatchObject({
      model: "opus",
    });
  });

  it("with no key set a lander topic keeps its saved model, and builder-fable's Fable wins over it", () => {
    expect(opener({ model: "haiku" }, FLAGGED.flags)).toMatchObject({ model: "haiku" });
    expect(opener({ model: "haiku" }, [...FLAGGED.flags, "builder-fable"])).toMatchObject({
      model: "fable",
      by: "row",
    });
  });
});
