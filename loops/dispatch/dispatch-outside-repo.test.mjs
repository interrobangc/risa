// The dispatcher run outside any repo (RISA-2533): with RISA_MAIN unset it refuses, rather
// than take the repo its own code is in (an installed release) for the project; inside the
// project it starts as before. On dispatch-fixture.mjs's throwaway repo.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { env, loops, main, ok, scripts, setRows, useDispatchRepo } from "./dispatch-fixture.mjs";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";

useDispatchRepo();

describe("the dispatcher outside a repo", () => {
  it("refuses, naming the project's checkout and risa workspace, and touches nothing", () => {
    setRows([{ topic: "a", state: "planned" }]);
    const away = testTempDir("dispatch-away-");
    const { RISA_MAIN: _, ...noMain } = env;
    const r = runGroup("node", [scripts("dispatch.mjs"), "--once"], {
      cwd: away,
      env: noMain,
      encoding: "utf8",
    });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("main checkout");
    expect(r.stderr).toContain("risa workspace");
    // The code's own repo (the fixture, as a release would be) was never ticked.
    expect(existsSync(join(loops, ".dispatch.log"))).toBe(false);
  });

  it("inside the project it starts as before", () => {
    setRows([{ topic: "a", state: "planned" }]);
    expect(main).toBeTruthy();
    expect(ok()).toContain("start a");
  });
});
