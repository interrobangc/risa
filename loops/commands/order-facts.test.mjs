// What the commands tell of the user's orders (order-facts.ts), read from the preferences of the projects
// on this machine: here, three on files, Risa's own (`tool`) among them. What a mark may name is
// loops/roles/prefs-copy.test.mjs's, through the save.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadConfig } from "../config/config.ts";
import { writePrefs } from "../roles/prefs-home.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { removeTemp, runShort, tempDir } from "../test-support/test-temp.mjs";
import { orderItems, otherOrders } from "./order-facts.ts";

const { inbox: _inbox, ...OWN } = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
/** @type {string} */ let root;
/** @type {Record<string, string | undefined>} */ let env;
const configOf = (/** @type {string} */ name) =>
  loadConfig({ path: join(root, name, "risa.json"), env }).config;

/** The project NAME, its preferences ORDERS (null: it has none). */
function project(/** @type {string} */ name, /** @type {string[] | null} */ orders, tool = {}, inbox = {}) {
  mkdirSync(join(root, name, "docs"), { recursive: true });
  const config = { ...OWN, name, tool: { ...OWN.tool, ...tool }, ...("repo" in inbox ? { inbox } : {}) };
  config.backlog = { ...OWN.backlog, ...("self" in tool ? { idPrefix: "RISA", formerIdPrefix: "B" } : {}) };
  writeFileSync(join(root, name, "risa.json"), JSON.stringify(config));
  if (orders)
    writeFileSync(join(root, name, config.paths.preferences), `# Preferences\n\n${orders.join("\n")}\n`);
}

const POND = {
  item: "- **One pass:** anywhere [risa: B-12, RISA-15]",
  file: "- **Quiet:** at night [code: risa:loops/a.ts]",
  agents: "- **Kind:** to reviewers [agents only: risa: how they write]",
  own: "- **Blue:** the pond is [code: src/blue.ts]",
  person: "- **Short:** words to the user [agents only: talk]",
};

beforeAll(() => {
  root = tempDir("order-facts-");
  env = { ...process.env, RISA_MACHINE_CONFIG: join(root, "machine.json") };
  delete env.RISA_CONFIG;
  project("tool", ["- **Two:** x [risa: RISA-15]", "- **Quiet:** at night [code: loops/a.ts]"], {
    self: true,
  });
  project("pond", Object.values(POND));
  project("hill", null);
  const repos = ["tool", "pond", "hill", "gone"].map((n) => ({ path: join(root, n) }));
  writeFileSync(join(root, "machine.json"), JSON.stringify({ repos }));
});

afterAll(() => removeTemp(root));

describe("the items that carry an order", () => {
  it("are those every project's marks name, a former id as today's; a project that can't be read is named, one with no doc isn't", () => {
    const { items, unread } = orderItems({ config: configOf("tool"), env });
    expect(Object.fromEntries(items)).toEqual({
      "RISA-12": [{ project: "pond", lead: "One pass" }],
      "RISA-15": [
        { project: "tool", lead: "Two" },
        { project: "pond", lead: "One pass" },
      ],
    });
    expect(unread).toEqual([expect.stringContaining("gone's")]);
  });

  it("are not all known where the machine names no project, or not Risa's own", () => {
    writeFileSync(join(root, "others.json"), JSON.stringify({ repos: [{ path: join(root, "pond") }] }));
    for (const [file, size] of /** @type {[string, number][]} */ ([
      ["none.json", 0],
      ["others.json", 2],
    ])) {
      const at = { ...env, RISA_MACHINE_CONFIG: join(root, file) };
      const { items, unread } = orderItems({ config: configOf("tool"), env: at });
      expect([items.size, unread.length], file).toEqual([size, 1]);
    }
  });

  it("are none in a project that isn't Risa's own, and no other project's preferences are read", () => {
    const none = { ...env, RISA_MACHINE_CONFIG: join(root, "no-such-folder", "\0") };
    expect(orderItems({ config: configOf("pond"), env: none })).toEqual({ items: new Map(), unread: [] });
  });
});

describe("a project whose preferences are in a store that can't be fetched (RISA-5888)", () => {
  const order = "- **One pass:** anywhere [risa: RISA-31]";
  /** @type {typeof env} */ let at;

  beforeAll(() => {
    const store = join(root, "store.git");
    expect(runShort("git", ["init", "-q", "--bare", store]).status).toBe(0);
    project("lake", null, {}, { repo: store, planning: true });
    writeFileSync(
      join(root, "stored.json"),
      JSON.stringify({ repos: ["tool", "lake"].map((n) => ({ path: join(root, n) })) }),
    );
    const names = { GIT_AUTHOR_NAME: "T", GIT_COMMITTER_NAME: "T" };
    const mails = { GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_EMAIL: "t@example.com" };
    at = { ...env, ...names, ...mails, RISA_INBOX_STORE: join(root, "clones") };
    at.RISA_MACHINE_CONFIG = join(root, "stored.json");
    writePrefs(configOf("lake"), `# Preferences\n\n${order}\n`, "prefs", { env: at, log: () => {} });
    expect(orderItems({ config: configOf("tool"), env: at }).unread).toEqual([]);
    renameSync(store, `${store}.away`);
  });

  it("is not read, for a hold: its older copy may lack a new order", () => {
    const { items, unread } = orderItems({ config: configOf("tool"), env: at });
    expect(items.has("RISA-31")).toBe(false);
    expect(unread).toEqual([expect.stringContaining("lake's")]);
  });

  it("is read from its older copy for a review, which is told so", () => {
    const { projects, unread } = otherOrders(configOf("tool"), "", at);
    expect(projects).toEqual([{ project: "lake", orders: [order] }]);
    expect(unread).toEqual([{ project: "lake", why: expect.stringContaining("older copy") }]);
  });
});

describe("other projects' orders for a review", () => {
  it("are, in Risa's own project, those about how Risa works that its own doc hasn't, with who can't be read", () => {
    const own = readFileSync(join(root, "tool", OWN.paths.preferences), "utf8");
    const { projects, unread } = otherOrders(configOf("tool"), own, env);
    expect(projects).toEqual([{ project: "pond", orders: [POND.item, POND.agents] }]);
    expect(unread.map((u) => u.project)).toEqual(["hill", "gone"]);
    expect(unread.every((u) => u.why)).toBe(true);
  });

  it("are none in any other project", () => {
    expect(otherOrders(configOf("pond"), "", env)).toEqual({ projects: [], unread: [] });
  });
});
