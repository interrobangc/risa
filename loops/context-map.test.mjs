// The context map's reader (RISA-1901) on built lists and a temp repo, never this
// checkout's own map or files.
import { mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ContextMapError,
  MAP_PATH,
  contextOf,
  draftMap,
  hasContextClaim,
  hotPrefixes,
  loadMap,
  loadMapOrNull,
  mapProblems,
  moduleFiles,
  routeContextProblems,
  unknownAreas,
} from "./context-map.mjs";
import { hotCollision } from "./dispatch/dispatch-pick.mjs";
import { runGroup, testTempDir } from "./test-support/test-temp.mjs";

/** Git in REPO through a process group of its own; a failure throws. */
const git = (/** @type {string} */ repo, /** @type {string[]} */ ...args) => {
  const r = runGroup("git", ["-C", repo, ...args], { encoding: "utf8", limit: 30 });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${String(r.stderr ?? "").trim()}`);
};

/** Writes FILES (path to text) under ROOT. @param {string} root @param {Record<string, string>} files */
const write = (root, files) => {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
};

/** @param {Record<string, string[]>} byName @returns {import("./context-map.mjs").ContextMap} */
const mapOf = (byName) => ({
  contexts: Object.entries(byName).map(([name, modules]) => ({ name, purpose: `${name} things`, modules })),
});

describe("moduleFiles", () => {
  it("takes tracked and untracked modules and scripts, and leaves out tests, fixture folders, ignored and deleted files", () => {
    const repo = testTempDir("risa-context-map-");
    git(repo, "init", "-q");
    write(repo, {
      ".gitignore": "loops/ignored.mjs\n",
      "loops/a.mjs": "",
      "loops/b.sh": "",
      "loops/prompts/p.sh": "",
      "loops/a.test.mjs": "",
      "loops/fixture-project/f.mjs": "",
      "loops/docs/d.sh": "",
      "loops/gone.mjs": "",
      "loops/ignored.mjs": "",
      "loops/settings.json": "",
    });
    git(repo, "add", "-A");
    write(repo, { "loops/new.mjs": "" });
    unlinkSync(join(repo, "loops/gone.mjs"));
    expect(moduleFiles(repo)).toEqual(["loops/a.mjs", "loops/b.sh", "loops/new.mjs", "loops/prompts/p.sh"]);
  });
});

describe("contextOf", () => {
  it("prefers an exact entry over a folder, and the longest folder over a shorter one", () => {
    const map = mapOf({ store: ["backlog/"], deep: ["backlog/inner/"], land: ["backlog/plan.mjs"] });
    expect(contextOf(map, "backlog/plan.mjs")).toBe("land");
    expect(contextOf(map, "backlog/inner/x.mjs")).toBe("deep");
    expect(contextOf(map, "backlog/x.mjs")).toBe("store");
    expect(contextOf(map, "loops/x.mjs")).toBeUndefined();
  });
});

describe("a context's own folder (RISA-2881)", () => {
  const map = mapOf({ dispatch: ["loops/x.mjs"], landing: ["loops/dispatch/odd.mjs"], store: ["backlog/"] });

  it("maps a new file in loops/<context>/ with no entry, an exact listing elsewhere winning", () => {
    expect(contextOf(map, "loops/dispatch/new.mjs")).toBe("dispatch");
    expect(contextOf(map, "loops/dispatch/deep/new.ts")).toBe("dispatch");
    expect(contextOf(map, "loops/dispatch/odd.mjs")).toBe("landing");
    expect(contextOf(map, "loops/nocontext/y.mjs")).toBeUndefined();
  });

  it("leaves a module outside any context folder with no entry unmapped", () => {
    const files = ["loops/x.mjs", "loops/dispatch/new.mjs", "loops/dispatch/odd.mjs", "loops/loose.mjs"];
    expect(mapProblems(map, files, { folders: ["backlog/"] })).toEqual({
      unmapped: ["loops/loose.mjs"],
      twice: [],
      missing: [],
      unknownContext: [],
    });
  });
});

describe("mapProblems", () => {
  it("names an unmapped module, one listed twice, a listed path that's gone and an undefined context", () => {
    const map = mapOf({
      a: ["loops/a.mjs", "loops/gone.mjs", "ci/"],
      b: ["loops/a.mjs"],
      c: ["loops/c.mjs"],
    });
    map.contexts[2].purpose = "";
    expect(mapProblems(map, ["loops/a.mjs", "loops/c.mjs", "loops/new.mjs"], { folders: ["ci/"] })).toEqual({
      unmapped: ["loops/new.mjs"],
      twice: ["loops/a.mjs"],
      missing: ["loops/gone.mjs"],
      unknownContext: ["c"],
    });
  });

  it("finds nothing in a whole map, a folder entry covering its files", () => {
    const map = mapOf({ a: ["loops/a.mjs"], store: ["backlog/"] });
    expect(mapProblems(map, ["loops/a.mjs"], { folders: ["backlog/"] })).toEqual({
      unmapped: [],
      twice: [],
      missing: [],
      unknownContext: [],
    });
  });
});

describe("routeContextProblems (RISA-2444)", () => {
  it("names each route whose context the map doesn't define, none when all are", () => {
    const map = { contexts: [{ name: "store", purpose: "p", modules: [] }] };
    expect(routeContextProblems(map, [{ name: "doc", context: "store" }])).toEqual([]);
    expect(routeContextProblems(map, [{ name: "doc", context: "gone" }])).toEqual([
      `loops/commands/routes.ts: doc's context "gone" isn't in ${MAP_PATH}: name a context it defines`,
    ]);
  });
});

describe("draftMap", () => {
  it("places by the name's first word, then by most imports and importers, then shared", () => {
    const files = [
      "loops/fleet-x.mjs",
      "loops/hub-y.mjs",
      "loops/helper.mjs",
      "loops/user.mjs",
      "loops/alone.mjs",
    ];
    /** @type {[string, string][]} */
    const imports = [
      // helper: a fleet module and a fleet folder
      ["loops/fleet-x.mjs", "loops/helper.mjs"],
      ["loops/helper.mjs", "backlog/b.mjs"],
      ["loops/user.mjs", "loops/helper.mjs"],
      // user: placed only once helper is, a pass later
    ];
    const draft = draftMap(files, imports, {
      words: { fleet: "fleet", hub: "store" },
      folders: { "backlog/": "fleet" },
    });
    const at = (/** @type {string} */ f) => contextOf(draft, f);
    expect(at("loops/fleet-x.mjs")).toBe("fleet");
    expect(at("loops/hub-y.mjs")).toBe("store");
    expect(at("loops/helper.mjs")).toBe("fleet");
    expect(at("loops/user.mjs")).toBe("fleet");
    expect(at("loops/alone.mjs")).toBe("shared");
    expect(at("backlog/b.mjs")).toBe("fleet");
  });

  it("goes with the majority of a module's neighbours", () => {
    const files = ["loops/hub-a.mjs", "loops/hub-b.mjs", "loops/fleet-c.mjs", "loops/mid.mjs"];
    /** @type {[string, string][]} */
    const imports = [
      ["loops/mid.mjs", "loops/fleet-c.mjs"],
      ["loops/mid.mjs", "loops/hub-a.mjs"],
      ["loops/hub-b.mjs", "loops/mid.mjs"],
    ];
    const draft = draftMap(files, imports, { words: { fleet: "fleet", hub: "store" }, folders: {} });
    expect(contextOf(draft, "loops/mid.mjs")).toBe("store");
  });
});

describe("loadMap", () => {
  it("reads a map and throws its named error on broken JSON or a wrong shape", () => {
    const root = testTempDir("risa-context-map-");
    write(root, { [MAP_PATH]: JSON.stringify(mapOf({ a: ["loops/a.mjs"] })) });
    expect(loadMap(root).contexts[0].name).toBe("a");
    write(root, { [MAP_PATH]: "{ not json" });
    expect(() => loadMap(root)).toThrow(ContextMapError);
    write(root, { [MAP_PATH]: JSON.stringify({ contexts: [{ name: "a", modules: "loops/a.mjs" }] }) });
    expect(() => loadMap(root)).toThrow(ContextMapError);
  });
});

describe("a context claimed as hot (RISA-1908)", () => {
  const map = mapOf({
    landing: ["loops/land.mjs", "release/"],
    store: ["backlog/", "loops/landing/odd.mjs"],
  });

  it("expands a claim to the context's folder and listed modules, keeping a path as written", () => {
    expect(hotPrefixes(["context:landing", "docs/x.md"], map).sort()).toEqual(
      ["docs/x.md", "loops/land.mjs", "loops/landing/", "release/"].sort(),
    );
  });

  it("over-claims a module another context lists in the claimed context's folder", () => {
    const paths = hotPrefixes(["context:landing"], map);
    expect(hotCollision(paths, ["loops/landing/odd.mjs"])).toBe("loops/landing/odd.mjs");
    expect(hotCollision(hotPrefixes(["context:store"], map), ["loops/landing/odd.mjs"])).toBe(
      "loops/landing/odd.mjs",
    );
  });

  it("names an unknown context, which expands to nothing", () => {
    expect(unknownAreas(["context:gone", "context:store", "loops/a.mjs"], map)).toEqual(["context:gone"]);
    expect(hotPrefixes(["context:gone", "loops/a.mjs"], map)).toEqual(["loops/a.mjs"]);
  });

  it("names every claim with no map, and keeps only the paths", () => {
    expect(unknownAreas(["context:store", "loops/a.mjs", "context:landing"], null)).toEqual([
      "context:store",
      "context:landing",
    ]);
    expect(hotPrefixes(["context:store", "loops/a.mjs"], null)).toEqual(["loops/a.mjs"]);
  });

  it("tells a list claiming a context from one of paths only", () => {
    expect(hasContextClaim(["loops/a.mjs", "context:gone"])).toBe(true);
    expect(hasContextClaim(["loops/a.mjs", "docs/context.md"])).toBe(false);
  });

  it("makes two rows claiming one context collide", () => {
    const a = hotPrefixes(["context:landing"], map);
    const b = hotPrefixes(["docs/y.md", "context:landing"], map);
    expect(hotCollision(a, b)).not.toBeNull();
    expect(hotCollision(a, ["backlog/x.mjs"])).toBeNull();
  });

  it("reads no map from a repo that has none", () => {
    const root = testTempDir("risa-context-map-");
    expect(loadMapOrNull(root)).toBeNull();
    write(root, { [MAP_PATH]: JSON.stringify(mapOf({ a: [] })) });
    expect(loadMapOrNull(root)?.contexts[0].name).toBe("a");
  });
});
