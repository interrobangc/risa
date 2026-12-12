// The flavor packs (flavor.mjs, the line and CLI flavor-line.ts): the pools, the stable persona, the admiral draw,
// the label and prompt line, the machine config's key, and the CLI.
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  DEFAULT_FLAVOR,
  FLAVORS,
  PACKS,
  ROLES,
  drawAdmiral,
  flavorOf,
  label,
  namesOf,
  personaFor,
  personaOfLabel,
  poolOf,
  sessionPersona,
  shortLabel,
  shortRank,
} from "./flavor.mjs";
import { flavorLine, packLine } from "./flavor-line.ts";
import { machineProblems } from "../config/machine.mjs";
import { removeTemp, tempDir } from "../test-support/test-temp.mjs";

const HERE = new URL(".", import.meta.url).pathname;
const root = tempDir("flavor-test-");
afterAll(() => removeTemp(root));

/** A random source that returns these numbers in turn. */
const fixed =
  (...xs) =>
  () =>
    xs.shift() ?? 0;

describe("the starfleet pack", () => {
  it("gives every role a non-empty pool of single-word names, no name in two roles", () => {
    /** @type {Map<string, string>} */
    const owner = new Map();
    for (const role of ROLES) {
      const pool = poolOf(role, "starfleet");
      expect(pool.length, role).toBeGreaterThan(0);
      for (const { rank, name } of pool) {
        expect(name).toMatch(/^[A-Z][A-Za-z]+$/);
        expect(rank).toMatch(/^[A-Z][a-z]+(?: [A-Z][a-z]+)*$/);
        expect(owner.get(name) ?? role, `${name} in ${owner.get(name)} and ${role}`).toBe(role);
        owner.set(name, role);
      }
      expect(new Set(namesOf(role)).size).toBe(pool.length);
    }
  });

  it("ranks the backlog's admirals and the orchestrators' captains; the inbox's entries carry their own", () => {
    expect(new Set(poolOf("backlog").map((p) => p.rank))).toEqual(new Set(["Admiral"]));
    expect(new Set(poolOf("prd").map((p) => p.rank))).toEqual(new Set(["Captain"]));
    expect(new Set(poolOf("inbox").map((p) => p.rank)).size).toBeGreaterThan(1);
  });

  it("gives every rank a short form, the session name's (RISA-1039)", () => {
    const ranks = new Set(ROLES.flatMap((role) => poolOf(role, "starfleet").map((p) => p.rank)));
    for (const rank of ranks) {
      expect(shortRank(rank), rank).not.toBe(rank);
      expect(shortRank(rank)).toMatch(/^[A-Z][a-z]+$/);
    }
    expect([...ranks].map((r) => shortRank(r)).sort()).toEqual(
      ["Adm", "Capt", "Cmdr", "Dr", "Ens", "Lcdr", "Lt", "Yeo"].sort(),
    );
    expect(shortLabel({ rank: "Admiral", name: "Morrow" })).toBe("Adm Morrow");
    expect(label({ rank: "Admiral", name: "Morrow" })).toBe("Admiral Morrow");
    expect(shortLabel(null)).toBe("");
    // Either form reads back to the full rank; none knows no rank.
    expect(personaOfLabel("Lcdr Scott")).toEqual({ rank: "Lieutenant Commander", name: "Scott" });
    expect(personaOfLabel("Lieutenant Commander Scott")).toEqual({
      rank: "Lieutenant Commander",
      name: "Scott",
    });
    expect(personaOfLabel("Bogus Scott")).toBeNull();
    expect(personaOfLabel("Adm Morrow", "none")).toBeNull();
  });

  it("is the default, and the machine config's flavor picks one", () => {
    expect(DEFAULT_FLAVOR).toBe("starfleet");
    expect([...FLAVORS].sort()).toEqual([
      "dune",
      "empire",
      "galactica",
      "jedi",
      "middle-earth",
      "none",
      "rebel",
      "starfleet",
      "starwars",
    ]);
    expect(flavorOf(null)).toBe("starfleet");
    expect(flavorOf({})).toBe("starfleet");
    expect(flavorOf({ flavor: "none" })).toBe("none");
    expect(flavorOf({ flavor: "starfleet" })).toBe("starfleet");
  });
});

