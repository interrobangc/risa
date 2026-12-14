// The hub child's start (RISA-2854): under node_modules Node strips no types, so hubCall's
// child preloads loops/commands/ts-hook.mjs itself when the environment lacks it. The project
// (bakery) is fictional.
import { cpSync, existsSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { freshHub } from "../test-support/test-hub.ts";
import { copyLoops } from "../test-support/test-loops-files.mjs";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";
import { hubOpsArgs } from "./hub.mjs";

const HOOK = fileURLToPath(new URL("../commands/ts-hook.mjs", import.meta.url));
const OPS = fileURLToPath(new URL("./hub-ops.mjs", import.meta.url));
const INSTALLED = "/srv/bakery/node_modules/risa/loops/store/hub.mjs";

describe("hubOpsArgs", () => {
  it("preloads the hook only under node_modules with none in NODE_OPTIONS", () => {
    expect(hubOpsArgs({ env: {}, file: INSTALLED })).toEqual(["--import", HOOK, OPS]);
    expect(hubOpsArgs({ env: { NODE_OPTIONS: `--import "${HOOK}"` }, file: INSTALLED })).toEqual([OPS]);
    expect(hubOpsArgs({ env: {}, file: "/srv/risa/loops/store/hub.mjs" })).toEqual([OPS]);
  });
});

describe("hubCall from a node_modules copy", () => {
  it("answers a cost op with no hook in the environment", async () => {
    const tmp = realpathSync(testTempDir("risa-hub-hook-"));
    const copy = join(tmp, "node_modules", "risa");
    copyLoops(copy, {
      roots: ["loops/store/hub.mjs", "loops/store/hub-ops.mjs"],
      extra: ["commands/ts-hook.mjs"],
    });
    // hub-db reads the copy's migrations.
    cpSync(fileURLToPath(new URL("../../db", import.meta.url)), join(copy, "db"), { recursive: true });
    for (const pkg of ["postgres", "@electric-sql/pglite"]) {
      // A worktree has no node_modules of its own: take the folder Node would resolve from.
      const from = createRequire(import.meta.url)
        .resolve.paths(pkg)
        ?.find((dir) => existsSync(join(dir, pkg)));
      mkdirSync(join(tmp, "node_modules", pkg, ".."), { recursive: true });
      symlinkSync(realpathSync(join(String(from), pkg)), join(tmp, "node_modules", pkg));
    }
    const call = join(tmp, "call.mjs");
    writeFileSync(
      call,
      `// The caller hooks itself as a door does (hub.mjs reaches .ts); the child still has to.
await import(${JSON.stringify(pathToFileURL(join(copy, "loops/commands/ts-hook.mjs")).href)});
const { hubCall } = await import(${JSON.stringify(pathToFileURL(join(copy, "loops/store/hub.mjs")).href)});
console.log(JSON.stringify(hubCall("cost.topics", { project: "bakery" })));`,
    );
    const hub = await freshHub(join(tmp, "hub"));
    try {
      const env = { ...process.env, RISA_HUB_URL: hub.url };
      delete env.NODE_OPTIONS;
      const r = runGroup(process.execPath, [call], { env, encoding: "utf8", limit: 60 });
      expect({ code: r.status, out: String(r.stdout).trim(), err: String(r.stderr) }).toEqual({
        code: 0,
        out: "[]",
        err: "",
      });
    } finally {
      await hub.drop();
    }
  });
});
