// bin/risa's own checks, before and after a failed launch, look past a leading `--no-pin`
// (RISA-3189): a copy of bin/risa over stubs at the paths it runs, each printing its
// arguments, the launcher failing.
import { chmodSync, cpSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";

const bin = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "bin", "risa");
const print = (name) => `console.log(["${name}", ...process.argv.slice(2)].join(" "));\n`;
const STUBS = {
  "loops/commands/launch.ts": "process.exit(1);\n",
  "loops/config/host.mjs": "",
  "loops/landing/install.mjs": print("installer"),
  "loops/store/db-cli.ts": print("database"),
};

function run(args) {
  const root = testTempDir("bin-risa-");
  for (const [file, text] of Object.entries(STUBS)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  mkdirSync(join(root, "bin"));
  cpSync(bin, join(root, "bin", "risa"));
  chmodSync(join(root, "bin", "risa"), 0o755);
  const r = runGroup(join(root, "bin", "risa"), args, { cwd: root, encoding: "utf8" });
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
