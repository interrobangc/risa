// A ship by a session replaced in its seat (ship-check.ts, ship-phases.ts): stopped before it starts, and before the
// next hook when it is replaced midway. The project and machines are fictional.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { stubHookConfig } from "../test-support/config-fixture.mjs";
import { testTempDir } from "../test-support/test-temp.mjs";
import { starterCheck } from "./ship-check.ts";
import { runPhase } from "./ship-phases.ts";

const LOST = { why: "coordinator of bakery was taken over (number 1, now 3, on pantry)" };

it("is refused before its start, whoever it says it ships by", async () => {
  for (const by of ["user", "coordinator"])
    expect(
      await starterCheck("1.2.3", {
        ...{ by, config: {}, dir: "/none", asker: "dispatch", urgentTopic: "fixes-urgent" },
        lost: () => LOST,
        git: () => {
          throw new Error("git was asked");
        },
      }),
    ).toBe(LOST.why);
});

it("stops before the next hook once it is replaced midway", async () => {
  const dir = testTempDir("ship-seat-");
  const ran = (/** @type {string} */ name) => existsSync(join(dir, name));
  const config = { hooks: {} };
  for (const hook of ["shipCheck", "ship"])
    Object.assign(config.hooks, { [hook]: `node -e "require('fs').writeFileSync('${join(dir, hook)}','')"` });
  const file = stubHookConfig(dir);
  const written = JSON.parse(readFileSync(file, "utf8"));
  writeFileSync(file, JSON.stringify({ ...written, hooks: { ...written.hooks, ...config.hooks } }));
  vi.stubEnv("RISA_CONFIG", file);
  vi.stubEnv("RISA_MAIN", dir);
  const spies = [vi.spyOn(process.stdout, "write"), vi.spyOn(console, "error"), vi.spyOn(console, "log")];
  for (const s of spies) s.mockImplementation(() => /** @type {any} */ (true));
  try {
    /** @type {{ why: string } | null} */ let lost = null;
    const phase = (/** @type {string} */ hook) =>
      runPhase({ name: hook, hook }, "1.2.3", config, dir, null, null, () => lost);
    expect(await phase("shipCheck")).toMatchObject({ ok: true });
    lost = LOST;
    expect(await phase("ship")).toMatchObject({ ok: false, tail: [LOST.why] });
  } finally {
    for (const s of spies) s.mockRestore();
    vi.unstubAllEnvs();
  }
  expect([ran("shipCheck"), ran("ship")]).toEqual([true, false]);
});
