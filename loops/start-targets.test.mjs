// Tests the dispatcher entry "dispatch.mjs" (its topic starts through dispatch/).
// Topic starts and plan opens are start-checked (RISA-2168, RISA-2177): the dispatcher's
// start of a topic passes the session's name to the opener (no claim wait) when the launch
// bin's opener reads --claim-wait, and reads its exit (66: opened, its death counted next
// tick; 65 or any other failure: the tab never opened). (The hotfix `--open` case, which passed
// --claim-wait 45 and took 67 as a start, went with the tab path: RISA-4083, hotfix-arm.test.mjs.)
// Through stubbed openers that record their arguments and exit as told. All names are fictional.
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
  calls,
  dstate,
  loops,
  ok,
  openCalls,
  scripts,
  sessions,
  setRows,
  useDispatchRepo,
} from "./dispatch/dispatch-fixture.mjs";

useDispatchRepo();

// A current opener (it reads --claim-wait): records its arguments, exits $STUB_OPEN_EXIT;
// on 66 its session's record shows a start that ended at once, as session.sh leaves it.
const CHECKED_OPEN_SH = `#!/usr/bin/env bash
# open-session.sh --command <line> --title <t> [--session <name>] [--claim-wait <s>]
printf '%s\\x1f' "$@" >> "$STUB_STATE/open.calls"; echo >> "$STUB_STATE/open.calls"
code=\${STUB_OPEN_EXIT:-0}
if [[ $code == 66 ]]; then
  node "$(dirname "$0")/sessions.ts" set prd-a pid=999999 started=2026-01-01T00:00:00Z ended=2026-01-01T00:00:05Z exit=1 >/dev/null
fi
exit "$code"
`;
// An opener pinned before named starts: no --claim-wait anywhere in it.
const OLD_OPEN_SH = `#!/usr/bin/env bash
printf '%s\\x1f' "$@" >> "$STUB_STATE/open.calls"; echo >> "$STUB_STATE/open.calls"
echo "Opened in a new background iTerm2 tab."
`;

describe("the dispatcher's topic start", () => {
  const useOpener = (text) => writeFileSync(scripts("sessions/open-session.sh"), text);
  beforeEach(() => useOpener(CHECKED_OPEN_SH));

  it("passes --session prd-<topic> and no claim wait", () => {
    setRows([{ topic: "a", state: "planned" }]);
    ok(["--once"], { STUB_NEW_MAKE: "1" });
    const [open] = openCalls();
    expect(open.slice(2)).toEqual(["--title", "prd-a", "--background", "--session", "prd-a"]);
    expect(open).not.toContain("--claim-wait");
  });

  for (const code of ["65", "1"])
    it(`takes an opener exit ${code} as a tab that never opened: no slot kept, no death`, () => {
      setRows([{ topic: "a", state: "planned" }]);
      ok(["--once"], { STUB_NEW_MAKE: "1", STUB_OPEN_EXIT: code });
      expect(calls("rm")).toEqual(["a --no-registry"]);
      expect(existsSync(join(loops, "a"))).toBe(false);
      expect(existsSync(join(sessions, "prd-a.json"))).toBe(false);
      expect(dstate().reopens ?? {}).toEqual({});
    });

  it("takes an opener exit 66 as opened: the worktree stays and the next tick counts a death", () => {
    setRows([{ topic: "a", state: "planned" }]);
    ok(["--once"], { STUB_NEW_MAKE: "1", STUB_OPEN_EXIT: "66" });
    expect(calls("rm")).toEqual([]);
    expect(existsSync(join(loops, "a"))).toBe(true);
    setRows([{ topic: "a", state: "running" }]);
    expect(ok(["--once"])).toContain("reopen prd-a: prd-a died (reopen 1 of 2)");
    expect(dstate().reopens).toEqual({ "prd-a": 1 });
  });

  it("gives a pinned older opener (no --claim-wait) no --session", () => {
    useOpener(OLD_OPEN_SH);
    setRows([{ topic: "a", state: "planned" }]);
    ok(["--once"], { STUB_NEW_MAKE: "1" });
    expect(openCalls()[0].slice(2)).toEqual(["--title", "prd-a", "--background"]);
  });
});
