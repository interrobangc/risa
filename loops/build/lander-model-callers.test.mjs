// The orchestrator's model at its two callers (fix-lander slice 12, RISA-1884): the
// dispatcher's start line (sessionLine, on dispatch-fixture.mjs's repo with a machine config
// naming `sessions.landerModel`) and the opener's arguments (orchestratorModelFor, its row
// reader injected). All fictional: a bakery project, topic `crust`.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { sessionLine } from "../dispatch.mjs";
import { orchestratorModel } from "./lander-model.ts";
import { calls, ok, openCalls, root, setRows, useDispatchRepo } from "../dispatch/dispatch-fixture.mjs";
import { chooseCommand, orchestratorModelFor } from "../sessions/open-choice.ts";

const FLAGGED = { topic: "crust", flags: ["standing", "lander"] };
const PLAIN = { topic: "crust", flags: ["standing"] };
const FABLE_ROW = { topic: "crust", flags: ["builder", "builder-fable"] };

describe("sessionLine's orchestrator model", () => {
  const s = /** @type {const} */ ({ kind: "prd", topic: "t", dir: "/l/t", wrapper: "/b/session.sh" });
  it("names the model passed, and opus with none, as before", () => {
    expect(sessionLine({ ...s, model: "sonnet" })).toContain("-- --model sonnet --remote-control prd-t ");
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
    expect(startLine(FLAGGED)).toContain("-- --model sonnet --remote-control prd-crust ");
  });

  it("a builder-fable topic's start line names Fable (RISA-5141)", () => {
    expect(startLine(FABLE_ROW)).toContain("-- --model fable --remote-control prd-crust ");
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
  const base = {
    dir: "/w/.loops/crust",
    branch: "prd/crust",
    conversation: true,
    runThrough: true,
    wrapper: "/o/session.sh",
  };
  const project = (/** @type {string | undefined} */ model) => (model ? { lander: { model } } : {});
  /** A row reader counting its calls; THROWS: it fails as a down hub's read does. */
  const reader = (/** @type {unknown} */ row, throws = false) => {
    const fn = () => {
      fn.calls++;
      if (throws) throw new Error("hub down");
      return row;
    };
    fn.calls = 0;
    return fn;
  };
  /** @param {Record<string, any>} record @param {Record<string, any>} opts */
  const opener = (record, opts) =>
    chooseCommand({
      ...base,
      record,
      orchestrator: orchestratorModelFor("crust", "/w", record, {
        row: () => null,
        orchestratorModel,
        ...opts,
      }),
    }).command;

  it("a flagged topic's closer takes the key; handed back, opus; unflagged, its saved model", () => {
    const opts = { config: project("sonnet"), machine: null };
    expect(opener({ managed: true, lander: "open" }, { ...opts, row: reader(FLAGGED) })).toContain(
      "--model sonnet --permission-mode",
    );
    expect(
      opener({ managed: true, lander: "open", landerBack: 3 }, { ...opts, row: reader(FLAGGED) }),
    ).toContain("--model opus --permission-mode");
    expect(opener({ managed: true, landerBack: 3 }, { ...opts, row: reader(FLAGGED) })).toContain(
      "--model opus --permission-mode",
    );
    expect(opener({ managed: true, model: "haiku" }, { ...opts, row: reader(PLAIN) })).toContain(
      "--model haiku --permission-mode",
    );
  });

  it("a builder-fable topic reopens on Fable with no key set, over its saved model (RISA-5141)", () => {
    const opts = { config: project(undefined), machine: null };
    for (const record of [{}, { model: "opus" }, { model: "fable" }, { managed: true, model: "sonnet" }])
      expect(opener(record, { ...opts, row: reader(FABLE_ROW) })).toContain(
        "--model fable --permission-mode",
      );
  });

  it("a topic without builder-fable reopens as before: its saved model, Fable set by hand too, else opus", () => {
    const opts = { config: project(undefined), machine: null };
    for (const row of [PLAIN, { topic: "crust", flags: ["builder"] }, null])
      for (const record of [{ model: "haiku" }, { model: "fable" }, {}, null])
        expect(opener(record, { ...opts, row: reader(row) })).toBe(
          chooseCommand({ ...base, record }).command,
        );
    expect(opener({ model: "fable" }, { ...opts, row: reader(PLAIN) })).toContain("--model fable ");
    expect(opener({}, { ...opts, row: reader(PLAIN) })).toContain("--model opus ");
  });

  it("a lander row with no key set reopens as before: its saved model, else opus; with builder-fable, Fable", () => {
    const opts = { config: project(undefined), machine: null };
    for (const record of [{ model: "haiku" }, { model: "fable" }, {}, null]) {
      const row = reader(FLAGGED);
      expect(opener(record, { ...opts, row })).toBe(chooseCommand({ ...base, record }).command);
      expect(row.calls).toBe(1);
    }
    const both = { topic: "crust", flags: ["standing", "lander", "builder-fable"] };
    expect(opener({ model: "haiku" }, { ...opts, row: reader(both) })).toContain("--model fable ");
    // With the key set the lander's setting stays first.
    expect(
      opener({ model: "haiku" }, { config: project("sonnet"), machine: null, row: reader(both) }),
    ).toContain("--model sonnet ");
  });

  it("reads the row unless the wave was handed back; a failed read: today's", () => {
    const throwing = reader(FLAGGED, true);
    const today = chooseCommand({ ...base, record: { model: "haiku" } }).command;
    expect(opener({ landerBack: 2 }, { config: project("sonnet"), machine: null, row: throwing })).toContain(
      "--model opus ",
    );
    expect(throwing.calls).toBe(0);
    expect(opener({ model: "haiku" }, { config: project(undefined), machine: null, row: throwing })).toBe(
      today,
    );
    expect(throwing.calls).toBe(1);
    expect(opener({ model: "haiku" }, { config: project("sonnet"), machine: null, row: throwing })).toBe(
      today,
    );
    expect(throwing.calls).toBe(2);
    expect(opener({}, { config: project("sonnet"), machine: null, row: throwing })).toContain(
      "--model opus ",
    );
  });
});
