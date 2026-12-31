// The release records (loops/landing/releases.ts): the ids between two tags on a throwaway repo,
// the pure lookups, and the hub-only record helper (loops/store/hub-kinds.ts) with the hub call
// injected, plus the hub's records.put taking the new kinds.
import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { backlogIds } from "../config/config.ts";
import { HubDown, connect } from "../store/hub-db.ts";
import { OPS } from "../store/hub-ops.ts";
import { itemsBetween, listReleases, notices, putRelease, releaseCarrying, workBetween } from "./releases.ts";
import { breakingSince } from "./tag-rules.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { runShort, tempDir, testTempDir } from "../test-support/test-temp.mjs";

const T0 = "2026-12-01T09:00:00.000Z";
const IDS = backlogIds({ backlog: { idPrefix: "BAKE", formerIdPrefix: "OVEN" } });

const WHO = { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
for (const as of ["AUTHOR", "COMMITTER"])
  Object.assign(WHO, { [`GIT_${as}_NAME`]: "Pat Baker", [`GIT_${as}_EMAIL`]: "pat@bakery.test" });

/** The repo at DIR: its git, and a commit of a file of its own. */
function repoAt(/** @type {string} */ dir) {
  const git = (/** @type {string[]} */ args) => {
    const env = { ...process.env, ...WHO };
    const r = runShort("git", args, { cwd: dir, env, encoding: "utf8", limit: 60 });
    if (r.status !== 0)
      throw Object.assign(new Error(`git ${args.join(" ")}: ${r.stderr}`), { status: r.status });
    return String(r.stdout);
  };
  let made = 0;
  const commit = (/** @type {string} */ message) => {
    writeFileSync(join(dir, `loaf-${++made}`), message);
    git(["add", "-A"]);
    git(["commit", "-q", "-m", message]);
    const ref = readFileSync(join(dir, ".git/HEAD"), "utf8").trim().replace("ref: ", "");
    return readFileSync(join(dir, ".git", ref), "utf8").trim();
  };
  return { git, commit };
}

/** A throwaway repo at v0.1.0, a copy of the first one made. */
let template = "";
function newRepo() {
  if (!template) {
    template = tempDir("releases-template-");
    const { git, commit } = repoAt(template);
    git(["init", "-q", "-b", "main"]);
    commit("feat(oven): a first loaf (BAKE-1)");
    git(["tag", "v0.1.0"]);
  }
  const dir = testTempDir("releases-repo-");
  cpSync(template, dir, { recursive: true });
  return repoAt(dir);
}

/** Three commits, each tagged; returns its git. */
function repoWithTags() {
  const { git, commit } = newRepo();
  commit("fix(oven): crust and rise (BAKE-2, OVEN-3)");
  git(["tag", "v0.2.0"]);
  commit("feat(shop): opening hours (BAKE-4, BAKE-2)");
  git(["tag", "v0.3.0"]);
  return git;
}

describe("itemsBetween", () => {
  it("gives the ids between two tags, former ids too, and from the start with no previous tag", () => {
    const git = repoWithTags();
    expect(itemsBetween("v0.1.0", "v0.3.0", { git, ids: IDS })).toEqual(["BAKE-2", "BAKE-3", "BAKE-4"]);
    expect(itemsBetween("v0.2.0", "v0.3.0", { git, ids: IDS })).toEqual(["BAKE-4", "BAKE-2"]);
    expect(itemsBetween(null, "v0.2.0", { git, ids: IDS })).toEqual(["BAKE-1", "BAKE-2", "BAKE-3"]);
  });
});

describe("itemsBetween past a revert (RISA-5673)", () => {
  const between = (/** @type {string[]} */ ...subjects) => {
    const { git, commit } = newRepo();
    for (const s of subjects) commit(s);
    return itemsBetween("v0.1.0", "HEAD", { git, ids: IDS });
  };

  it("leaves out an id a later revert names, in either form, and keeps one named again after it", () => {
    const fix = "fix(oven): crust (BAKE-2)";
    const other = "fix(oven): rise (BAKE-3)";
    const back = "revert(oven): the crust waits (BAKE-2)";
    expect(between(fix, other, back)).toEqual(["BAKE-3"]);
    expect(between(fix, other, `Revert "${fix}"`)).toEqual(["BAKE-3"]);
    expect(between(fix, `Revert "${fix}"`, `Revert "Revert "${fix}""`)).toEqual(["BAKE-2"]);
    expect(between(fix, `Revert "${fix}"`, `Reapply "${fix}"`)).toEqual(["BAKE-2"]);
    expect(between(fix, back, `Revert "${back}"`)).toEqual(["BAKE-2"]);
    expect(between(fix, "revert(oven): the crust waits (OVEN-2)", fix)).toEqual(["BAKE-2"]);
    // Of the backlog tool's word of an item, one before the last tag too, neither says a thing of its work.
    const note = "chore(backlog): BAKE-2: note";
    expect(between(fix, `Revert "${note}"`)).toEqual(["BAKE-2"]);
    expect(between(`Revert "${note}"`, `Reapply "${note}"`)).toEqual([]);
    expect(between("fix(oven): a revert keeps its crumbs (BAKE-2)")).toEqual(["BAKE-2"]);
  });

  it("leaves out what a revert names by its commit alone, a landing's whole branch too, until that is reverted", () => {
    const { git, commit } = newRepo();
    const now = () => workBetween("v0.1.0", "HEAD", { git, ids: IDS });
    git(["checkout", "-q", "-b", "side"]);
    const page = commit("feat(shop): a page");
    commit("fix(shop): its hours (BAKE-5)");
    git(["checkout", "-q", "main"]);
    git(["merge", "-q", "--no-ff", "-m", "feat(shop): land it", "side"]);
    expect(now().commits).toContain(page);
    expect([...now().named.keys()]).toEqual(["BAKE-5"]);
    const landing = git(["rev-parse", "HEAD"]).trim();
    const undo = commit(`fix: the shop as it was\n\nThis reverts commit ${landing}, reversing changes.`);
    expect(now().commits).not.toContain(page);
    expect(now().named.size).toBe(0);
    commit(`fix: the shop back\n\nThis reverts commit ${undo}.`);
    expect(now().commits).toContain(page);
    expect([...now().named.keys()]).toEqual(["BAKE-5"]);
  });

  it("goes by the parent git's own revert of a merge goes back to: with -m 2 the trunk's work is out, the branch's stays", () => {
    for (const side of ["1", "2"]) {
      const { git, commit } = newRepo();
      const now = () => [...workBetween("v0.1.0", "HEAD", { git, ids: IDS }).named.keys()].sort();
      git(["checkout", "-q", "-b", "side"]);
      commit("fix(shop): its hours (BAKE-5)");
      git(["checkout", "-q", "main"]);
      commit("fix(oven): the crust (BAKE-2)");
      git(["merge", "-q", "--no-ff", "-m", "feat(shop): land the hours (BAKE-5, BAKE-6)", "side"]);
      expect(now()).toEqual(["BAKE-2", "BAKE-5", "BAKE-6"]);
      git(["revert", "--no-edit", "-m", side, "HEAD"]);
      expect(now(), `-m ${side}`).toEqual(side === "1" ? ["BAKE-2"] : ["BAKE-5", "BAKE-6"]);
      git(["revert", "--no-edit", "HEAD"]);
      expect(now(), `-m ${side}, undone`).toEqual(["BAKE-2", "BAKE-5", "BAKE-6"]);
    }
  });

  it("leaves out an item a landing names too, once its fix alone is reverted by its commit, until it lands again", () => {
    const { git, commit } = newRepo();
    const now = () => itemsBetween("v0.1.0", "HEAD", { git, ids: IDS });
    git(["checkout", "-q", "-b", "side"]);
    const fix = commit("fix(oven): crust (BAKE-2)");
    git(["checkout", "-q", "main"]);
    git(["merge", "-q", "--no-ff", "-m", "fix(oven): land it (BAKE-2)", "side"]);
    expect(now()).toEqual(["BAKE-2"]);
    const undo = commit(`fix: the crust as it was\n\nThis reverts commit ${fix}.`);
    expect(now()).toEqual([]);
    commit(`fix: the crust back\n\nThis reverts commit ${undo.slice(0, 9)}.`);
    expect(now()).toEqual(["BAKE-2"]);
    // The backlog tool's word of an item, taken back, is none of its work.
    const note = commit("chore(backlog): BAKE-2: note\n\nBacklog-Tool: note");
    commit(`Revert "chore(backlog): BAKE-2: note"\n\nThis reverts commit ${note}.`);
    expect(now()).toEqual(["BAKE-2"]);
  });

  it("leaves out an item the landing alone names once a fix it brought is reverted, and keeps those its other fixes name", () => {
    const { git, commit } = newRepo();
    git(["checkout", "-q", "-b", "side"]);
    const fix = commit("fix(oven): crust, naming no item");
    const rise = commit("fix(oven): rise (BAKE-3)");
    git(["checkout", "-q", "main"]);
    git(["merge", "-q", "--no-ff", "-m", "fix(oven): land both (BAKE-2, BAKE-3)", "side"]);
    const now = () => itemsBetween("v0.1.0", "HEAD", { git, ids: IDS });
    const landing = git(["rev-parse", "HEAD"]).trim();
    commit(`fix: the crust as it was\n\nThis reverts commit ${fix}.`);
    expect(now()).toEqual(["BAKE-3"]);
    // One that names its own item takes that alone.
    git(["reset", "-q", "--hard", landing]);
    commit(`fix: the rise as it was\n\nThis reverts commit ${rise}.`);
    expect(now()).toEqual(["BAKE-2"]);
  });

  it("leaves out an item a revert by its commit names in its own subject, whatever its type, until that is reverted", () => {
    const { git, commit } = newRepo();
    const now = () => itemsBetween("v0.1.0", "HEAD", { git, ids: IDS });
    const fix = commit("fix(oven): crust (BAKE-2)");
    const undo = commit(`fix(oven): undo crust (BAKE-2)\n\nThis reverts commit ${fix}.`);
    expect(now()).toEqual([]);
    commit(`fix(oven): the crust back\n\nThis reverts commit ${undo}.`);
    expect(now()).toEqual(["BAKE-2"]);
  });

  it("keeps an item a landing alone names whose own commit, by the backlog, still stands", () => {
    const { git, commit } = newRepo();
    git(["checkout", "-q", "-b", "side"]);
    const crust = commit("fix(oven): crust, naming no item");
    const rise = commit("fix(oven): rise, naming none either");
    git(["checkout", "-q", "main"]);
    git(["merge", "-q", "--no-ff", "-m", "fix(oven): land both (BAKE-2, BAKE-3)", "side"]);
    commit(`fix: the crust as it was\n\nThis reverts commit ${crust}.`);
    const items = () => [
      { id: "BAKE-2", commit: crust },
      { id: "BAKE-3", commit: rise.slice(0, 9) },
    ];
    expect(itemsBetween("v0.1.0", "HEAD", { git, ids: IDS, items })).toEqual(["BAKE-3"]);
  });

  it("goes by the commit the backlog keeps where the subject names no item: its work, and what a revert of it takes", () => {
    const { git, commit } = newRepo();
    const fix = commit("fix(oven): crust, naming no item");
    const items = [{ id: "OVEN-2", commit: `${fix.slice(0, 9)}, ${"f".repeat(40)}` }];
    const now = () => itemsBetween("v0.1.0", "HEAD", { git, ids: IDS, items: () => items });
    expect(now()).toEqual(["BAKE-2"]);
    const undo = commit(`fix(oven): undo crust (BAKE-2)\n\nThis reverts commit ${fix}.`);
    expect(now()).toEqual([]);
    // With nothing to say whose the commit was, the revert's own subject does.
    expect(itemsBetween("v0.1.0", "HEAD", { git, ids: IDS })).toEqual([]);
    // Another item, of which taking the first back is the work.
    items.push({ id: "BAKE-4", commit: undo });
    expect(now()).toEqual(["BAKE-4"]);
  });

  it("restores nothing by a landing's subject that was taken back on the branch it brings", () => {
    const { git, commit } = newRepo();
    git(["checkout", "-q", "-b", "side"]);
    const fix = commit("fix(oven): crust (BAKE-2)");
    commit(`fix(oven): no crust yet\n\nThis reverts commit ${fix}.`);
    commit("fix(oven): rise (BAKE-3)");
    commit("fix(oven): salt (BAKE-5)");
    commit("revert(oven): the salt waits (BAKE-5)");
    git(["checkout", "-q", "main"]);
    const land = () =>
      git(["merge", "-q", "--no-ff", "-m", "fix(oven): land them (BAKE-2, BAKE-3, BAKE-5)", "side"]);
    land();
    const now = () => itemsBetween("v0.1.0", "HEAD", { git, ids: IDS });
    expect(now()).toEqual(["BAKE-3"]);
    // Done again there, it lands.
    git(["checkout", "-q", "side"]);
    commit("fix(oven): crust once more (BAKE-2)");
    git(["checkout", "-q", "main"]);
    land();
    expect(now().sort()).toEqual(["BAKE-2", "BAKE-3"]);
  });

  it("takes in no item for a revert of what an older release carried", () => {
    const { git, commit } = newRepo();
    const fix = commit("fix(oven): crust (BAKE-2)");
    const note = commit("chore(backlog): BAKE-3: note\n\nBacklog-Tool: note");
    git(["tag", "v0.2.0"]);
    commit(`fix(oven): undo crust (BAKE-2)\n\nThis reverts commit ${fix}.`);
    commit(`Revert "chore(backlog): BAKE-3: note"\n\nThis reverts commit ${note}.`);
    commit(`fix(oven): no glaze (BAKE-4)\n\nThis reverts commit ${"e".repeat(40)}.`);
    expect(itemsBetween("v0.2.0", "HEAD", { git, ids: IDS })).toEqual([]);
  });

  it("leaves the work a revert takes back by its item alone out of the commits, until it is done again", () => {
    const { git, commit } = newRepo();
    const now = () => workBetween("v0.1.0", "HEAD", { git, ids: IDS });
    const fix = commit("feat(oven)!: new crust (BAKE-2)");
    const other = commit("fix(oven): rise (BAKE-3)");
    commit("revert(oven): the crust waits (BAKE-2)");
    expect(now().commits).not.toContain(fix);
    expect(now().commits).toContain(other);
    expect(now().messages.join("\n")).not.toContain("new crust");
    // Done anew it is other work: the first try, breaking, stays out. Its revert undone, it is back.
    const back = git(["rev-parse", "HEAD"]).trim();
    const again = commit("feat(oven): the crust again (BAKE-2)");
    expect(now().commits).toContain(again);
    expect(now().commits).not.toContain(fix);
    expect([...now().named.keys()].sort()).toEqual(["BAKE-2", "BAKE-3"]);
    for (const undone of [
      `Revert "revert(oven): the crust waits (BAKE-2)"`,
      `fix: the crust back\n\nThis reverts commit ${back}.`,
    ]) {
      git(["reset", "-q", "--hard", back]);
      commit(undone);
      expect(now().commits, undone).toContain(fix);
    }
  });

  it("leaves out a hotfix's item its branch took back, whichever naming commit the backlog keeps", () => {
    const { git, commit } = newRepo();
    git(["checkout", "-q", "-b", "side"]);
    const fix = commit("fix(oven): crust (BAKE-2)");
    commit("fix(oven): rise (BAKE-3)");
    const undo = commit("revert(oven): the crust waits (BAKE-2)");
    git(["checkout", "-q", "main"]);
    git(["merge", "-q", "--no-ff", "-m", "fix(oven): land it (BAKE-2, BAKE-3)", "side"]);
    const merge = git(["rev-parse", "HEAD"]).trim();
    for (const kept of [fix, undo, merge]) {
      const items = () => [{ id: "BAKE-2", commit: kept.slice(0, 7) }];
      expect(itemsBetween("v0.1.0", "HEAD", { git, ids: IDS, items }), kept).toEqual(["BAKE-3"]);
    }
  });

  it("counts a revert that is an item's own work, by the backlog, where nothing before it names the item", () => {
    const { git, commit } = newRepo();
    const back = commit("revert(oven): no glaze for now (BAKE-4)");
    const items = () => [{ id: "BAKE-4", commit: back }];
    expect(itemsBetween("v0.1.0", "HEAD", { git, ids: IDS, items })).toEqual(["BAKE-4"]);
    expect(itemsBetween("v0.1.0", "HEAD", { git, ids: IDS })).toEqual([]);
    // Undone itself, that work is gone; the undoing undone, it is back; and so by turns.
    for (const left of [[], ["BAKE-4"], [], ["BAKE-4"]]) {
      git(["revert", "--no-edit", "HEAD"]);
      expect(itemsBetween("v0.1.0", "HEAD", { git, ids: IDS, items })).toEqual(left);
    }
  });

  it("counts such a revert of a commit that names no item too, and takes one back by an id of four characters up", () => {
    const { git, commit } = newRepo();
    const glaze = commit("feat(oven): glaze");
    const back = commit(`revert(oven): remove glaze (BAKE-4)\n\nThis reverts commit ${glaze}.`);
    const removal = () => [{ id: "BAKE-4", commit: back }];
    expect(itemsBetween("v0.1.0", "HEAD", { git, ids: IDS, items: removal })).toEqual(["BAKE-4"]);
    const fix = commit("fix(oven): crust, naming no item");
    const items = () => [{ id: "BAKE-2", commit: fix.slice(0, 6) }];
    expect(itemsBetween("v0.1.0", "HEAD", { git, ids: IDS, items })).toEqual(["BAKE-2"]);
    commit(`fix: the crust as it was\n\nThis reverts commit ${fix.slice(0, 6)}.`);
    expect(itemsBetween("v0.1.0", "HEAD", { git, ids: IDS, items })).toEqual([]);
  });

  it("leaves a landing's own words out too, once a revert takes back its item by name", () => {
    const { git, commit } = newRepo();
    const now = () => workBetween("v0.1.0", "HEAD", { git, ids: IDS }).messages.join("\n");
    git(["checkout", "-q", "-b", "side"]);
    commit("feat(oven)!: a hotter crust");
    git(["checkout", "-q", "main"]);
    git(["merge", "-q", "--no-ff", "-m", "feat(oven)!: land the crust (BAKE-2)", "side"]);
    expect(now()).toContain("feat(oven)!: land the crust");
    commit("revert(oven): withdraw the crust (BAKE-2)");
    commit("fix(oven): a milder crust (BAKE-2)");
    expect(now()).not.toContain("feat(oven)!");
    expect(now()).toContain("a milder crust");
  });

  it("leaves a landing's words out once the fix it brought is reverted by git, and keeps them while another stands", () => {
    for (const second of [false, true]) {
      const { git, commit } = newRepo();
      const now = () => workBetween("v0.1.0", "HEAD", { git, ids: IDS }).messages.join("\n");
      git(["checkout", "-q", "-b", "side"]);
      const fix = commit("fix(oven): a hotter crust (BAKE-2)");
      if (second) commit("fix(oven): a thinner crust (BAKE-2)");
      git(["checkout", "-q", "main"]);
      git(["merge", "-q", "--no-ff", "-m", "feat(oven)!: land the crust (BAKE-2)", "side"]);
      git(["revert", "--no-edit", fix]);
      expect(now().includes("feat(oven)!: land the crust"), `a second fix: ${second}`).toBe(second);
      git(["revert", "--no-edit", "HEAD"]);
      expect(now()).toContain("feat(oven)!: land the crust");
    }
  });

  it("keeps an item whose work is a revert where its landing brought the reverted commit too", () => {
    const { git, commit } = newRepo();
    git(["checkout", "-q", "-b", "side"]);
    const glaze = commit("feat(oven): glaze");
    const back = commit(`revert(oven): remove glaze (BAKE-4)\n\nThis reverts commit ${glaze}.`);
    commit("fix(oven): rise (BAKE-3)");
    git(["checkout", "-q", "main"]);
    git(["merge", "-q", "--no-ff", "-m", "feat(oven): land both (BAKE-3, BAKE-4)", "side"]);
    const items = () => [{ id: "BAKE-4", commit: back }];
    expect(itemsBetween("v0.1.0", "HEAD", { git, ids: IDS, items }).sort()).toEqual(["BAKE-3", "BAKE-4"]);
  });

  it("leaves out an older release's revert that was an item's work, undone since, and what undid it is its own item's", () => {
    const { git, commit } = newRepo();
    const back = commit("revert(oven): remove glaze (BAKE-4)");
    git(["tag", "v0.2.0"]);
    git(["revert", "--no-edit", "HEAD"]);
    const undo = git(["rev-parse", "HEAD"]).trim();
    const glaze = { id: "BAKE-4", commit: back };
    expect(itemsBetween("v0.2.0", "HEAD", { git, ids: IDS, items: () => [glaze] })).toEqual([]);
    const items = () => [glaze, { id: "BAKE-5", commit: undo }];
    for (const from of ["v0.1.0", "v0.2.0"])
      expect(itemsBetween(from, "HEAD", { git, ids: IDS, items }), from).toEqual(["BAKE-5"]);
  });

  it("puts back an item whose fix an older release took back, once that revert is undone", () => {
    const { git, commit } = newRepo();
    const fix = commit("fix(oven): crust (BAKE-2)");
    const undo = commit(`revert(oven): the crust waits (BAKE-2)\n\nThis reverts commit ${fix}.`);
    git(["tag", "v0.2.0"]);
    git([
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      `Revert "revert(oven): the crust waits (BAKE-2)"\n\nThis reverts commit ${undo}.`,
    ]);
    const items = () => [{ id: "BAKE-2", commit: undo }];
    expect(itemsBetween("v0.2.0", "HEAD", { git, ids: IDS, items })).toEqual(["BAKE-2"]);
  });

  /** A repo whose branch of COMMITS (each a message, or what makes one) is landed under SUBJECT; then what reads it. */
  const landedRepo = () => {
    const { git, commit } = newRepo();
    let n = 0;
    return {
      git,
      commit,
      land(/** @type {string} */ subject, /** @type {(string | (() => void))[]} */ ...commits) {
        git(["checkout", "-q", "-b", `side-${++n}`]);
        const made = commits.map((c) => (typeof c === "string" ? commit(c) : c()));
        git(["checkout", "-q", "main"]);
        git(["merge", "-q", "--no-ff", "-m", subject, `side-${n}`]);
        return { made, id: git(["rev-parse", "HEAD"]).trim() };
      },
      now(items = () => /** @type {{ id: string, commit?: string }[]} */ ([]), from = "v0.1.0") {
        const { named, messages } = workBetween(from, "HEAD", { git, ids: IDS, items });
        return { ids: [...named.keys()].sort(), breaking: breakingSince(messages) };
      },
    };
  };

  it("drops a mixed landing's breaking words once the breaking work it brought is gone, by name or by git", () => {
    for (const byGit of [false, true]) {
      const { git, land, now } = landedRepo();
      const { made } = land(
        "feat(api)!: require a token and trim logs (BAKE-2, BAKE-3)",
        ...["feat(api)!: require a token (BAKE-2)", "fix(log): trim lines (BAKE-3)"],
      );
      expect(now()).toEqual({ ids: ["BAKE-2", "BAKE-3"], breaking: true });
      const back = byGit
        ? () => void git(["revert", "--no-edit", String(made[0])])
        : "revert(api): no token yet (BAKE-2)";
      land("fix(api): no token yet (BAKE-4)", back);
      expect(now(), String(byGit)).toEqual({ ids: ["BAKE-3", "BAKE-4"], breaking: false });
    }
  });

  it("keeps a landing's own breaking word where nothing it brought says so", () => {
    const { land, now } = landedRepo();
    land("feat(api)!: require a token (BAKE-2)", "feat(api): a token (BAKE-2)", "fix(log): trim (BAKE-3)");
    expect(now().breaking).toBe(true);
  });

  it("keeps a landing's breaking word where the breaking work gone from its branch is of an item it doesn't name", () => {
    const { land, now } = landedRepo();
    land(
      "feat(cli)!: remove an option (BAKE-3)",
      ...[
        "feat(api)!: require a token (BAKE-2)",
        "revert(api): it waits (BAKE-2)",
        "feat(cli): remove an option (BAKE-3)",
      ],
    );
    expect(now()).toEqual({ ids: ["BAKE-3"], breaking: true });
  });

  it("takes an unnamed breaking commit for its landing's one item though another commit there names that too", () => {
    const { commit, land, now } = landedRepo();
    land(
      "feat(api): require a token (BAKE-2)",
      "feat(api)!: require a token",
      "fix(api): its message (BAKE-2)",
    );
    expect(now().breaking).toBe(true);
    commit("revert(api): no token yet (BAKE-2)");
    expect(now()).toEqual({ ids: [], breaking: false });
  });

  it("counts what an older release's merge brought once its revert is undone, but what its branch had withdrawn", () => {
    const { git, land, now } = landedRepo();
    land(
      "chore: the token branch",
      ...[
        "feat(api)!: require a token (BAKE-2)",
        "fix(log): trim (BAKE-3)",
        "revert(log): not trimmed (BAKE-3)",
      ],
    );
    git(["revert", "--no-edit", "-m", "1", "HEAD"]);
    git(["tag", "v0.2.0"]);
    git(["revert", "--no-edit", "HEAD"]);
    expect(now(undefined, "v0.2.0")).toEqual({ ids: ["BAKE-2"], breaking: true });
  });

  it("leaves out an older hotfix that was a revert, kept by its landing, once its commit is undone", () => {
    const { git, land, now } = landedRepo();
    const { id } = land("fix(switch): land it (BAKE-4)", "revert(cli): remove the switch (BAKE-4)");
    git(["tag", "v0.2.0"]);
    git(["revert", "--no-edit", "HEAD^2"]);
    expect(now(() => [{ id: "BAKE-4", commit: id }], "v0.2.0").ids).toEqual([]);
  });

  it("keeps a mixed landing's breaking line that nothing it brought said, the other item's breaking work gone", () => {
    const { commit, land, now } = landedRepo();
    land(
      "feat: tokens and options (BAKE-2, BAKE-3)\n\nBREAKING CHANGE: removed --legacy",
      ...["feat(api)!: require a token (BAKE-2)", "feat(cli): remove --legacy (BAKE-3)"],
    );
    commit("revert(api): no token yet (BAKE-2)");
    expect(now()).toEqual({ ids: ["BAKE-3"], breaking: true });
  });

  it("counts what an older landing said is breaking once the work it brought is put back, until that is withdrawn", () => {
    const { git, commit, land, now } = landedRepo();
    const work = land("feat(cli)!: remove --legacy (BAKE-3)", "feat(cli): remove --legacy").made[0];
    git(["revert", "--no-edit", String(work)]);
    git(["tag", "v0.2.0"]);
    git(["revert", "--no-edit", "HEAD"]);
    expect(now(undefined, "v0.2.0")).toEqual({ ids: ["BAKE-3"], breaking: true });
    git(["revert", "--no-edit", String(work)]);
    expect(now(undefined, "v0.2.0").breaking).toBe(false);
    commit("fix(oven): rise (BAKE-6)");
    expect(now(undefined, "v0.2.0").breaking).toBe(false);
  });

  it("puts back of an older merge what it had brought alone, and drops of that what is withdrawn since", () => {
    const { git, commit, land, now } = landedRepo();
    land(
      "feat: tokens, trims and a rise (BAKE-2, BAKE-3, BAKE-5)",
      ...["feat(api)!: require a token (BAKE-2)", "fix(log): trim (BAKE-3)", "fix(oven): rise (BAKE-5)"],
      "revert(log): not trimmed (BAKE-3)",
    );
    git(["revert", "--no-edit", "-m", "1", "HEAD"]);
    git(["tag", "v0.2.0"]);
    git(["revert", "--no-edit", "HEAD"]);
    expect(now(undefined, "v0.2.0")).toEqual({ ids: ["BAKE-2", "BAKE-5"], breaking: true });
    commit("revert(api): no token yet (BAKE-2)");
    expect(now(undefined, "v0.2.0")).toEqual({ ids: ["BAKE-5"], breaking: false });
  });

  it("finds an older hotfix's landing behind dev-sync's merge of the two trunks", () => {
    const { git, commit } = newRepo();
    git(["checkout", "-q", "-b", "remote"]);
    git(["checkout", "-q", "-b", "side"]);
    const undo = commit("revert(cli): remove the switch (BAKE-4)");
    git(["checkout", "-q", "remote"]);
    git(["merge", "-q", "--no-ff", "-m", "fix(switch): land it (BAKE-4)", "side"]);
    const landing = git(["rev-parse", "HEAD"]).trim();
    git(["checkout", "-q", "main"]);
    commit("docs: a local note");
    git(["merge", "-q", "--no-ff", "-m", "chore(dev): merge origin/main after a GitHub merge", "remote"]);
    git(["tag", "v0.2.0"]);
    git(["revert", "--no-edit", undo]);
    const items = () => [{ id: "BAKE-4", commit: landing }];
    expect(itemsBetween("v0.2.0", "HEAD", { git, ids: IDS, items })).toEqual([]);
  });

  it("counts a hotfix whose work is a revert where the backlog keeps its landing, not a fix withdrawn on its branch", () => {
    const { land, now } = landedRepo();
    const older = land("feat(cli): a switch (BAKE-2)", "feat(cli): a switch (BAKE-2)").id;
    const hotfix = land("fix(switch): land it (BAKE-4)", "revert(cli): remove the switch (BAKE-4)").id;
    const items = () => [
      { id: "BAKE-2", commit: older },
      { id: "BAKE-4", commit: hotfix },
    ];
    expect(now(items).ids).toEqual(["BAKE-2", "BAKE-4"]);
    const other = land(
      "fix(oven): crust (BAKE-5)",
      "fix(oven): crust (BAKE-5)",
      "revert(oven): it waits (BAKE-5)",
    ).id;
    expect(now(() => [...items(), { id: "BAKE-5", commit: other }]).ids).toEqual(["BAKE-2", "BAKE-4"]);
  });

  it("drops the breaking words of a landing whose item was withdrawn before it landed", () => {
    const { land, now } = landedRepo();
    land(
      "feat(api)!: require a token (BAKE-2)",
      ...[
        "feat(api)!: require a token (BAKE-2)",
        "revert(api): it waits (BAKE-2)",
        "docs: an example (BAKE-3)",
      ],
    );
    expect(now()).toEqual({ ids: ["BAKE-3"], breaking: false });
  });

  it("takes an unnamed breaking commit for the item of its landing that nothing else there is of", () => {
    const { land, now } = landedRepo();
    land(
      "feat(api): no old calls, and trim logs (BAKE-2, BAKE-3)",
      ...["feat(api)!: remove the old calls", "fix(log): trim lines (BAKE-3)"],
    );
    expect(now().breaking).toBe(true);
    land("fix(api): the old calls back (BAKE-4)", "revert(api): the old calls are back (BAKE-2)");
    expect(now()).toEqual({ ids: ["BAKE-3", "BAKE-4"], breaking: false });
  });

  it("counts an older release's work put back since: its item and its breaking words", () => {
    const { git, land, now } = landedRepo();
    const first = land("feat(api): auth (BAKE-2)", "feat(api)!: require a token").made[0];
    const undo = land("fix(api): no auth yet (BAKE-3)", () => {
      git(["revert", "--no-edit", String(first)]);
      return git(["rev-parse", "HEAD"]).trim();
    }).made[0];
    git(["tag", "v0.2.0"]);
    land("fix(api): the token check (BAKE-4)", () => void git(["revert", "--no-edit", String(undo)]));
    const items = () => [{ id: "BAKE-2", commit: String(first) }];
    expect(now(items, "v0.2.0")).toEqual({ ids: ["BAKE-2", "BAKE-4"], breaking: true });
    // Its commit is among the range's, so an item only ready there is carried.
    expect(workBetween("v0.2.0", "HEAD", { git, ids: IDS, items }).commits).toContain(first);
  });

  it("leaves an earlier try out where only the later try's withdrawal is undone, and an item's own revert withdrawn by name", () => {
    const { git, commit, land, now } = landedRepo();
    commit("feat(cli)!: require a config (BAKE-2)");
    commit("revert(cli): not required yet (BAKE-2)");
    commit("fix(cli): read an optional config (BAKE-2)");
    commit("revert(cli): not read yet (BAKE-2)");
    git(["revert", "--no-edit", "HEAD"]);
    expect(now()).toEqual({ ids: ["BAKE-2"], breaking: false });
    const id = land("fix(cli): land it (BAKE-4)", "revert(cli)!: remove the switch (BAKE-4)").made[0];
    const items = () => [{ id: "BAKE-4", commit: String(id) }];
    expect(now(items)).toEqual({ ids: ["BAKE-2", "BAKE-4"], breaking: true });
    commit("revert(cli): the switch stays (BAKE-4)");
    expect(now(items)).toEqual({ ids: ["BAKE-2"], breaking: false });
  });

  it("counts nothing of an older release's breaking work put back and then withdrawn again, however it is withdrawn", () => {
    for (const how of ["the work", "what put it back", "the item's name"]) {
      const { git, commit, now } = landedRepo();
      const work = commit("feat(api)!: require a token (BAKE-2)");
      git(["revert", "--no-edit", work]);
      git(["tag", "v0.2.0"]);
      git(["revert", "--no-edit", "HEAD"]);
      expect(now(undefined, "v0.2.0"), how).toEqual({ ids: ["BAKE-2"], breaking: true });
      if (how === "the item's name") commit("revert(api): no token yet (BAKE-2)");
      else git(["revert", "--no-edit", how === "the work" ? work : "HEAD"]);
      commit("fix(oven): rise (BAKE-3)");
      expect(now(undefined, "v0.2.0"), how).toEqual({ ids: ["BAKE-3"], breaking: false });
    }
  });

  it("keeps a mixed landing's breaking subject that speaks of other work than the breaking commit gone", () => {
    const api = "feat(api)!: require a token (BAKE-2)";
    for (const [subject, stays] of [
      ["feat(cli)!: remove --legacy (BAKE-2, BAKE-3)", true],
      ["feat(api)!: a token, and options (BAKE-2, BAKE-3)", false],
      ["feat(api)!: remove --legacy (BAKE-2, BAKE-3)", true],
      ["feat(shop)!: require a token, and remove --legacy (BAKE-2, BAKE-3)", false],
      ["feat!: remove --legacy (BAKE-2, BAKE-3)", true],
    ]) {
      const { git, land, now } = landedRepo();
      const { made } = land(String(subject), api, "feat(cli): remove --legacy (BAKE-3)");
      git(["revert", "--no-edit", String(made[0])]);
      expect(now(), String(subject)).toEqual({ ids: ["BAKE-3"], breaking: stays });
    }
  });

  it("brings an older landing's breaking words back only with work they can be of", () => {
    const api = "feat(api)!: require a token (BAKE-2)\n\nBREAKING CHANGE: calls need a token";
    for (const [message, breaking] of [
      ["feat: tokens and logs (BAKE-2, BAKE-3)\n\nBREAKING CHANGE: calls need a token", false],
      ["feat(api)!: require a token and trim logs (BAKE-2, BAKE-3)", false],
      ["feat(api)!: trim lines (BAKE-2, BAKE-3)", true],
      ["feat: tokens and logs (BAKE-2, BAKE-3)\n\nBREAKING CHANGE: logs lose their colour", true],
    ]) {
      const { git, land, now } = landedRepo();
      const { made } = land(String(message), api, "fix(log): trim lines (BAKE-3)");
      git(["revert", "--no-edit", String(made[1])]);
      git(["tag", "v0.2.0"]);
      git(["revert", "--no-edit", "HEAD"]);
      expect(now(undefined, "v0.2.0"), String(message)).toEqual({ ids: ["BAKE-3"], breaking });
    }
  });

  it("counts a landing on the remote trunk that dev-sync merged into the local one", () => {
    const { git, commit } = newRepo();
    git(["checkout", "-q", "-b", "side"]);
    commit("feat(shop): a page");
    git(["checkout", "-q", "-b", "remote", "main"]);
    git(["merge", "-q", "--no-ff", "-m", "feat(shop): land the page (BAKE-5)", "side"]);
    git(["checkout", "-q", "main"]);
    commit("docs: a local note");
    git(["merge", "-q", "--no-ff", "-m", "chore(dev): merge origin/main after a GitHub merge", "remote"]);
    const { named } = workBetween("v0.1.0", "HEAD", { git, ids: IDS });
    expect(named.get("BAKE-5")?.landing).toBe(true);
  });

  it("reads one tip, though the branch moves on meanwhile", () => {
    const { git, commit } = newRepo();
    commit("fix(oven): rise (BAKE-3)");
    const moving = (/** @type {string[]} */ args) => {
      const out = git(args);
      if (args[0] === "log" || args[0] === "rev-parse") commit("fix(oven): later (BAKE-9)");
      return out;
    };
    expect(itemsBetween("v0.1.0", "main", { git: moving, ids: IDS })).toEqual(["BAKE-3"]);
  });

  it("knows an item by its commit's id as short as git makes them", () => {
    const { git, commit } = newRepo();
    const fix = commit("fix(oven): crust, naming no item");
    for (const length of [4, 6, 40]) {
      const items = () => [{ id: "BAKE-2", commit: fix.slice(0, length) }];
      expect(itemsBetween("v0.1.0", "HEAD", { git, ids: IDS, items }), String(length)).toEqual(["BAKE-2"]);
    }
  });

  it("fails on a lookup of a reverted commit that git couldn't answer, and reads a missing one as none", () => {
    const { git, commit } = newRepo();
    commit("fix(oven): rise (BAKE-3)");
    commit(`fix(oven): no glaze\n\nThis reverts commit ${"e".repeat(40)}.`);
    expect(itemsBetween("v0.1.0", "HEAD", { git, ids: IDS })).toEqual(["BAKE-3"]);
    const hung = (/** @type {string[]} */ args) => {
      if (args.some((a) => a.startsWith("eeee")))
        throw Object.assign(new Error("timed out"), { status: null });
      return git(args);
    };
    expect(() => itemsBetween("v0.1.0", "HEAD", { git: hung, ids: IDS })).toThrow(/eeee.*looked up/);
  });

  it("knows a developer's own commit under the backlog tool's prefix when it is reverted", () => {
    const { git, commit } = newRepo();
    const own = commit("chore(backlog): a faster list (BAKE-2)");
    expect(itemsBetween("v0.1.0", "HEAD", { git, ids: IDS })).toEqual(["BAKE-2"]);
    commit(`Revert "chore(backlog): a faster list (BAKE-2)"\n\nThis reverts commit ${own}.`);
    expect(itemsBetween("v0.1.0", "HEAD", { git, ids: IDS })).toEqual([]);
  });

  it("gives the messages of the work there alone: a breaking change kept for later is none", () => {
    const { git, commit } = newRepo();
    git(["checkout", "-q", "-b", "side"]);
    commit("feat(shop)!: new hours");
    git(["checkout", "-q", "main"]);
    commit("fix(oven): rise (BAKE-3)\n\nIts why.");
    git(["merge", "-q", "--no-ff", "-s", "ours", "-m", "chore: kept for the next batch", "side"]);
    const { messages } = workBetween("v0.1.0", "HEAD", { git, ids: IDS });
    expect(messages.some((m) => m.includes("Its why."))).toBe(true);
    expect(messages.join("\n")).not.toContain("new hours");
  });

  it("leaves out a branch's work a merge brought nothing of, until it comes, and the backlog tool's own commits", () => {
    const { git, commit } = newRepo();
    const now = () => itemsBetween("v0.1.0", "HEAD", { git, ids: IDS });
    git(["checkout", "-q", "-b", "side"]);
    const fix = commit("fix(oven): one wait (BAKE-6)");
    git(["checkout", "-q", "main"]);
    commit("fix(oven): rise (BAKE-3)");
    git(["merge", "-q", "--no-ff", "-s", "ours", "-m", "chore: kept for the next batch (BAKE-8)", "side"]);
    commit("chore(backlog): BAKE-7: filed\n\nBacklog-Tool: ci-file");
    const quoting = commit("docs: such a commit ends (BAKE-10)\n\nBacklog-Tool: add");
    expect(workBetween("v0.1.0", "HEAD", { git, ids: IDS }).commits).toContain(quoting);
    git(["reset", "-q", "--hard", "HEAD^"]);
    // More work on that branch, landed as usual: git brings that alone.
    git(["checkout", "-q", "side"]);
    commit("fix(oven): a second wait (BAKE-9)");
    git(["checkout", "-q", "main"]);
    git(["merge", "-q", "--no-ff", "-m", "fix(oven): land it", "side"]);
    expect(now()).toEqual(["BAKE-3", "BAKE-9"]);
    git(["cherry-pick", fix]);
    expect(now()).toEqual(["BAKE-3", "BAKE-9", "BAKE-6"]);
  });

  it("keeps the trunk's own commits where a branch that had their change already merged them in, then landed", () => {
    const { git, commit } = newRepo();
    git(["branch", "side"]);
    const rise = commit("fix(oven): rise (BAKE-3)");
    git(["checkout", "-q", "side"]);
    git(["cherry-pick", rise]);
    git(["commit", "-q", "--amend", "-m", "fix(oven): rise, on the branch"]);
    git(["merge", "-q", "--no-ff", "-m", "chore: merge main", "main"]);
    expect(git(["rev-parse", "HEAD^{tree}"])).toBe(git(["rev-parse", "HEAD^1^{tree}"]));
    commit("fix(oven): a second wait (BAKE-9)");
    git(["checkout", "-q", "main"]);
    git(["merge", "-q", "--no-ff", "-m", "fix(oven): land it", "side"]);
    const { named, commits } = workBetween("v0.1.0", "HEAD", { git, ids: IDS });
    expect([...named.keys()].sort()).toEqual(["BAKE-3", "BAKE-9"]);
    expect(commits).toContain(rise);
  });
});

const rel = (
  /** @type {string} */ project,
  /** @type {string} */ version,
  /** @type {string[]} */ items,
) => ({
  project,
  version,
  commit: "a1b2c3d",
  items,
});

describe("the pure lookups", () => {
  const releases = [
    rel("bakery", "0.10.0", ["BAKE-7", "BAKE-9"]),
    rel("bakery", "0.9.1", ["BAKE-7"]),
    rel("bakery", "0.9.0", ["BAKE-5"]),
    rel("pantry", "1.0.0", ["BAKE-8"]),
  ];

  it("releaseCarrying gives the lowest carrying version, and null for an id in none", () => {
    expect(releaseCarrying("BAKE-7", releases)?.version).toBe("0.9.1");
    expect(releaseCarrying("BAKE-9", releases)?.version).toBe("0.10.0");
    expect(releaseCarrying("BAKE-6", releases)).toBeNull();
  });

  it("notices names each project once with its ids and skips items without notify", () => {
    const release = rel("bakery", "0.10.0", ["BAKE-7", "BAKE-8", "BAKE-9"]);
    const items = [
      { id: "BAKE-7", notify: "pantry, cellar" },
      { id: "BAKE-8" },
      { id: "BAKE-9", notify: "pantry" },
      { id: "BAKE-10", notify: "larder" },
    ];
    expect(notices(release, items)).toEqual([
      { project: "pantry", ids: ["BAKE-7", "BAKE-9"] },
      { project: "cellar", ids: ["BAKE-7"] },
    ]);
    expect(notices(release, [{ id: "BAKE-8" }])).toEqual([]);
  });
});

describe("the release records on the hub", () => {
  const optsFor = (/** @type {any} */ hub) => {
    const lines = [];
    return {
      lines,
      opts: { hub, dir: testTempDir("releases-cache-"), log: (l) => lines.push(l), now: Date.parse(T0) },
    };
  };

  it("putRelease then listReleases round-trips a record of kind releases", () => {
    const rows = new Map();
    const calls = [];
    const hub = (/** @type {string} */ op, /** @type {any} */ a) => {
      calls.push({ op, kind: a.kind });
      if (op === "records.put") rows.set(`${a.kind}\0${a.key}`, { key: a.key, record: a.record });
      return op === "records.list"
        ? [...rows].filter(([k]) => k.startsWith(`${a.kind}\0`)).map(([, r]) => r)
        : { written: true };
    };
    const { opts } = optsFor(hub);
    const release = { ...rel("bakery", "0.4.0", ["BAKE-2", "BAKE-4"]), at: T0 };
    expect(putRelease({ ...release, ...opts })).toEqual({ written: true });
    expect([...rows.keys()]).toEqual(["releases\0bakery@0.4.0"]);
    expect(listReleases(opts)).toEqual([release]);
    expect(calls).toEqual([
      { op: "records.list", kind: "releases" },
      { op: "records.put", kind: "releases" },
      { op: "records.list", kind: "releases" },
    ]);
  });

  it("a down hub throws HubDown", () => {
    const hub = () => {
      throw new HubDown("no answer from the fictional hub");
    };
    const { lines, opts } = optsFor(hub);
    expect(() => putRelease({ ...rel("bakery", "0.4.0", []), ...opts })).toThrow(HubDown);
    expect(() => listReleases(opts)).toThrow(HubDown);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/releases/);
  });

  it("the hub's records.put takes the new kinds", async () => {
    const hub = await freshHub(join(testTempDir("releases-hub-"), "hub"));
    const db = await connect(hub.url);
    try {
      for (const kind of ["releases", "pin-bump", "usage-notice"]) {
        await OPS["records.put"](db, { kind, key: "bakery@0.4.0", record: { kind }, at: T0 });
        expect(await OPS["records.list"](db, { kind })).toEqual([{ key: "bakery@0.4.0", record: { kind } }]);
      }
    } finally {
      await db.end();
      await hub.drop();
    }
  });
});
