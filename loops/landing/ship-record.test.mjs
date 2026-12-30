// The ship's built-in record phase (chore-automation slice 3) and the backlog's `notify`
// field: the phase over a throwaway git repo with two tags, the hub and the send injected,
// and the field's parse, set and render. Every project, item and title is fictional.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import * as fmt from "../test-support/backlog-text.ts";
import { HubDown } from "../store/hub-db.ts";
import { recordPhase } from "./ship-phases.ts";
import { PHASES, nextPhases, readRecord, takeLock } from "./ship-record.ts";
import { deadPid } from "../test-support/tag-fixture.ts";
import { noticeText, previousTag, reportText } from "./ship-report.ts";
import { testTempDir } from "../test-support/test-temp.mjs";

const AT = "2026-11-28T10:00:00.000Z";
// The ids carry the fixture config's prefix: the parsers are on it.
const IDS = fmt.IDS;
const P = IDS.prefix;

const BACKLOG = `# Backlog

## Summary

## Items

### ${P}1 · feature · Knead the dough
- status: landed
- prd:
- owner:
- commit:
- notify: risa-sample

### ${P}2 · bug · Warm the oven
- status: landed
- prd:
- owner:
- commit:
- notify: risa-sample, risa-other

### ${P}3 · chore · Sweep the floor
- status: landed
- prd:
- owner:
- commit:

### ${P}4 · bug · A later fix
- status: landed
- prd:
- owner:
- commit:
`;

