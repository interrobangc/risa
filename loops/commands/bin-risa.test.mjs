// bin/risa's own checks, before and after a failed launch, look past a leading `--no-pin`
// (RISA-3189): a copy of bin/risa over stubs at the paths it runs, each printing its
// arguments, the launcher failing.
import { chmodSync, cpSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import { nodeModulesCopy } from "../test-support/node-modules-copy.ts";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";

const bin = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "bin", "risa");
const print = (name) => `console.log(["${name}", ...process.argv.slice(2)].join(" "));\n`;
const STUBS = {
  "loops/commands/launch.ts": "process.exit(1);\n",
  "loops/config/host.mjs": "",
  "loops/landing/install.ts": print("installer"),
  "loops/store/db-cli.ts": `if (process.env.SHOW_CACHE) console.log(process.env.NODE_COMPILE_CACHE);
else ${print("database")}`,
};

function run(args, extra = {}) {
  const root = testTempDir("bin-risa-");
  for (const [file, text] of Object.entries(STUBS)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  mkdirSync(join(root, "bin"));
  cpSync(bin, join(root, "bin", "risa"));
  chmodSync(join(root, "bin", "risa"), 0o755);
  const r = runGroup(join(root, "bin", "risa"), args, {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, ...extra },
  });
  return { root, status: r.status, out: r.stdout.trim() };
}

test.each([[[]], [["--no-pin"]]])("%j install runs the installer", (lead) => {
  expect(run([...lead, "install", "v9"])).toMatchObject({ status: 0, out: "installer install v9" });
});

test.each([[[]], [["--no-pin"]]])("%j --root prints the root after a failed launch", (lead) => {
  const r = run([...lead, "--root"]);
  expect(r).toMatchObject({ status: 0, out: expect.stringMatching(/./) });
  expect(realpathSync(r.out)).toBe(realpathSync(r.root));
});

test.each([[[]], [["--no-pin"]]])(
  "%j db migrate --db reaches the database tool after a failed launch",
  (lead) => {
    expect(run([...lead, "db", "migrate", "--db", "u"])).toMatchObject({
      status: 0,
      out: "database migrate --db u",
    });
  },
);

test("the compile cache is this session's own, never another session's default; one set on purpose is kept (RISA-3915)", () => {
  const sessions = testTempDir("bin-risa-tmp-");
  const own = join(sessions, "slice-b");
  mkdirSync(own);
  const cacheFrom = (NODE_COMPILE_CACHE, TMPDIR = own) =>
    run(["db", "migrate", "--db", "u"], {
      RISA_TMP_ROOT: sessions,
      TMPDIR,
      NODE_COMPILE_CACHE,
      SHOW_CACHE: "1",
    }).out;
  const ownCache = join(own, "node-compile-cache");
  expect(cacheFrom(join(sessions, "prd-a", "node-compile-cache"))).toBe(ownCache);
  expect(cacheFrom(undefined)).toBe(ownCache);
  // A command whose temp folder is inside the session's keeps the session's cache.
  const inner = join(own, "inner");
  mkdirSync(inner);
  expect(cacheFrom(ownCache, inner)).toBe(ownCache);
  const chosen = join(sessions, "prd-a", "chosen", "node-compile-cache");
  expect(cacheFrom(chosen)).toBe(chosen);
});

// Under node_modules Node strips no types and refuses a .ts entry before its code runs, and
// the install branch runs before bin/risa preloads the ts hook for the rest: it loads the hook itself.
test("install from a project's node_modules loads its entry as from the repo", () => {
  const copy = nodeModulesCopy(["bin/risa", "loops/landing/install.ts"]);
  const usage = (risa) => {
    const r = runGroup(risa, ["install", "--help"], { encoding: "utf8" });
    return [r.status, r.stdout, r.stderr];
  };
  const direct = usage(bin);
  expect([direct[0], direct[2]]).toEqual([0, ""]);
  expect(usage(join(copy, "bin", "risa"))).toEqual(direct);
});
