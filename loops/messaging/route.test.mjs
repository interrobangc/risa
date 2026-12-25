// Where a message to a project goes (route.ts), over made-up facts.
import { describe, expect, it } from "vitest";
import { routeFor, storeNameFor } from "./route.ts";
import { ROUTES } from "./send-fixture.ts";

describe("routeFor", () => {
  const facts = {
    self: "risa",
    peers: [
      { name: "sample", main: "/repos/sample", inbox: true, backlog: false },
      { name: "plain", main: "/repos/plain", inbox: false, backlog: true },
      { name: "idle", main: "/repos/idle", inbox: false, backlog: false },
    ],
    own: { main: "/repos/risa", backlog: false },
    storeProjects: ["risa", "sample", "faraway"],
  };
  const noStore = { ...facts, storeProjects: null };

  it("resolves in the project's checkout here, whichever machine leads it or runs its backlog", () => {
    for (const [project, main] of [
      ["sample", "/repos/sample"],
      ["plain", "/repos/plain"],
      ["idle", "/repos/idle"],
      ["risa", "/repos/risa"],
    ])
      expect(routeFor(project, facts)).toEqual({ kind: "local", main });
  });

  it("goes through the store for a project it knows with no checkout here", () => {
    expect(routeFor("faraway", facts)).toEqual({ kind: "store" });
  });

  it("with no store, reaches only a checkout here whose backlog runs here and has no inbox", () => {
    expect(routeFor("plain", noStore)).toEqual({ kind: "local", main: "/repos/plain" });
    const idle = routeFor("idle", noStore);
    expect(idle).toMatchObject({ kind: "refused" });
    expect(/** @type {any} */ (idle).why).toContain("idle's backlog doesn't run on this machine");
    const sample = routeFor("sample", noStore);
    expect(/** @type {any} */ (sample).why).toContain("reached through the inbox store, and there is none");
  });

  it("with no store, reaches this project's own backlog only where it has a session", () => {
    expect(routeFor("risa", { ...noStore, own: { main: "/repos/risa", backlog: true } })).toEqual({
      kind: "local",
      main: "/repos/risa",
    });
    const r = routeFor("risa", noStore);
    expect(r).toMatchObject({ kind: "refused" });
    expect(/** @type {any} */ (r).why).toContain("has no session on this machine");
    expect(/** @type {any} */ (r).why).toContain("inbox to-repo");
  });

  it("refuses a project nobody knows, naming the ones it does, and the missing store", () => {
    const r = /** @type {any} */ (routeFor("smaple", facts));
    expect(r.kind).toBe("refused");
    expect(r.why).toContain("no project smaple on this machine or in the inbox store");
    for (const known of ["sample", "plain", "idle", "faraway"]) expect(r.why).toContain(known);
    expect(r.why).not.toContain("risa,");
    const bare = /** @type {any} */ (routeFor("smaple", noStore));
    expect(bare.why).toContain("there is no inbox store");
    expect(bare.why).toContain("inbox to-repo");
  });
});

describe("storeNameFor", () => {
  it.each([
    ["mill", "mill"],
    ["mill-app", "mill"],
    ["bakery", "bakery"],
    ["bakery-app", "bakery"],
    ["nowhere", "nowhere"],
  ])("a project named %s is sent to as %s", (named, name) => {
    expect(storeNameFor(named, ROUTES)).toBe(name);
  });
});
