// Tests the dispatcher entry "dispatch.mjs" (its topic starts through dispatch/).
// A topic start launches in the background (session.sh --headless, offload-runner-0), never
// through the tab opener: a launch that fails never started (no slot kept, no death; a later
// tick retries). (The opener's start checks, --session and its exits 65 and 66, went with the
// tab path: RISA-4083.) Through the fixture's stubbed session.sh, which records its arguments
// and fails as told. All names are fictional.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  calls,
  dstate,
  loops,
  ok,
  openCalls,
  removed,
  sessions,
  setRows,
  useDispatchRepo,
} from "./dispatch/dispatch-fixture.mjs";

useDispatchRepo();

describe("the dispatcher's topic start", () => {
  it("launches prd-<topic> in the background, through no opener", () => {
    setRows([{ topic: "a", state: "planned" }]);
    ok(["--once"], { STUB_NEW_MAKE: "1" });
    const [start] = calls("session");
    expect(start).toMatch(/^prd-a --auto --managed --headless -- /);
    expect(openCalls()).toEqual([]);
    expect(existsSync(join(loops, "a"))).toBe(true);
  });

  it("takes a failed background launch as never started: no slot kept, counted toward MAX_REOPENS", async () => {
    setRows([{ topic: "a", state: "planned" }]);
    ok(["--once"], { STUB_NEW_MAKE: "1", STUB_SESSION_FAIL: "1" });
    await removed();
    expect(calls("rm")).toEqual(["a --no-registry"]);
    expect(existsSync(join(loops, "a"))).toBe(false);
    expect(existsSync(join(sessions, "prd-a.json"))).toBe(false);
    expect(dstate().reopens).toEqual({ "prd-a": 1 });
  });
});