describe("the Star Wars packs", () => {
  it("wear their own addresses and logs, and the empire's backlog its own ranks", () => {
    expect([PACKS.rebel.address, PACKS.jedi.address, PACKS.empire.address, PACKS.starwars.address]).toEqual([
      "General",
      "Grand Master",
      "Grand Moff",
      "General",
    ]);
    expect([PACKS.rebel.log, PACKS.jedi.log, PACKS.empire.log, PACKS.starwars.log]).toEqual([
      "mission log",
      "holocron",
      "Imperial log",
      "mission log",
    ]);
    const thrawn = sessionPersona("backlog", "Thrawn", "empire");
    expect(thrawn).toEqual({ rank: "Grand Admiral", name: "Thrawn" });
    expect(label(thrawn)).toBe("Grand Admiral Thrawn");
    expect(shortLabel(thrawn, "empire")).toBe("GAdm Thrawn");
    expect(sessionPersona("backlog", "Piett", "empire")).toEqual({ rank: "Admiral", name: "Piett" });
  });

  it("builds the mixed pack's plan from Jedi Masters and its inbox from droids", () => {
    expect(poolOf("plan", "starwars").every((p) => p.rank === "Master")).toBe(true);
    expect(namesOf("plan", "starwars")).toEqual(["Yoda", "Windu", "Kenobi", "Jinn", "Yaddle"]);
    expect(poolOf("inbox", "starwars").every((p) => p.rank === "Droid")).toBe(true);
  });
});

describe("the Dune and Lord of the Rings packs", () => {
  it("wear their own ranks, addresses and logs", () => {
    expect(sessionPersona("backlog", "Elrond", "middle-earth")).toEqual({ rank: "Lord", name: "Elrond" });
    expect(label(sessionPersona("backlog", "Elrond", "middle-earth"))).toBe("Lord Elrond");
    expect(label(sessionPersona("backlog", "Radagast", "middle-earth"))).toBe("Wizard Radagast");
    expect([PACKS.dune.address, PACKS.dune.log]).toEqual(["Padishah Emperor", "chronicle"]);
    expect([PACKS["middle-earth"].address, PACKS["middle-earth"].log]).toEqual(["White Wizard", "Red Book"]);
    const line = flavorLine("prd", personaFor("prd", "prd-x", "dune"), "dune");
    expect(line).toContain("Padishah Emperor");
    expect(line).toContain("chronicle");
  });
});

describe("every pack", () => {
  for (const flavor of FLAVORS.filter((f) => f !== "none"))
    describe(flavor, () => {
      const pack = PACKS[flavor];
      const ranks = [...new Set(ROLES.flatMap((role) => poolOf(role, flavor).map((p) => p.rank)))];

      it("has an address, and every role a pool of single-word names no other role holds", () => {
        expect(pack.address).toMatch(/\S/);
        /** @type {Map<string, string>} */
        const owner = new Map();
        for (const role of ROLES) {
          const pool = poolOf(role, flavor);
          expect(pool.length, role).toBeGreaterThan(0);
          for (const { rank, name } of pool) {
            expect(name).toMatch(/^[A-Z][A-Za-z]+$/);
            expect(rank).toMatch(/^[A-Z][a-z]+(?: [A-Z][a-z]+)*$/);
            expect(owner.get(name) ?? role, `${name} in ${owner.get(name)} and ${role}`).toBe(role);
            owner.set(name, role);
          }
        }
      });

      it("gives every rank a one-word short form, distinct within the pack, and reads both label forms back", () => {
        for (const rank of ranks) expect(shortRank(rank, flavor), rank).toMatch(/^[A-Za-z]+$/);
        expect(new Set(ranks.map((r) => shortRank(r, flavor))).size).toBe(ranks.length);
        for (const role of ROLES)
          for (const persona of poolOf(role, flavor)) {
            expect(personaOfLabel(label(persona), flavor), label(persona)).toEqual(persona);
            expect(personaOfLabel(shortLabel(persona, flavor), flavor), shortLabel(persona, flavor)).toEqual(
              persona,
            );
          }
      });

      it("wears each backlog entry's own rank; an off-pool name the pool's first", () => {
        const pool = poolOf("backlog", flavor);
        for (const persona of pool) expect(sessionPersona("backlog", persona.name, flavor)).toEqual(persona);
        expect(sessionPersona("backlog", "Picard", flavor)).toEqual({ rank: pool[0].rank, name: "Picard" });
      });

      it("names the address in the flavor line", () => {
        const persona = sessionPersona("backlog", namesOf("backlog", flavor)[0], flavor);
        expect(flavorLine("backlog", persona, flavor)).toContain(
          `address the user as ${pack.address} only when speaking to them directly`,
        );
      });
    });
});

