// Which model a skeptic runs on (skeptic-model.ts): with nothing set, another program's than the
// author's; what is set wins, in its order. The reviewers are read from the role table, never
// written here. A third program, the parrot, is known from its one file in a copy of loops/.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { programOfModel } from "../providers/door.ts";
import { describe as roleGets } from "../roles/door.ts";
import { PARROT } from "../test-support/parrot-fixture.ts";
import { copyLoops } from "../test-support/test-loops-files.mjs";
import { runShort, testTempDir } from "../test-support/test-temp.mjs";
import { skepticModel } from "./skeptic-model.ts";
import { SkepticError } from "./verdict-values.ts";

const [first, second] = roleGets("skeptic", { when: "job" }).reviewers;
const FABLE = roleGets("skeptic", { when: "job", flags: ["skeptic-fable"] }).model.claude;

describe("skepticModel", () => {
  it("has reviewers on two programs, the first not the default program's", () => {
    expect(programOfModel(first.model)).toBe("codex");
    expect(programOfModel(second.model)).toBe("claude");
    expect(FABLE).toBeTruthy();
  });

  it("gives work of the default program the first reviewer and its effort", () => {
    expect(skepticModel({ role: "skeptic", authors: ["claude"] })).toMatchObject({
      cli: "codex",
      model: first.model,
      effort: first.effort,
    });
  });

  it("gives Codex work the next reviewer, also for a code review a default-program session starts", () => {
    for (const role of /** @type {const} */ (["skeptic", "review"]))
      expect(skepticModel({ role, authors: ["codex"] })).toMatchObject({
        cli: "claude",
        model: second.model,
      });
  });

  it("gives work of every reviewer's program the first reviewer: no other program is left to read it (RISA-5440)", () => {
    expect(skepticModel({ role: "review", authors: ["claude", "codex"] })).toMatchObject({
      cli: "codex",
      model: first.model,
      effort: first.effort,
    });
  });

  it("passes over a program that is out, whoever named it, for the next reviewer (RISA-5438)", () => {
    const next = { cli: "claude", model: second.model };
    const out = ["codex"];
    for (const role of /** @type {const} */ (["skeptic", "review"])) {
      expect(skepticModel({ role, authors: ["claude"], out })).toMatchObject(next);
      expect(skepticModel({ role, authors: ["claude"], out, asked: "gpt-test" })).toMatchObject(next);
      const machine = { cli: "codex", model: "gpt-test" };
      expect(skepticModel({ role, authors: ["claude"], out, machine })).toMatchObject(next);
      // What is set on a program that isn't out still wins.
      expect(skepticModel({ role, authors: ["claude"], out, flags: ["skeptic-fable"] }).model).toBe(FABLE);
    }
    expect(() => skepticModel({ role: "skeptic", authors: ["claude"], out: ["codex", "claude"] })).toThrow(
      SkepticError,
    );
  });

  it("takes the asked model over all else, and refuses one no program runs", () => {
    const set = { machine: { cli: "codex", model: "gpt-test" }, flags: ["skeptic-fable"] };
    expect(skepticModel({ role: "skeptic", authors: ["claude"], asked: "sonnet", ...set })).toMatchObject({
      cli: "claude",
      model: "sonnet",
    });
    expect(() => skepticModel({ role: "skeptic", authors: ["claude"], asked: "warble-3" })).toThrow(
      SkepticError,
    );
  });

  it("takes the machine's choice over a flag, with its effort; a program alone takes that program's reviewer", () => {
    const machine = { cli: "codex", model: "gpt-test", effort: /** @type {const} */ ("low") };
    expect(
      skepticModel({ role: "skeptic", authors: ["codex"], machine, flags: ["skeptic-fable"] }),
    ).toMatchObject({
      cli: "codex",
      model: "gpt-test",
      effort: "low",
    });
    expect(skepticModel({ role: "skeptic", authors: ["claude"], machine: { cli: "claude" } })).toMatchObject({
      cli: "claude",
      model: second.model,
    });
  });

  it("takes a row's flag for its own role: skeptic-fable for both, code-skeptic-fable for the code review alone", () => {
    const of = (/** @type {"skeptic" | "review"} */ role, /** @type {string} */ flag) =>
      skepticModel({ role, authors: ["claude"], flags: [flag] }).model;
    expect(of("skeptic", "skeptic-fable")).toBe(FABLE);
    expect(of("review", "skeptic-fable")).toBe(FABLE);
    expect(of("review", "code-skeptic-fable")).toBe(FABLE);
    expect(of("skeptic", "code-skeptic-fable")).toBe(first.model);
    expect(of("review", "plan-skeptic-fable")).toBe(first.model);
  });

  it("says why in one line that names the author's program", () => {
    expect(skepticModel({ role: "skeptic", authors: ["claude"] }).why).toContain("Claude");
  });

  it("gives a third program's work the first reviewer", () => {
    const repo = testTempDir("skeptic-model-");
    copyLoops(repo, { roots: ["loops/review/skeptic-model.ts"] });
    writeFileSync(join(repo, "loops", "providers", "adapters", "parrot.ts"), PARROT);
    const mod = pathToFileURL(join(repo, "loops", "review", "skeptic-model.ts")).href;
    const script = `import { skepticModel } from ${JSON.stringify(mod)};
console.log(JSON.stringify(skepticModel({ role: "skeptic", authors: ["parrot"] })));`;
    const r = runShort(process.execPath, ["--input-type=module", "-e", script], {
      encoding: "utf8",
      cwd: repo,
    });
    expect(r.stderr).toBe("");
    expect(JSON.parse(r.stdout)).toMatchObject({ cli: "codex", model: first.model });
  });
});
