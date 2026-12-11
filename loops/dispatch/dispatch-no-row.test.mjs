// The dry run names each triaged item whose topic has no PRD row (RISA-1291): nothing
// picks such an item up. noRowLines on its own, and through a dry tick on the throwaway
// repo dispatch-fixture.mjs sets up (its backlog stub lists the items STUB_ITEMS names).
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { noRowLines } from "../dispatch.mjs";
import { ok, root, setRows, useDispatchRepo } from "./dispatch-fixture.mjs";

useDispatchRepo();

const ITEMS = [
  { id: "RISA-1", status: "triaged", prd: "orphan" },
  { id: "RISA-2", status: "triaged", prd: "a" },
  { id: "RISA-3", status: "in-progress", prd: "gone" },
  { id: "RISA-4", status: "inbox", prd: "" },
];

describe("no row: a triaged item whose topic has no PRD row", () => {
  it("names a triaged item whose topic has no row, and not one whose topic has a row", () => {
    expect(noRowLines(ITEMS, [{ topic: "a" }])).toEqual(["no row: RISA-1 waits on orphan"]);
    expect(noRowLines(ITEMS, [{ topic: "a" }, { topic: "orphan" }])).toEqual([]);
  });

  it("the dry run prints the line; a topic with a row gets none", () => {
    setRows([{ topic: "a", state: "planned" }]);
    const items = join(root, "items.json");
    writeFileSync(items, JSON.stringify(ITEMS));
    const out = ok(["--dry-run"], { STUB_ITEMS: items });
    expect(out).toContain("\nno row: RISA-1 waits on orphan\n");
    expect(out).not.toContain("RISA-2");
    expect(out).not.toContain("waits on gone");
  });

  it("a dry run whose item list isn't JSON exits 0 and says it couldn't read it", () => {
    setRows([{ topic: "a", state: "planned" }]);
    const items = join(root, "items-torn.json");
    writeFileSync(items, "not json");
    const out = ok(["--dry-run"], { STUB_ITEMS: items });
    expect(out).toContain("tick: the item list couldn't be read");
  });
});