describe("the galactica pack", () => {
  it("ranks the backlog Commanders and addresses the user as Admiral (RISA-1044)", () => {
    expect(poolOf("backlog", "galactica")).toEqual(
      ["Adama", "Cain", "Fisk", "Garner"].map((name) => ({ rank: "Commander", name })),
    );
    expect(PACKS.galactica.address).toBe("Admiral");
    expect(PACKS.galactica.log).toBe("ship's log");
    expect(sessionPersona("backlog", "Picard", "galactica")).toEqual({ rank: "Commander", name: "Picard" });
    expect(personaOfLabel("PO Dualla", "galactica")).toEqual({ rank: "Petty Officer", name: "Dualla" });
  });
});

describe("personaFor", () => {
  it("is the same for a name every time, from the role's pool", () => {
    for (const role of ROLES)
      for (const name of ["prd-risa-next", "inbox", "hotfix-login", "x"]) {
        const p = personaFor(role, name);
        expect(poolOf(role)).toContainEqual(p);
        for (let i = 0; i < 3; i++) expect(personaFor(role, name)).toEqual(p);
      }
    expect(personaFor("prd", "prd-risa-next")).toEqual(personaFor("prd", "prd-risa-next", "starfleet"));
  });

  it("spreads names over the pool", () => {
    for (const role of ROLES) {
      const pool = poolOf(role);
      const seen = new Set(
        Array.from({ length: 200 }, (_, i) => personaFor(role, `${role}-topic-${i}`)?.name),
      );
      expect(seen.size, role).toBeGreaterThanOrEqual(Math.ceil(pool.length * 0.75));
    }
  });

  it("steps from the hashed one to the next entry HELD doesn't name; the hashed one when it names them all", () => {
    const pool = namesOf("prd");
    const hashed = /** @type {{ name: string }} */ (personaFor("prd", "prd-fixes-bug")).name;
    const next = pool[(pool.indexOf(hashed) + 1) % pool.length];
    expect(personaFor("prd", "prd-fixes-bug", "starfleet", [hashed])).toEqual({
      rank: "Captain",
      name: next,
    });
    expect(personaFor("prd", "prd-fixes-bug", "starfleet", [hashed, next])?.name).toBe(
      pool[(pool.indexOf(hashed) + 2) % pool.length],
    );
    expect(personaFor("prd", "prd-fixes-bug", "starfleet", ["Picard"])?.name).toBe(hashed);
    expect(personaFor("prd", "prd-fixes-bug", "starfleet", pool)?.name).toBe(hashed);
    expect(sessionPersona("prd", "prd-fixes-bug", "starfleet", [hashed])?.name).toBe(next);
    expect(personaFor("prd", "prd-fixes-bug", "none", [hashed])).toBeNull();
  });

  it("is null under none, and for a role the pack doesn't name", () => {
    for (const role of ROLES) expect(personaFor(role, "prd-x", "none")).toBeNull();
    expect(personaFor("dispatcher", "x")).toBeNull();
    expect(personaFor("constructor", "x")).toBeNull();
  });
});

