// The inbox store's folder of notes (research): reads, writes, lists and batches, on a temp
// bare repo standing in for the private one (private-store-fixture.mjs).
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { storeFor } from "./private-store-write.ts";
import {
  FILE,
  HEAD,
  add,
  fast,
  onRemote,
  remote,
  root,
  store,
  useStoreFixture,
} from "../test-support/private-store-fixture.mjs";

useStoreFixture();

describe("a folder of notes (research)", () => {
  const note = (text) => () => text;
  /** The commit date git gives a commit on the remote. */
  const dateOf = (sha) => onRemote("log", "-1", "--format=%cs", sha);

  it("reads and writes a folder path, the commit changing only that path", () => {
    const a = store();
    a.write(FILE, add("inbox"), "m");
    const sha = a.write("research/a.md", note("# A\n"), "research: a");
    expect(onRemote("diff-tree", "--no-commit-id", "--name-only", "-r", sha)).toBe("research/a.md");
    expect(a.read("research/a.md")).toBe("# A\n");
    expect(store("b").read("research/a.md")).toBe("# A\n");
    expect(a.read(FILE)).toBe(`${HEAD}- inbox\n`);
  });

  it("lists the folder's notes sorted, each with its last commit's date", () => {
    const a = store();
    const b1 = a.write("research/b.md", note("# B\n"), "b");
    const a1 = a.write("research/a.md", note("# A\n"), "a");
    a.write("research/skip.txt", note("x"), "not a note");
    a.write("other/c.md", note("# C\n"), "elsewhere");
    expect(store("b").notes("research")).toEqual([
      { name: "a.md", changed: dateOf(a1) },
      { name: "b.md", changed: dateOf(b1) },
    ]);
    expect(dateOf(a1)).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("dates each note by its own last commit, in a bounded number of git calls (RISA-2786)", () => {
    const a = store();
    const on = (day, file, text) => {
      process.env.GIT_COMMITTER_DATE = `${day}T12:00:00Z`;
      a.write(file, note(text), "m");
    };
    try {
      on("2026-01-01", "research/a.md", "# A\n");
      on("2026-02-01", "research/b.md", "# B\n");
      on("2026-03-01", "research/a.md", "# A2\n");
      on("2026-04-01", "risa.md", "x\n");
      on("2026-05-01", "research/c.txt", "x");
    } finally {
      delete process.env.GIT_COMMITTER_DATE;
    }
    store("b").notes("research");
    /** @type {string[][]} */
    const calls = [];
    const counted = storeFor(remote, {
      env: { RISA_INBOX_STORE: join(root, "clones-b") },
      exec: /** @type {any} */ ((cmd, args, opts) => (calls.push(args), execFileSync(cmd, args, opts))),
    });
    expect(counted.notes("research", { fetch: false })).toEqual([
      { name: "a.md", changed: "2026-03-01" },
      { name: "b.md", changed: "2026-02-01" },
    ]);
    expect(calls.length).toBeLessThanOrEqual(3);
  });

  it("lists none for an empty store, a store with no such folder, or no clone with fetch: false", () => {
    expect(store().notes("research")).toEqual([]);
    store().write(FILE, add("x"), "m");
    expect(store().notes("research")).toEqual([]);
    store().write("research/a.md", note("# A\n"), "a");
    expect(store("c").notes("research", { fetch: false })).toEqual([]);
    expect(existsSync(store("c").dir)).toBe(false);
  });

  it("reads many notes in one batch as one read each gives them, in a bounded number of git calls (RISA-2786)", () => {
    const files = Array.from({ length: 40 }, (_, i) => `research/n${String(i).padStart(2, "0")}.md`);
    // Multibyte text and a note with no last newline: the batch splits git's output by
    // byte sizes, so a character count would cut the next note short.
    const textOf = (f, i) => (i % 3 ? `# Note ${i} · café ✓\n\nbody ${f}\n` : `no heading ${i} ✓`);
    store().writeFiles(
      files,
      () => Object.fromEntries(files.map((f, i) => [f, textOf(f, i)])),
      "notes",
      fast,
    );
    store().write(FILE, add("x"), "m");
    const asked = [...files, "research/missing.md", FILE];
    const one = store("b");
    one.read(FILE);
    const each = Object.fromEntries(asked.map((f) => [f, one.read(f, { fetch: false })]));
    /** @type {string[][]} */
    const calls = [];
    const counted = storeFor(remote, {
      env: { RISA_INBOX_STORE: join(root, "clones-b") },
      exec: /** @type {any} */ ((cmd, args, opts) => (calls.push(args), execFileSync(cmd, args, opts))),
    });
    const batch = counted.readMany(asked, { fetch: false });
    expect(batch).toEqual(each);
    expect(batch["research/n03.md"]).toBe(textOf("research/n03.md", 3));
    expect(batch["research/missing.md"]).toBeNull();
    expect(calls.length).toBeLessThanOrEqual(2);
    expect(store("c").readMany(files, { fetch: false })).toEqual(
      Object.fromEntries(files.map((f) => [f, null])),
    );
  });

  it("reads a batch whose missing path holds a space, keeping the files around it intact (RISA-2801)", () => {
    store().writeFiles(
      ["research/a.md", "research/b.md"],
      () => ({ "research/a.md": "# A\n", "research/b.md": "# B\n" }),
      "notes",
      fast,
    );
    store().write(FILE, add("x"), "m");
    // checkFile refuses a space, so the exec seam puts one into the batch's input: git
    // answers `<rev>:research/no such.md missing`, three words like a found object's header.
    const spaced = storeFor(remote, {
      env: { RISA_INBOX_STORE: join(root, "clones-b") },
      exec: /** @type {any} */ (
        (cmd, args, opts) =>
          execFileSync(
            cmd,
            args,
            args.includes("--batch")
              ? {
                  ...opts,
                  input: readFileSync(opts.stdio[0], "utf8").replace(
                    "research/no_such.md",
                    "research/no such.md",
                  ),
                  stdio: ["pipe", "pipe", "pipe"],
                }
              : opts,
          )
      ),
    });
    spaced.read(FILE);
    const asked = ["research/a.md", "research/no_such.md", "research/b.md"];
    expect(spaced.readMany(asked, { fetch: false })).toEqual({
      "research/a.md": "# A\n",
      "research/no_such.md": null,
      "research/b.md": "# B\n",
    });
  });

  it("leaves the folder out of files(): a note is never an inbox", () => {
    const a = store();
    a.write("risa.md", add("x"), "m");
    a.write("research/a.md", note("# A\n"), "a");
    expect(a.files()).toEqual(["risa.md"]);
  });
});
