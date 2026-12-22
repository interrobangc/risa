// The inbox store's clone, finding the store and the store's projects: a temp bare repo
// stands in for the private one (private-store-fixture.mjs). Writes are in
// private-store-write.test.mjs, a folder of notes in private-store-notes.test.mjs.
import { execFile } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { StoreError, cloneName } from "./private-store-read.ts";
import {
  findStoreRepo,
  storeFor,
  storeProjectList,
  storeProjects,
  storeRoot,
} from "./private-store-write.ts";
import {
  FILE,
  HEAD,
  add,
  remote,
  root,
  store,
  useStoreFixture,
} from "../test-support/private-store-fixture.mjs";

useStoreFixture();

describe("the store's clone", () => {
  it("is under ~/.risa/inbox-store, or the folder RISA_INBOX_STORE names, made on first use", () => {
    expect(storeRoot({ HOME: "/home/x" })).toBe("/home/x/.risa/inbox-store");
    expect(storeRoot({ HOME: "/home/x", RISA_INBOX_STORE: "/s" })).toBe("/s");
    expect(cloneName("git@github.com:me/ideas.git")).toMatch(/^github\.com-me-ideas-[0-9a-f]{8}$/);
    expect(cloneName("https://github.com/me/ideas.git")).toMatch(/^github\.com-me-ideas-[0-9a-f]{8}$/);
    const s = store();
    expect(s.dir.startsWith(join(root, "clones-a"))).toBe(true);
    expect(existsSync(s.dir)).toBe(false);
    expect(s.read(FILE)).toBeNull();
    expect(existsSync(join(s.dir, "HEAD"))).toBe(true);
  });

  it("gives URLs that fold to one safe name clones of their own (a hash of the URL)", () => {
    const [a, b] = ["git@github.com:a/b-c.git", "git@github.com:a-b/c.git"];
    expect(cloneName(a).replace(/-[0-9a-f]{8}$/, "")).toBe(cloneName(b).replace(/-[0-9a-f]{8}$/, ""));
    expect(cloneName(a)).not.toBe(cloneName(b));
    expect(cloneName(a)).toBe(cloneName(a));
  });

  it("works from a relative RISA_INBOX_STORE: the clone and its temp index are at absolute paths", () => {
    const rel = relative(process.cwd(), join(root, "clones-rel"));
    expect(isAbsolute(rel)).toBe(false);
    const s = storeFor(remote, { env: { RISA_INBOX_STORE: rel } });
    expect(s.dir).toBe(join(root, "clones-rel", cloneName(remote)));
    expect(s.write(FILE, add("relative"), "m")).toMatch(/^[0-9a-f]{40}$/);
    expect(s.read(FILE)).toBe(`${HEAD}- relative\n`);
  });

  it("ends on one clone when processes make it at once: each loser uses the winner's", async () => {
    const clones = join(root, "clones-race");
    const url = new URL("./private-store-write.ts", import.meta.url).href;
    const script = `const m = await import(${JSON.stringify(url)}); console.log(String(m.storeFor(process.argv[1]).read(${JSON.stringify(FILE)})));`;
    store("seed").write(FILE, add("seen"), "m");
    const outs = await Promise.all(
      Array.from({ length: 6 }, () =>
        promisify(execFile)("node", ["--input-type=module", "-e", script, remote], {
          env: { ...process.env, RISA_INBOX_STORE: clones },
        }),
      ),
    );
    for (const { stdout } of outs) expect(stdout).toBe(`${HEAD}- seen\n\n`);
    expect(readdirSync(clones)).toEqual([cloneName(remote)]);
  });

  it("refuses a file that is a path past one folder: two folders, .., a leading slash", () => {
    for (const bad of ["a/b/c.md", "../x.md", "/x.md", "research/../x.md", "research/"])
      expect(() => store().read(bad)).toThrow(StoreError);
    expect(() => store().write("a/b/c.md", add("x"), "m")).toThrow(StoreError);
    expect(() => store().notes("..")).toThrow(StoreError);
  });
});

describe("finding the store", () => {
  it("counts two clones of one URL as one store (RISA-1067)", () => {
    const clones = join(root, "clones-a");
    const env = { RISA_INBOX_STORE: clones, RISA_MACHINE_CONFIG: join(root, "no-machine.json") };
    store("a").read(FILE);
    cpSync(join(clones, cloneName(remote)), join(clones, "an-older-name"), { recursive: true });
    expect(readdirSync(clones)).toHaveLength(2);
    expect(findStoreRepo({ env })).toBe(remote);
    storeFor(join(root, "other.git"), { env }).read(FILE);
    expect(() => findStoreRepo({ env })).toThrow(/holds 2 clones/);
  });
});

describe("the store's projects, a repo with the folder-form config (RISA-1108)", () => {
  const sample = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
  /** A folder at ROOT/DIR with CONFIG in each of FORMS (risa.json, .risa/config.json). */
  const repoWith = (/** @type {string} */ dir, /** @type {Record<string, any>} */ config, forms) => {
    const path = join(root, dir);
    mkdirSync(join(path, ".risa"), { recursive: true });
    for (const form of forms) writeFileSync(join(path, form), JSON.stringify(config));
    return path;
  };

  it("lists it by its folder-form file, beside a risa.json repo, leaving out one with none or both", () => {
    const folder = repoWith(
      "folder",
      { ...sample, name: "folder-app", inbox: { repo: remote, file: "folder.md" } },
      [".risa/config.json"],
    );
    const file = repoWith("file", { ...sample, name: "file-app", inbox: { repo: remote } }, ["risa.json"]);
    const none = repoWith("none", {}, []);
    const both = repoWith("both", { ...sample, name: "both-app", inbox: { repo: remote } }, [
      "risa.json",
      ".risa/config.json",
    ]);
    const machine = join(root, "machine.json");
    writeFileSync(machine, JSON.stringify({ repos: [none, folder, both, file].map((p) => ({ path: p })) }));
    const env = { RISA_MACHINE_CONFIG: machine, RISA_INBOX_STORE: join(root, "clones-p") };
    const got = storeProjects({ env }).map(({ config, ...p }) => ({ ...p, config: config.name }));
    expect(got).toEqual([
      {
        name: "folder-app",
        file: "folder.md",
        repo: remote,
        main: folder,
        configPath: join(folder, ".risa", "config.json"),
        config: "folder-app",
      },
      {
        name: "file-app",
        file: "file-app.md",
        repo: remote,
        main: file,
        configPath: join(file, "risa.json"),
        config: "file-app",
      },
    ]);
    expect(storeProjectList(remote, { env })).toEqual([
      { project: "folder", name: "folder-app", main: folder },
      { project: "file-app", name: "file-app", main: file },
    ]);
  });
});
