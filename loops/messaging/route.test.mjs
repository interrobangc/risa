// Where a message to a project goes (route.ts), over made-up facts.
import { describe, expect, it } from "vitest";
import { routeFor, storeNameFor } from "./route.ts";
import { ROUTES } from "./send-fixture.ts";

describe("routeFor", () => {
  const facts = {
    self: "risa",
    configName: "risa",
    machine: "mac-a",
    homes: {
      risa: { machine: "mac-a" },
      sample: { machine: "mac-a" },
      faraway: { machine: "mac-b" },
      ghost: { machine: "mac-a" },
      elsewhere: { machine: "mac-b" },
      settled: { machine: "mac-a" },
    },
    peers: [
      { name: "sample", main: "/repos/sample", inbox: true, backlog: false },
      { name: "plain", main: "/repos/plain", inbox: false, backlog: true },
      { name: "fixture-ideas", main: "/repos/fixture", inbox: true, backlog: false },
      { name: "idle", main: "/repos/idle", inbox: false, backlog: false },
      { name: "elsewhere", main: "/repos/elsewhere", inbox: false, backlog: true },
      { name: "settled", main: "/repos/settled", inbox: false, backlog: false },
    ],
    own: { main: "/repos/risa", backlog: false },
    storeProjects: ["risa", "sample", "faraway", "newbie", "fixture-ideas", "ghost"],
  };

  it("a home here goes to that peer's mailbox", () => {
    expect(routeFor("sample", facts)).toEqual({ kind: "local", main: "/repos/sample" });
  });

  it("a peer here without inbox or a home, its checkout showing a backlog session, goes to its mailbox", () => {
    expect(routeFor("plain", { ...facts, storeProjects: null })).toEqual({
      kind: "local",
      main: "/repos/plain",
    });
  });

  it("a peer here without inbox, a home or a backlog session is refused with no store, else goes through it", () => {
    const r = routeFor("idle", { ...facts, storeProjects: null });
    expect(r.kind).toBe("refused");
    expect(r.why).toContain("idle's backlog doesn't run on this machine and there is no inbox store");
    expect(r.why).toContain("inbox to-repo");
    expect(routeFor("idle", facts)).toEqual({ kind: "store", home: null });
  });

  it("a peer whose home is another machine goes through the store, though it has a checkout here", () => {
    expect(routeFor("elsewhere", facts)).toEqual({ kind: "store", home: "mac-b" });
    const r = routeFor("elsewhere", { ...facts, storeProjects: null });
    expect(r.kind).toBe("refused");
    expect(r.why).toContain("elsewhere's backlog doesn't run on this machine");
  });

  it("a peer whose home is this machine stays local, backlog record or not", () => {
    expect(routeFor("settled", facts)).toEqual({ kind: "local", main: "/repos/settled" });
  });

  it("a home elsewhere goes through the store, naming the home", () => {
    expect(routeFor("faraway", facts)).toEqual({ kind: "store", home: "mac-b" });
  });

  it("a store project with no home yet goes through the store", () => {
    expect(routeFor("newbie", facts)).toEqual({ kind: "store", home: null });
  });

  it("a home here with no checkout here goes through the store", () => {
    expect(routeFor("ghost", facts)).toEqual({ kind: "store", home: "mac-a" });
  });

  it("a peer is routed by its inbox file's stem, not its config's name", () => {
    expect(routeFor("fixture-ideas", facts)).toEqual({ kind: "store", home: null });
    expect(routeFor("fixture", facts)).toMatchObject({ kind: "refused" });
  });

  it("refuses an unknown project, naming the known ones", () => {
    const r = routeFor("smaple", facts);
    expect(r.kind).toBe("refused");
    expect(r.why).toContain("no project smaple");
    expect(r.why).toContain("sample");
  });

  describe("its own project (RISA-1139)", () => {
    const away = { ...facts, homes: { ...facts.homes, risa: { machine: "mac-b" } } };
    const noHome = { ...facts, homes: { sample: { machine: "mac-a" } } };

    it("goes to its own main checkout's mailbox when its home is this machine", () => {
      expect(routeFor("risa", facts)).toEqual({ kind: "local", main: "/repos/risa" });
      expect(routeFor("risa", { ...facts, storeProjects: null })).toEqual({
        kind: "local",
        main: "/repos/risa",
      });
    });

    it("with no homes entry, goes local when its checkout has a backlog record, else through the store", () => {
      const here = { ...noHome, own: { main: "/repos/risa", backlog: true } };
      expect(routeFor("risa", here)).toEqual({ kind: "local", main: "/repos/risa" });
      expect(routeFor("risa", { ...here, storeProjects: null })).toEqual({
        kind: "local",
        main: "/repos/risa",
      });
      expect(routeFor("risa", noHome)).toEqual({ kind: "store", home: null });
    });

    it("goes through the store when its home is another machine, a backlog record here or not", () => {
      expect(routeFor("risa", away)).toEqual({ kind: "store", home: "mac-b" });
      expect(routeFor("risa", { ...away, own: { main: "/repos/risa", backlog: true } })).toEqual({
        kind: "store",
        home: "mac-b",
      });
    });

    it("is refused, saying why, when its backlog runs elsewhere and there is no store", () => {
      const r = routeFor("risa", { ...away, storeProjects: null });
      expect(r.kind).toBe("refused");
      expect(r.why).toContain("risa's backlog runs on mac-b and there is no inbox store");
      expect(r.why).toContain("inbox to-repo");
      const n = routeFor("risa", { ...noHome, storeProjects: null });
      expect(n.kind).toBe("refused");
      expect(n.why).toContain("risa's backlog has no session on this machine and there is no inbox store");
    });

    it("leaves the unknown-project refusal's known list without itself", () => {
      const r = routeFor("smaple", facts);
      expect(r.why).toMatch(/\(known: [^)]*\)/);
      expect(r.why.match(/\(known: ([^)]*)\)/)?.[1].split(", ")).not.toContain("risa");
    });
  });

  it("refuses a store route when there is no store, naming inbox to-repo", () => {
    const r = routeFor("faraway", { ...facts, storeProjects: null });
    expect(r.kind).toBe("refused");
    expect(r.why).toContain("faraway is reached through the inbox store, and there is none");
    expect(r.why).toContain("inbox to-repo");
  });

  it("refuses an unknown project with no store by both reasons", () => {
    const r = routeFor("smaple", { ...facts, storeProjects: null });
    expect(r.kind).toBe("refused");
    expect(r.why).toContain("no project smaple on this machine or in the inbox store");
    expect(r.why).toContain("there is no inbox store");
    expect(r.why).toContain("inbox to-repo");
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
