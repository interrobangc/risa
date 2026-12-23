// serviceRoot (loops/fleet/service-root.ts): the release a landing's restarted services run from, over a
// temp project and a temp HOME's releases folder, in this process and by its path as land.sh runs it.
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { childEnv } from "../test-support/test-env.mjs";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";
import { serviceRoot } from "./service-root.ts";

/** A project pinning PIN and a HOME holding v1.2.3, with FILES in its loops/. */
const fixture = (/** @type {string | null} */ pin, /** @type {string[]} */ files = []) => {
  const root = realpathSync(testTempDir("service-root-"));
  const main = join(root, "main");
  mkdirSync(join(main, ".git"), { recursive: true });
  writeFileSync(
    join(main, "risa.json"),
    JSON.stringify({ name: "sample", ...(pin ? { risaVersion: pin } : {}) }),
  );
  const release = join(root, ".risa", "releases", "v1.2.3");
  for (const f of files) {
    mkdirSync(join(release, "loops", f, ".."), { recursive: true });
    writeFileSync(join(release, "loops", f), "");
  }
  /** @type {Record<string, string | undefined>} */
  const env = childEnv({ PATH: process.env.PATH, HOME: root });
  return { main, release, env };
};

/** The service runner a release needs, as its loops/ holds it. */
const RUNNER = "jobs/service-run.sh";
const byPath = (/** @type {ReturnType<typeof fixture>} */ f) =>
  String(
    runGroup(process.execPath, [fileURLToPath(new URL("./service-root.ts", import.meta.url)), f.main], {
      env: f.env,
      encoding: "utf8",
      limit: 30,
    }).stdout,
  );

describe("serviceRoot", () => {
  it("is the pinned release's folder once it is installed and can run a service", () => {
    const f = fixture("1.2.3", [RUNNER]);
    expect(serviceRoot(f.main, f.env)).toBe(f.release);
    expect(byPath(f)).toBe(`${f.release}\n`);
  });

  it("is nothing with no pin, a pin not installed, or a release that can't run one", () => {
    for (const f of [
      fixture(null, [RUNNER]),
      fixture("2.0.0", [RUNNER]),
      fixture("1.2.3", ["machine.mjs"]),
    ]) {
      expect(serviceRoot(f.main, f.env)).toBeNull();
      expect(byPath(f)).toBe("");
    }
  });
});
