// ceilings.ts: a doc over budget and a tier under its ceiling, from made-up docs and a made-up table.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { removeTemp, tempDir } from "../test-support/test-temp.mjs";
import { ceilings, docMeasures, tierMeasures } from "./ceilings.ts";

describe("the report's size and speed numbers (RISA-2923)", () => {
  it("lists a doc over budget and a tier under its ceiling, and an unreadable source as unknown", () => {
    const root = tempDir("cost-ceilings-");
    try {
      const docs = join(root, "docs");
      mkdirSync(docs);
      mkdirSync(join(root, "ci"));
      writeFileSync(join(docs, "loop.md"), "x".repeat(50));
      writeFileSync(
        join(root, "ci/test-times.json"),
        JSON.stringify({
          ceiling: 120,
          tiers: { "core:unit": { ceiling: 20 } },
          files: { "ci/a.test.mjs": 7 },
        }),
      );
      const list = JSON.stringify([{ file: join(root, "ci/a.test.mjs"), projectName: "core:unit" }]);
      const vitest = () => ({ ok: true, out: list });
      expect(docMeasures(docs, { "loop.md": 40 })).toEqual([
        { kind: "doc-bytes", name: "loop.md", value: 50, ceiling: 40, over: true },
      ]);
      expect(tierMeasures(root, vitest)).toEqual([
        { kind: "tier-seconds", name: "core:unit", value: 7, ceiling: 20, over: false },
      ]);
      // Unreadable: no docs folder, a failing tier map, no table.
      const unknown = { value: null, over: null, why: expect.any(String) };
      expect(docMeasures(join(root, "gone"))).toEqual([expect.objectContaining(unknown)]);
      expect(tierMeasures(root, () => ({ ok: false, out: "" }))).toEqual([
        expect.objectContaining({ ...unknown, name: "core:unit", ceiling: 20 }),
      ]);
      expect(tierMeasures(docs, vitest)).toEqual([expect.objectContaining(unknown)]);
      // No prompt-length row: its ceilings are gone, so it would always be unknown (RISA-2955).
      const all = ceilings(root, { docs, vitest });
      expect(new Set(all.map((m) => m.kind))).toEqual(new Set(["doc-bytes", "tier-seconds"]));
    } finally {
      removeTemp(root);
    }
  });

  it("takes a doc's over flag from docSizes, not its own comparison (RISA-2961)", async () => {
    // Under its budget by the numbers, so only docSizes' flag can make it over.
    const row = { name: "loop.md", bytes: 1, budget: 40, over: true };
    vi.resetModules();
    vi.doMock("../docs-budget.ts", () => ({ BUDGETS: {}, docSizes: () => [row] }));
    try {
      const fresh = await import("./ceilings.ts");
      expect(fresh.docMeasures("docs")).toEqual([expect.objectContaining({ name: "loop.md", over: true })]);
    } finally {
      vi.doUnmock("../docs-budget.ts");
      vi.resetModules();
    }
  });
});