describe("sessionPersona", () => {
  it("wears the backlog's drawn admiral with the pool's rank; personaFor for every other role", () => {
    expect(sessionPersona("backlog", "Janeway")).toEqual({ rank: "Admiral", name: "Janeway" });
    for (const name of ["", "backlog", "Pi card", "$(x)", "backlog - triage"])
      expect(sessionPersona("backlog", name), name).toBeNull();
    expect(sessionPersona("backlog", "Janeway", "none")).toBeNull();
    expect(sessionPersona("prd", "prd-t")).toEqual(personaFor("prd", "prd-t"));
    expect(sessionPersona("inbox", "inbox", "none")).toBeNull();
  });
});

describe("drawAdmiral", () => {
  it("draws from the backlog's admirals, never the last one", () => {
    const admirals = namesOf("backlog");
    for (const last of [...admirals, null, "Picard"])
      for (let i = 0; i < admirals.length; i++) {
        const a = drawAdmiral(last, fixed(i / admirals.length));
        expect(admirals).toContain(a);
        expect(a).not.toBe(last);
      }
    for (let i = 0; i < 50; i++) expect(drawAdmiral("Ross")).not.toBe("Ross");
    expect(drawAdmiral(null, fixed(0))).toBe(admirals[0]);
    expect(drawAdmiral(null, fixed(1))).toBe(admirals.at(-1));
  });

  it("never draws one another live session on the machine holds; with every one held, today's draw", () => {
    const admirals = namesOf("backlog");
    for (let i = 0; i < admirals.length; i++) {
      const a = drawAdmiral("Ross", fixed(i / admirals.length), "starfleet", ["Cartwright", "Nogura"]);
      expect(admirals).toContain(a);
      expect(["Ross", "Cartwright", "Nogura"]).not.toContain(a);
    }
    for (let i = 0; i < admirals.length; i++) {
      const a = drawAdmiral("Ross", fixed(i / admirals.length), "starfleet", admirals);
      expect(a).toBe(drawAdmiral("Ross", fixed(i / admirals.length)));
      expect(a).not.toBe("Ross");
    }
  });

  it("is the bare backlog under none", () => {
    expect(drawAdmiral(null, Math.random, "none", ["Ross"])).toBe("backlog");
    expect(drawAdmiral(null, Math.random, "none")).toBe("backlog");
    expect(drawAdmiral("backlog", Math.random, "none")).toBe("backlog");
  });
});

describe("label and flavorLine", () => {
  it("labels a persona Rank Name, and no persona with nothing", () => {
    expect(label({ rank: "Captain", name: "Sisko" })).toBe("Captain Sisko");
    expect(label({ rank: "Lieutenant Commander", name: "Scott" })).toBe("Lieutenant Commander Scott");
    expect(label(null)).toBe("");
  });

  it("names the persona, the address and where the flavor never goes", () => {
    const persona = personaFor("prd", "prd-risa-next");
    const line = flavorLine("prd", persona);
    expect(line.startsWith(`- You are ${label(persona)}: `)).toBe(true);
    expect(line).toContain("your replies to the user");
    expect(line).toContain("address the user as Fleet Admiral only when speaking to them directly");
    expect(line).toContain("never goes inside questions, options or commands");
    expect(line.split("\n")).toHaveLength(1);
  });

  it("writes the session's own narration to the pack's log, the starfleet captain's log (RISA-1041)", () => {
    const line = flavorLine("backlog", { rank: "Admiral", name: "Morrow" });
    expect(line).toContain("narration of your own work as an entry in your captain's log");
    expect(line).toContain(
      "address the user as Fleet Admiral only when speaking to them directly (an answer to their message, a question to them)",
    );
  });

  it("keeps a plain report voice, no log wording, for a pack with no log", () => {
    const { log, ...plain } = PACKS.starfleet;
    expect(log).toBe("captain's log");
    const persona = { rank: "Captain", name: "Sisko" };
    const line = packLine(plain, "prd", persona);
    expect(line.startsWith("- You are Captain Sisko: ")).toBe(true);
    expect(line).not.toMatch(/\blog\b|narration|entry/);
    expect(line).toContain("address the user as Fleet Admiral only when speaking to them directly");
    expect(packLine(PACKS.starfleet, "prd", persona)).toBe(flavorLine("prd", persona));
  });

  it("is empty under none, with no persona, or for a role the pack doesn't name", () => {
    expect(flavorLine("prd", personaFor("prd", "prd-x", "none"), "none")).toBe("");
    expect(flavorLine("prd", { rank: "Captain", name: "Sisko" }, "none")).toBe("");
    expect(flavorLine("prd", null)).toBe("");
    expect(flavorLine("dispatcher", { rank: "Captain", name: "Sisko" })).toBe("");
  });
});

