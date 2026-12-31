// The filing of Codex's findings below P1 inside a landing (codex-late-acts.ts), as the program, on a copy of loops/
// whose review.sh and risa are stand-ins: no GitHub, no hub. The filing's own rules are codex-late.test.mjs's.
// Tests ./codex-late-acts.ts
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { copyLoops } from "../test-support/test-loops-files.mjs";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";

it("files each finding below P1 and keeps it in the run log, and says by its exit whether one still holds (RISA-6054)", () => {
  const root = testTempDir("codex-late-acts-");
  copyLoops(root, { roots: ["loops/landing/codex-late-acts.ts"], shell: false });
  const stub = (file, text) => {
    mkdirSync(join(root, file, ".."), { recursive: true });
    writeFileSync(join(root, file), `#!/usr/bin/env bash\n${text}\n`);
    chmodSync(join(root, file), 0o755);
  };
  stub(
    "loops/landing/review.sh",
    `echo "review $*" >> "$CALLS"; [[ $2 != --json ]] || { cat "$VERDICT"; exit 1; }`,
  );
  stub(
    "bin/risa",
    `echo "$* \${RISA_LANDING_TREE:-no tree}" >> "$CALLS"; [[ $3 != add ]] || echo "added LAMP-7"`,
  );
  const env = {
    ...process.env,
    ...{ CALLS: join(root, "calls"), VERDICT: join(root, "verdict.json"), RISA_LANDING_TREE: "a tree" },
    RISA_RUN_LOG: join(root, "run-log.jsonl"),
  };
  const run = (...priorities) => {
    const findings = priorities.map((priority, i) => ({
      ...{ path: "src/lamp.ts", line: i + 1, body: `finding ${i + 1}`, threadId: `T_${i + 1}`, priority },
    }));
    writeFileSync(env.VERDICT, JSON.stringify({ state: "findings", passes: 2, findings }));
    writeFileSync(env.CALLS, "");
    const args = ["--branch", "prd/lamp", "--topic", "lamp", "--main", root];
    const r = runGroup(process.execPath, [join(root, "loops/landing/codex-late-acts.ts"), ...args], {
      ...{ encoding: "utf8", cwd: root, env },
    });
    return { ...r, calls: readFileSync(env.CALLS, "utf8") };
  };

  const small = run("P2");
  expect(small.status, small.stderr).toBe(0);
  expect(small.calls).toMatch(/backlog add bug .*finding 1.* no tree/);
  expect(small.calls).toContain("--resolve T_1");
  const events = readFileSync(env.RISA_RUN_LOG, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
  expect(events).toMatchObject([{ kind: "land-late", branch: "prd/lamp", topic: "lamp", item: "LAMP-7" }]);

  const big = run("P1", "P2");
  expect(big.status).toBe(1);
  expect(big.stdout).toContain("holds the landing: src/lamp.ts:1");
  expect(big.calls).not.toContain("T_1");
  expect(big.calls).toContain("--resolve T_2");
});
