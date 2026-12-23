// Who writes a record from here (written-by.ts), and its words (shared/written-by.ts). Fictional
// machines, projects and sessions.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { byHere } from "./written-by.ts";
import { byText } from "../shared/written-by.ts";
import { testTempDir } from "../test-support/test-temp.mjs";

describe("who wrote a record (RISA-1840)", () => {
  const here = (/** @type {string | undefined} */ session) =>
    byHere({ RISA_MACHINE_NAME: "mac-b", ...(session ? { RISA_SESSION: session } : {}) }, "bakery");

  it("names a coordinator's role, from either name order, in place of its session", () => {
    for (const name of ["Cdr Vale · coordinator (bakery)", "coordinator (bakery) · Commander Vale"]) {
      const by = here(name);
      expect(by.role).toBe("coordinator");
      expect(byText(by)).toBe("mac-b (bakery, coordinator)");
    }
  });

  it("tells a backlog session's record from a coordinator's", () => {
    expect(here("Adm Morrow · backlog (bakery)").role).toBe("backlog");
  });

  it("reads the role of the session Risa started (RISA_SESSION_NAME) from its record", () => {
    const dir = testTempDir("written-by-");
    writeFileSync(join(dir, "coordinator.json"), JSON.stringify({ kind: "coordinator" }));
    writeFileSync(join(dir, "backlog.json"), JSON.stringify({ kind: "backlog" }));
    const env = (/** @type {string} */ name) => ({
      RISA_MACHINE_NAME: "mac-b",
      RISA_SESSION_NAME: name,
      RISA_SESSIONS_DIR: dir,
    });
    const coordinator = byHere(env("coordinator"), "bakery");
    expect(coordinator).toEqual({
      machine: "mac-b",
      project: "bakery",
      session: "coordinator",
      role: "coordinator",
    });
    expect(byText(coordinator)).toBe("mac-b (bakery, coordinator)");
    expect(byHere(env("backlog"), "bakery").role).toBe("backlog");
  });

  it("gives no role to a started session with no record and a name of no kind", () => {
    const env = {
      RISA_MACHINE_NAME: "mac-b",
      RISA_SESSION_NAME: "errand",
      RISA_SESSIONS_DIR: testTempDir("written-by-"),
    };
    expect(byHere(env, "bakery")).toMatchObject({ session: "errand", role: null });
  });

  it("gives no role without a session, and reads an old record as before", () => {
    expect(here(undefined)).toEqual({ machine: "mac-b", project: "bakery", session: null, role: null });
    expect(byText({ machine: "mac-b", project: "orchard", session: "backlog" })).toBe(
      "mac-b (orchard, backlog)",
    );
  });
});