describe("the machine config's flavor", () => {
  it("accepts every pack and none, and refuses anything else", () => {
    for (const flavor of ["galactica", "rebel", "jedi", "empire", "starwars", "dune", "middle-earth"])
      expect(machineProblems({ flavor, repos: [] })).toEqual([]);
    expect(machineProblems({ flavor: "starfleet", repos: [] })).toEqual([]);
    expect(machineProblems({ flavor: "none", repos: [] })).toEqual([]);
    expect(machineProblems({ repos: [] })).toEqual([]);
    expect(machineProblems({ flavor: "klingon", repos: [] })).toEqual([
      "flavor: must be one of starfleet, galactica, rebel, jedi, empire, starwars, dune, middle-earth, none",
    ]);
    expect(machineProblems({ flavor: true, repos: [] })).toEqual([
      "flavor: must be one of starfleet, galactica, rebel, jedi, empire, starwars, dune, middle-earth, none",
    ]);
  });
});

describe("the CLI", () => {
  /** @param {string[]} args @param {string | undefined} [machine] a machine config's JSON */
  const cli = (args, machine) => {
    let env = { ...process.env, RISA_MACHINE_CONFIG: "" };
    if (machine !== undefined) {
      const file = join(root, `machine-${Math.random().toString(36).slice(2)}.json`);
      writeFileSync(file, machine);
      env = { ...env, RISA_MACHINE_CONFIG: file };
    }
    return spawnSync("node", [join(HERE, "flavor-line.ts"), ...args], { encoding: "utf8", env });
  };

  it("prints a persona, a label and a line for a role and session name", () => {
    const p = /** @type {{ rank: string, name: string }} */ (personaFor("hotfix", "hotfix-login"));
    expect(cli(["persona", "hotfix", "hotfix-login"])).toMatchObject({
      status: 0,
      stdout: `${p.rank}\t${p.name}\n`,
    });
    expect(cli(["label", "hotfix", "hotfix-login"]).stdout).toBe(`${label(p)}\n`);
    expect(cli(["line", "hotfix", "hotfix-login"]).stdout).toBe(`${flavorLine("hotfix", p)}\n`);
  });

  it("prints nothing under a machine config's none; a config that doesn't load reads as starfleet", () => {
    const none = JSON.stringify({ flavor: "none", repos: [] });
    for (const verb of ["persona", "label", "line"])
      expect(cli([verb, "prd", "prd-x"], none)).toMatchObject({ status: 0, stdout: "" });
    expect(cli(["label", "prd", "prd-x"], "{ not json").stdout).toBe(
      `${label(personaFor("prd", "prd-x"))}\n`,
    );
  });

  it("refuses a bad verb, an unknown role or no name", () => {
    for (const args of [[], ["who", "prd", "x"], ["label", "dispatcher", "x"], ["label", "prd"]])
      expect(cli(args).status).toBe(2);
  });
});
