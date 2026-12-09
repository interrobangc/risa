// What `risa <argument>…` runs (RISA-1939): decide's branches, the config-loading shell a
// front plan starts, and the entry's NUL-ended output.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { findRoute, recordOf } from "../route.ts";
import { runGroup, testTempDir } from "../test-temp.mjs";
import { decide } from "./launch.ts";

const ROOT = "/tool";

/** @param {Partial<import("./launch.ts").Inputs> & { args: string[] }} o */
const plan = (o) => decide({ root: ROOT, pin: { kind: "none" }, route: undefined, nodeMajor: 24, ...o });

/** A route of KIND with FIELDS. @param {"front" | "pass"} kind @param {object} [fields] */
const route = (kind, fields = {}) => ({
  ...findRoute("status"),
  kind,
  file: "loops/x.mjs",
  passWord: false,
  config: false,
  ...fields,
});

describe("decide", () => {
  const pinned = { kind: /** @type {const} */ ("run"), root: "/pinned" };

  it("runs the pinned release's command with the arguments, ahead of every other branch", () => {
    expect(plan({ args: ["--root"], pin: { ...pinned, executable: true } })).toEqual([
      "/pinned/bin/risa",
      "--root",
    ]);
  });

  it("fails open to this release when the pinned command isn't executable", () => {
    expect(plan({ args: ["nope"], pin: { ...pinned, executable: false } })).toEqual([
      "bash",
      "/tool/loops/prd.sh",
      "nope",
    ]);
  });

  it("prints the root for --root", () => {
    expect(plan({ args: ["--root"] })).toEqual(["printf", "%s\n", ROOT]);
  });

  it("starts the database tool for db migrate with --db, `db` dropped, and not without", () => {
    const db = route("pass");
    expect(plan({ args: ["db", "migrate", "--db", "url"], route: db })).toEqual([
      "node",
      "/tool/loops/store/db-cli.ts",
      "migrate",
      "--db",
      "url",
    ]);
    expect(plan({ args: ["db", "migrate", "--db=url"], route: db })[1]).toBe("/tool/loops/cli.ts");
  });

  it("hands an unknown word to prd.sh", () => {
    expect(plan({ args: ["nope", "a b", ""] })).toEqual(["bash", "/tool/loops/prd.sh", "nope", "a b", ""]);
  });

  it("starts a front route's file, the word dropped unless its record passes it", () => {
    const args = ["word", "-x"];
    expect(plan({ args, route: route("front") })).toEqual(["node", "/tool/loops/x.mjs", "-x"]);
    expect(plan({ args, route: route("front", { passWord: true }) })).toEqual([
      "node",
      "/tool/loops/x.mjs",
      "word",
      "-x",
    ]);
    expect(plan({ args, route: route("front", { passWord: true, words: ["--w"] }) })).toEqual([
      "node",
      "/tool/loops/x.mjs",
      "word",
      "--w",
      "-x",
    ]);
  });

  it("starts any other route at the front door on Node 24, through prd.sh on 22", () => {
    const r = route("pass");
    const tail = ["--route", recordOf(r), "word"];
    expect(plan({ args: ["word"], route: r })).toEqual(["node", "/tool/loops/cli.ts", ...tail]);
    expect(plan({ args: ["word"], route: r, nodeMajor: 22 })).toEqual([
      "bash",
      "/tool/loops/prd.sh",
      ...tail,
    ]);
  });
});

describe("a front plan with the backlog's config", () => {
  /** The plan run against a tool folder whose backlog_config is BODY. @param {string} body */
  const run = (body) => {
    const root = testTempDir("risa-launch-");
    mkdirSync(join(root, "loops"));
    writeFileSync(join(root, "loops", "backlog-config.sh"), `backlog_config() { ${body}; }\n`);
    writeFileSync(
      join(root, "loops", "x.mjs"),
      "console.log(JSON.stringify([process.env.GOT, ...process.argv.slice(2)]));\n",
    );
    const [program, ...args] = plan({
      root,
      args: ["word", "a b", ""],
      route: route("front", { config: true }),
    });
    const r = runGroup(program, args, { cwd: root, encoding: "utf8", limit: 30 });
    return { root, code: r.status, out: String(r.stdout) };
  };

  it("loads the config for the tool's root, then runs the file with the arguments", () => {
    const r = run('export GOT="$1"');
    expect({ code: r.code, got: JSON.parse(r.out) }).toEqual({ code: 0, got: [r.root, "a b", ""] });
  });

  it("exits 2, the file never started, when the config doesn't load", () => {
    const r = run("return 1");
    expect({ code: r.code, out: r.out }).toEqual({ code: 2, out: "" });
  });
});

describe("the entry", () => {
  const entry = fileURLToPath(new URL("./launch.ts", import.meta.url));
  const tool = fileURLToPath(new URL("../..", import.meta.url));

  /** @param {string[]} args */
  const run = (args) => {
    const r = runGroup("node", [entry, ...args], { encoding: "utf8", limit: 30 });
    return { code: r.status, out: String(r.stdout), err: String(r.stderr) };
  };

  it("prints an unknown word's plan, each item ended by a NUL, and says nothing", () => {
    expect(run(["nope", "two\nlines"])).toEqual({
      code: 0,
      out: ["bash", join(tool, "loops/prd.sh"), "nope", "two\nlines", ""].join("\0"),
      err: "",
    });
  });

  it("looks up help for no arguments and passes none on", () => {
    const help = /** @type {import("../routes.ts").Route} */ (findRoute("help"));
    expect(run([]).out.split("\0").slice(2)).toEqual(["--route", recordOf(help), ""]);
  });
});
