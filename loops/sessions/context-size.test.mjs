// Each session kind's context limits (context-size.ts limitsFor).
import { rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { limitsFor } from "./context-size.ts";
import { tempDir } from "../test-support/test-temp.mjs";

describe("limitsFor", () => {
  const none = { env: {}, config: null };
  const roles = (/** @type {Record<string, any>} */ r) => ({ roles: r });

  it("gives each kind its defaults: an orchestrator lower, a backlog or inbox session no hard", () => {
    expect(limitsFor("prd", none)).toEqual({ soft: 120_000, urgent: 175_000, hard: 225_000 });
    expect(limitsFor("plan", none)).toEqual({ soft: 160_000, urgent: 200_000, hard: 250_000 });
    expect(limitsFor("inbox", none)).toEqual({ soft: 90_000, urgent: 125_000, hard: null });
    expect(limitsFor("backlog", none)).toEqual({ soft: 90_000, urgent: 125_000, hard: null });
    expect(limitsFor(undefined, none)).toEqual(limitsFor("plan", none));
  });

  it("takes one role's risa.json override and leaves the other roles theirs", () => {
    const config = roles({ orchestrator: { context: { soft: 100_000, hard: 250_000 } } });
    expect(limitsFor("prd", { env: {}, config })).toEqual({ soft: 100_000, urgent: 175_000, hard: 250_000 });
    expect(limitsFor("plan", { env: {}, config })).toEqual(limitsFor("plan", none));
    expect(limitsFor("backlog", { env: {}, config })).toEqual(limitsFor("backlog", none));
    const planner = roles({ planner: { context: { urgent: 210_000 } } });
    expect(limitsFor("plan", { env: {}, config: planner }).urgent).toBe(210_000);
    expect(limitsFor("prd", { env: {}, config: planner })).toEqual(limitsFor("prd", none));
    const lower = roles({ planner: { context: { hard: 210_000 } } });
    expect(limitsFor("plan", { env: {}, config: lower })).toEqual({
      soft: 160_000,
      urgent: 200_000,
      hard: 210_000,
    });
    expect(limitsFor("prd", { env: {}, config: lower })).toEqual(limitsFor("prd", none));
  });

  it("lets env beat the config, for every kind, hard never below soft", () => {
    const config = roles({ orchestrator: { context: { soft: 100_000, urgent: 150_000, hard: 250_000 } } });
    const env = {
      RISA_CONTEXT_LIMIT: "90000",
      RISA_CONTEXT_URGENT_LIMIT: "95000",
      RISA_CONTEXT_HARD_LIMIT: "99000",
    };
    expect(limitsFor("prd", { env, config })).toEqual({ soft: 90_000, urgent: 95_000, hard: 99_000 });
    expect(limitsFor("plan", { env, config })).toEqual({ soft: 90_000, urgent: 95_000, hard: 99_000 });
    expect(limitsFor("prd", { env: { RISA_CONTEXT_HARD_LIMIT: "50000" }, config: null }).hard).toBe(120_000);
  });

  it("keeps urgent between soft and hard", () => {
    expect(limitsFor("prd", { env: { RISA_CONTEXT_URGENT_LIMIT: "300000" }, config: null }).urgent).toBe(
      225_000,
    );
    expect(limitsFor("prd", { env: { RISA_CONTEXT_URGENT_LIMIT: "50000" }, config: null }).urgent).toBe(
      120_000,
    );
    const config = roles({ planner: { context: { soft: 210_000 } } });
    expect(limitsFor("plan", { env: {}, config })).toEqual({ soft: 210_000, urgent: 210_000, hard: 250_000 });
  });

  it("falls back to the defaults when the config doesn't load or holds no numbers", () => {
    const dir = tempDir("context-limits-");
    const broken = join(dir, "risa.json");
    writeFileSync(broken, "{ not json");
    expect(limitsFor("prd", { env: { RISA_CONFIG: broken } })).toEqual(limitsFor("prd", none));
    expect(limitsFor("prd", { env: { RISA_CONFIG: join(dirname(broken), "missing.json") } })).toEqual(
      limitsFor("prd", none),
    );
    const odd = roles({ orchestrator: { context: { soft: "lots", hard: -1 } } });
    expect(limitsFor("prd", { env: {}, config: odd })).toEqual(limitsFor("prd", none));
    rmSync(dir, { recursive: true, force: true });
  });
});
