// The service record (service-config.mjs): the project's declared services joined
// with the machine's opt-ins, and the problems each bad entry gives. Every file is
// in a temp dir; nothing reads the real ~/.risa.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FIXTURE_CONFIG } from "./config-fixture.mjs";
import { ConfigError, loadConfig } from "./config.mjs";
import { loadServicesFile, servicesFor, servicesPath } from "./service-config.mjs";
import { testTempDir } from "./test-temp.mjs";

const MAIN = "/tmp/fictional/main";
const SERVE = "https:443 -> http://127.0.0.1:5175";

/** The fixture project's config with these services declared. */
const configWith = (/** @type {Record<string, any>} */ services) => ({
  ...JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8")),
  services,
});

const DECLARED = {
  web: { command: "pnpm dev", health: "curl -fs http://127.0.0.1:5175", needs: ["pnpm db:ready"] },
  docs: { command: "pnpm docs:serve" },
};

/** A loaded services file with one repo at MAIN holding these entries. */
const fileWith = (/** @type {Record<string, any>} */ services) => ({
  repos: [{ path: MAIN, services }],
  problems: [],
});

describe("servicesPath", () => {
  it("is RISA_SERVICES_CONFIG, none when it is empty, else ~/.risa/services.json", () => {
    expect(servicesPath({ RISA_SERVICES_CONFIG: "/x/s.json" })).toBe("/x/s.json");
    expect(servicesPath({ RISA_SERVICES_CONFIG: "" })).toBeNull();
    expect(servicesPath({ HOME: "/home/fictional" })).toBe("/home/fictional/.risa/services.json");
  });
});

describe("loadServicesFile", () => {
  it("reads a missing file, or none named, as no repos and no problems", () => {
    const dir = testTempDir("service-config-");
    expect(loadServicesFile({ path: join(dir, "nope.json") })).toEqual({ repos: [], problems: [] });
    expect(loadServicesFile({ env: { RISA_SERVICES_CONFIG: "" } })).toEqual({ repos: [], problems: [] });
    expect(loadServicesFile({ env: { HOME: dir } })).toEqual({ repos: [], problems: [] });
  });

  it("gives bad JSON as one problem, never a throw", () => {
    const path = join(testTempDir("service-config-"), "services.json");
    writeFileSync(path, "{ nope");
    const got = loadServicesFile({ env: { RISA_SERVICES_CONFIG: path } });
    expect(got.repos).toEqual([]);
    expect(got.problems).toHaveLength(1);
    expect(got.problems[0]).toMatch(/services\.json: not JSON/);
  });

  it("reads the repos, skipping one of the wrong shape with a problem", () => {
    const path = join(testTempDir("service-config-"), "services.json");
    const services = { web: { port: 5175 } };
    writeFileSync(path, JSON.stringify({ repos: [{ path: MAIN, services }, { services }] }));
    const got = loadServicesFile({ path });
    expect(got.repos).toEqual([{ path: MAIN, services }]);
    expect(got.problems).toEqual([`${path}: repos.1.path: must be the main checkout's path`]);
  });
});

describe("servicesFor", () => {
  const config = configWith(DECLARED);

  it("builds a full record per opted-in service, sorted by name, with the defaults", () => {
    const file = fileWith({
      web: { port: 5175, serve: [SERVE], atLogin: true },
      docs: { port: 5176 },
    });
    expect(servicesFor({ config, file, main: `${MAIN}/` })).toEqual({
      services: [
        {
          name: "docs",
          label: "com.fixture.service-docs",
          command: "pnpm docs:serve",
          health: null,
          needs: [],
          port: 5176,
          serve: [],
          atLogin: false,
          main: MAIN,
        },
        {
          name: "web",
          label: "com.fixture.service-web",
          command: "pnpm dev",
          health: "curl -fs http://127.0.0.1:5175",
          needs: ["pnpm db:ready"],
          port: 5175,
          serve: [SERVE],
          atLogin: true,
          main: MAIN,
        },
      ],
      problems: [],
    });
  });

  it("gives no services and no problems with no file or no entry for main", () => {
    expect(servicesFor({ config, file: { repos: [], problems: [] }, main: MAIN })).toEqual({
      services: [],
      problems: [],
    });
    const other = {
      repos: [{ path: "/tmp/fictional/other", services: { web: { port: 80 } } }],
      problems: [],
    };
    expect(servicesFor({ config, file: other, main: MAIN })).toEqual({ services: [], problems: [] });
  });

  it.each([
    [
      "an undeclared name",
      { api: { port: 5175 } },
      DECLARED,
      /services\.api: risa\.json declares no such service/,
    ],
    [
      "a missing command",
      { web: { port: 5175 } },
      { web: { health: "true" } },
      /services\.web\.command: missing/,
    ],
    ["a missing port", { web: {} }, DECLARED, /services\.web\.port: missing/],
    ["port 80", { web: { port: 80 } }, DECLARED, /services\.web\.port: must be .*1024 to 65535/],
    ["a non-boolean atLogin", { web: { port: 5175, atLogin: "yes" } }, DECLARED, /services\.web\.atLogin:/],
    [
      "a serve that isn't one-line strings",
      { web: { port: 5175, serve: ["a\nb"] } },
      DECLARED,
      /services\.web\.serve:/,
    ],
    [
      "a shared port",
      { web: { port: 5175 }, docs: { port: 5175 } },
      DECLARED,
      /services\.docs\.port, services\.web\.port: 5175 is shared/,
    ],
  ])("gives %s as one problem naming the field, and skips it", (_, entries, declared, problem) => {
    const got = servicesFor({ config: configWith(declared), file: fileWith(entries), main: MAIN });
    expect(got.services).toEqual([]);
    expect(got.problems).toHaveLength(1);
    expect(got.problems[0]).toMatch(problem);
  });

  it("skips an entry with an unknown key while the next service still loads", () => {
    const got = servicesFor({
      config,
      file: fileWith({ web: { port: 5175, prot: 1 }, docs: { port: 5176 } }),
      main: MAIN,
    });
    expect(got.problems).toEqual([`${MAIN}: services.web.prot: unknown key`]);
    expect(got.services.map((s) => s.name)).toEqual(["docs"]);
  });
});

describe("loadConfig's services keys", () => {
  /** Write the fixture config with these services; returns loadConfig's result or its error. */
  const load = (/** @type {Record<string, any>} */ services) => {
    const path = join(testTempDir("service-config-"), "risa.json");
    writeFileSync(path, JSON.stringify(configWith(services)));
    try {
      return loadConfig({ path });
    } catch (e) {
      if (e instanceof ConfigError) return e;
      throw e;
    }
  };

  it("accepts command, health and needs", () => {
    const got = load(DECLARED);
    expect(got).not.toBeInstanceOf(ConfigError);
    expect(/** @type {any} */ (got).config.services).toEqual(DECLARED);
  });

  it("rejects an unknown key under a service", () => {
    const got = load({ x: { command: "true", foo: "bar" } });
    expect(got).toBeInstanceOf(ConfigError);
    expect(/** @type {ConfigError} */ (got).problems).toEqual([
      expect.stringMatching(/services\.x\.foo: unknown key$/),
    ]);
  });
});