/** A repo whose history is item 1 (v0.1.0), items 2 and 3 (v0.2.0), item 4 (v0.3.0). */
function fixtureRepo() {
  const repo = testTempDir("ship-record-");
  const git = (/** @type {string[]} */ args) =>
    execFileSync("git", ["-c", "user.name=Sample", "-c", "user.email=sample@example.com", ...args], {
      cwd: repo,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  git(["init", "-q"]);
  const commit = (/** @type {string} */ subject) => git(["commit", "-q", "--allow-empty", "-m", subject]);
  commit(`feat(sample): knead the dough (${P}1)`);
  git(["tag", "v0.1.0"]);
  commit(`fix(sample): warm the oven (${P}2)`);
  commit(`chore(sample): sweep the floor (${P}3)`);
  git(["tag", "v0.2.0"]);
  commit(`fix(sample): a later fix (${P}4)`);
  git(["tag", "v0.3.0"]);
  return git;
}

/** The phase's options over GIT, with a recording hub and send. */
function harness(git, { hub } = {}) {
  const puts = [];
  const sent = [];
  const printed = [];
  const hubCall =
    hub ??
    ((/** @type {string} */ op, /** @type {any} */ a) => {
      if (op === "records.put") puts.push(a);
      return op === "records.list" ? [] : { written: true };
    });
  const opts = {
    project: "sample",
    main: "/fictional/sample",
    git,
    ids: IDS,
    items: () => fmt.parse(BACKLOG).items,
    send: (/** @type {any} */ m) => (sent.push(m), `sent to ${m.project}`),
    hub: { hub: hubCall, dir: testTempDir("ship-record-cache-"), log: () => {}, now: Date.parse(AT) },
    print: (/** @type {string} */ l) => printed.push(l),
  };
  return { opts, puts, sent, printed };
}

describe("the record phase in the runner", () => {
  it("is built in, after notify, and --from record runs it alone", () => {
    expect(PHASES.at(-1)).toEqual({ name: "record", hook: null });
    expect(nextPhases(null).run.slice(-2)).toEqual(["notify", "record"]);
    const phase = (/** @type {string} */ name) => ({ name, ok: true, at: AT, facts: [], tail: [] });
    const finished = {
      version: "0.2.0",
      startedAt: AT,
      phases: PHASES.map((p) => phase(p.name)),
      doneAt: AT,
    };
    expect(nextPhases(finished, { from: "record" })).toEqual({
      kept: finished.phases.slice(0, 4),
      run: ["record"],
    });
  });

  it("previousTag is the highest v tag below the version, by version order", () => {
    expect(previousTag(["v0.1.0", "v0.10.0", "v0.9.0", "v1.0.0", "vx"], "0.10.1")).toBe("v0.10.0");
    expect(previousTag(["v0.10.0", "v0.9.0"], "0.10.0")).toBe("v0.9.0");
    expect(previousTag(["v0.2.0"], "0.1.0")).toBeNull();
  });
});

describe("a ship an older release left", () => {
  const phase = (/** @type {string} */ name, /** @type {boolean} */ ok) =>
    `    {\n      "name": "${name}",\n      "ok": ${ok},\n      "at": "2026-12-01T10:00:00.000Z",\n      "facts": [\n        "tip=abc"\n      ],\n      "tail": []\n    }`;

  it("resumes at the phase that failed, from the record's bytes", () => {
    const dir = testTempDir("ship-old-record-");
    const phases = [phase("check", true), phase("ship", true), phase("smoke", false)].join(",\n");
    writeFileSync(
      join(dir, "1.2.3.json"),
      `{\n  "version": "1.2.3",\n  "startedAt": "2026-12-01T09:59:00.000Z",\n  "by": "coordinator",\n  "for": "${P}2",\n  "phases": [\n${phases}\n  ],\n  "doneAt": null\n}\n`,
    );
    const record = readRecord(dir, "1.2.3");
    expect(record).toMatchObject({ by: "coordinator", for: `${P}2`, doneAt: null });
    const next = nextPhases(record);
    expect(next).toMatchObject({ run: ["smoke", "notify", "record"] });
    expect("kept" in next && next.kept.map((p) => p.name)).toEqual(["check", "ship"]);
  });

  it("holds its lock while its pid or its hook lives, and leaves it once both are gone", () => {
    const dir = testTempDir("ship-old-lock-");
    const dead = deadPid();
    const held = (/** @type {string} */ text) => {
      writeFileSync(join(dir, ".lock"), text);
      return takeLock(dir, "1.2.4", process.pid);
    };
    expect(held(`${process.pid} 1.2.3\n`).why).toContain("a ship of 1.2.3 is running");
    expect(held(`${dead} 1.2.3 hook=${process.pid}\n`).why).toContain("a hook of the ship of 1.2.3");
    expect(held(`${dead} 1.2.3 hook=${dead}\n`)).toEqual({ ok: true });
    expect(readFileSync(join(dir, ".lock"), "utf8")).toBe(`${process.pid} 1.2.4\n`);
  });
});

describe("recordPhase", () => {
  it("writes one release record and tells each named project once, naming the item and its title", async () => {
    const { opts, puts, sent, printed } = harness(fixtureRepo());
    const r = await recordPhase("0.2.0", opts);
    expect(r).toMatchObject({ name: "record", ok: true, tail: [] });
    expect(puts).toHaveLength(1);
    expect(puts[0]).toMatchObject({
      kind: "releases",
      key: "sample@0.2.0",
      record: { project: "sample", version: "0.2.0", items: [`${P}2`, `${P}3`] },
    });
    expect(puts[0].record.commit).toMatch(/^[0-9a-f]{40}$/);
    const text = `sample v0.2.0 carries ${P}2 (Warm the oven), which you wait on or reported`;
    expect(sent).toEqual([
      { main: "/fictional/sample", project: "risa-sample", text, session: "ship" },
      { main: "/fictional/sample", project: "risa-other", text, session: "ship" },
    ]);
    const facts = ["release=sample@0.2.0 (2 items)", `told=risa-sample (${P}2)`, `told=risa-other (${P}2)`];
    expect(printed).toEqual(facts);
    expect(r.facts).toEqual(facts);
  });

  it("sends nothing for an item outside the release's range", async () => {
    const { opts, puts, sent, printed } = harness(fixtureRepo());
    const r = await recordPhase("0.3.0", opts);
    expect(r.ok).toBe(true);
    expect(puts.map((p) => p.record.items)).toEqual([[`${P}4`]]);
    expect(sent).toEqual([]);
    expect(printed).toEqual(["release=sample@0.3.0 (1 item)"]);
  });

  it("records and tells of no item still to do that an ordinary commit names (RISA-5673)", async () => {
    const at = async (/** @type {string | null} */ status) => {
      const { opts, puts, sent } = harness(fixtureRepo());
      const late = status ? [{ id: `${P}4`, title: "A later fix", notify: "risa-sample", status }] : [];
      const items = () => [...opts.items().filter((i) => i.id !== `${P}4`), ...late];
      const r = await recordPhase("0.3.0", { ...opts, items });
      expect(r.ok).toBe(true);
      return { items: puts[0].record.items, told: sent.length };
    };
    expect(await at("triaged")).toEqual({ items: [], told: 0 });
    expect(await at("landed")).toEqual({ items: [`${P}4`], told: 1 });
    // One the backlog doesn't know has nothing to say it landed.
    expect(await at(null)).toEqual({ items: [], told: 0 });
  });

  it("records and tells of a landed item no subject names, by the commit the backlog keeps (RISA-5673)", async () => {
    const git = fixtureRepo();
    const { opts, puts, sent } = harness(git);
    const commit = String(git(["rev-parse", "v0.3.0^{commit}"])).trim();
    const quiet = { id: `${P}5`, title: "A quiet oven", notify: "risa-sample", status: "landed", commit };
    const r = await recordPhase("0.3.0", { ...opts, items: () => [...opts.items(), quiet] });
    expect(r.ok).toBe(true);
    expect(puts[0].record.items).toEqual([`${P}4`, `${P}5`]);
    expect(sent.map((m) => m.text)).toEqual([expect.stringContaining(`${P}5 (A quiet oven)`)]);
  });

  it("reads the whole history for the first tag", async () => {
    const { opts, puts, sent } = harness(fixtureRepo());
    await recordPhase("0.1.0", opts);
    expect(puts[0].record.items).toEqual([`${P}1`]);
    expect(sent.map((m) => m.project)).toEqual(["risa-sample"]);
  });

  it("records nothing with no tag for the version", async () => {
    const { opts, puts, sent, printed } = harness(fixtureRepo());
    const r = await recordPhase("0.4.0", opts);
    expect(r.ok).toBe(true);
    expect(puts).toEqual([]);
    expect(sent).toEqual([]);
    expect(printed).toEqual(["release=none (no tag v0.4.0)"]);
  });

  it("a down hub fails the phase, sends nothing, and the report names it", async () => {
    const down = () => {
      throw new HubDown("no answer from the fictional hub");
    };
    const { opts, sent } = harness(fixtureRepo(), { hub: down });
    const r = await recordPhase("0.2.0", opts);
    expect(r.ok).toBe(false);
    expect(sent).toEqual([]);
    expect(r.tail).toEqual(["record: the hub can't serve the releases"]);
    const ok = (/** @type {string} */ name) => ({ name, ok: true, at: AT, facts: [], tail: [] });
    const text = reportText(
      {
        version: "0.2.0",
        startedAt: AT,
        phases: [...["check", "ship", "smoke", "notify"].map(ok), r],
        doneAt: null,
      },
      { name: "sample", cmd: "pnpm prd" },
    );
    expect(text).toContain("the ship stopped at record");
    expect(text).toContain("  record: the hub can't serve the releases");
  });

  it("a refused send fails the phase after the facts made so far", async () => {
    const { opts } = harness(fixtureRepo());
    const r = await recordPhase("0.2.0", {
      ...opts,
      send: () => {
        throw new Error("not sent: no project risa-sample");
      },
    });
    expect(r.ok).toBe(false);
    expect(r.facts).toEqual(["release=sample@0.2.0 (2 items)"]);
    expect(r.tail.at(-1)).toBe("record: not sent: no project risa-sample");
  });

  it("noticeText names every item, a missing title left out", () => {
    expect(noticeText("sample", "1.0.0", [{ id: `${P}2`, title: "Warm the oven" }, { id: `${P}9` }])).toBe(
      `sample v1.0.0 carries ${P}2 (Warm the oven), ${P}9, which you wait on or reported`,
    );
  });

  it("noticeText keeps a long release within the limit: titles cut, then none, then ids counted (RISA-5229)", () => {
    const items = Array.from({ length: 60 }, (_, i) => ({
      id: `${P}${i + 1}`,
      title: "Warm the oven ".repeat(9),
    }));
    const ids = (/** @type {string} */ text) => text.match(new RegExp(`${P}\\d+`, "g"))?.length;
    for (const [limit, named] of [
      [4000, 60],
      [900, 60],
      [300, undefined],
    ]) {
      const text = noticeText("sample", "1.0.0", items, limit);
      expect(text.length).toBeLessThanOrEqual(limit);
      expect(text).toMatch(/^sample v1\.0\.0 carries /);
      if (named) expect(ids(text)).toBe(named);
      else expect(Number(ids(text)) + Number(/ and (\d+) more/.exec(text)?.[1])).toBe(60);
    }
  });
});

describe("the notify field", () => {
  const plain = fmt.render(fmt.parse(BACKLOG.replace(/- notify: .*\n/g, "")));

  it("an item without it renders as it did before the field", () => {
    expect(plain).not.toContain("notify");
    expect(fmt.render(fmt.parse(plain))).toBe(plain);
  });

  it("round-trips through setField and render, and an empty value removes it", () => {
    const b = fmt.parse(plain);
    fmt.setField(fmt.find(b, `${P}3`), "notify", " risa-sample,risa-other ");
    const text = fmt.render(b);
    expect(text).toContain("- commit:\n- notify: risa-sample,risa-other\n");
    const again = fmt.parse(text);
    expect(fmt.find(again, `${P}3`).notify).toBe("risa-sample,risa-other");
    expect(fmt.render(again)).toBe(text);
    fmt.setField(fmt.find(again, `${P}3`), "notify", "");
    expect(fmt.find(again, `${P}3`)).not.toHaveProperty("notify");
    expect(fmt.render(again)).toBe(plain);
  });

  it("the refusal of an unknown key lists it", () => {
    expect(() => fmt.setField(fmt.find(fmt.parse(plain), `${P}1`), "notified", "x")).toThrow(
      /commit or notify/,
    );
  });
});
