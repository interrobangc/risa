// The service record (service-config.ts): the project's declared services joined
// with the machine's opt-ins, and the problems each bad entry gives. Every file is
// in a temp dir; nothing reads the real ~/.risa.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { ConfigError, loadConfig } from "../config/config.ts";
import {
  copyOf,
  loadServicesFile,
  serviceEnv,
  servicesFor,
  servicesPath,
  worktreeName,
} from "./service-config.ts";
import { testTempDir } from "../test-support/test-temp.mjs";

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
          preflight: null,
          port: 5176,
          serve: [],
          atLogin: false,
          origins: [],
          restartOnLand: false,
          worktreePorts: null,
          env: {},
          envLines: [],
          main: MAIN,
          dir: MAIN,
        },
        {
          name: "web",
          label: "com.fixture.service-web",
          command: "pnpm dev",
          health: "curl -fs http://127.0.0.1:5175",
          needs: ["pnpm db:ready"],
          preflight: null,
          port: 5175,
          serve: [SERVE],
          atLogin: true,
          origins: [],
          restartOnLand: false,
          worktreePorts: null,
          env: {},
          envLines: [],
          main: MAIN,
          dir: MAIN,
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
    ["a non-whole port", { web: { port: 5175.5 } }, DECLARED, /services\.web\.port: must be .*1024 to 65535/],
    ["port 80", { web: { port: 80 } }, DECLARED, /services\.web\.port: must be .*1024 to 65535/],
    ["a non-boolean atLogin", { web: { port: 5175, atLogin: "yes" } }, DECLARED, /services\.web\.atLogin:/],
    [
      "a serve that isn't one-line strings",
      { web: { port: 5175, serve: ["a\nb"] } },
      DECLARED,
      /services\.web\.serve:/,
    ],
    [
      "an origins entry that isn't a URL",
      { web: { port: 5175, origins: ["web.example.test"] } },
      DECLARED,
      /services\.web\.origins: must be a list of http:\/\/ or https:\/\/ URLs/,
    ],
    [
      "a non-boolean restartOnLand",
      { web: { port: 5175, restartOnLand: "yes" } },
      DECLARED,
      /services\.web\.restartOnLand: must be true or false/,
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

describe("servicesFor's env, origins and preflight", () => {
  const ORIGIN = "https://web.example.test";

  it("expands the env lines' placeholders from the entry, and carries origins, restartOnLand and preflight", () => {
    const config = configWith({
      web: {
        command: "pnpm dev",
        preflight: "pnpm build",
        env: ["API=http://127.0.0.1:{port}", "ORIGIN={origin}", "WHERE={main}/{name}", "PLAIN=a=b {}"],
      },
    });
    const file = fileWith({
      web: { port: 5175, origins: [ORIGIN, "http://web.local"], restartOnLand: true },
    });
    const got = servicesFor({ config, file, main: MAIN });
    expect(got.problems).toEqual([]);
    expect(got.services[0]).toMatchObject({
      preflight: "pnpm build",
      origins: [ORIGIN, "http://web.local"],
      restartOnLand: true,
      env: {
        API: "http://127.0.0.1:5175",
        ORIGIN,
        WHERE: `${MAIN}/web`,
        PLAIN: "a=b {}",
      },
    });
  });

  it.each([
    ["a bad name", ["api=1"], {}, /services\.web\.env: api=1: must be NAME=value/],
    ["a line with no =", ["API"], {}, /services\.web\.env: API: must be NAME=value/],
    ["a reserved name", ["PORT=1"], {}, /services\.web\.env: PORT=1: PORT is set by Risa/],
    [
      "RISA_WORKTREE",
      ["RISA_WORKTREE=x"],
      {},
      /services\.web\.env: RISA_WORKTREE=x: RISA_WORKTREE is set by Risa/,
    ],
    [
      "an unknown placeholder",
      ["X={nope}"],
      {},
      /services\.web\.env: X=\{nope\}: \{nope\} is not a placeholder/,
    ],
    [
      "{origin} with no origins",
      ["X={origin}"],
      {},
      /services\.web\.env: X=\{origin\}: \{origin\} needs origins/,
    ],
  ])(
    "gives %s as one problem naming the service and the line, and drops only that service",
    (_, env, entry, problem) => {
      const config = configWith({ web: { command: "pnpm dev", env }, docs: { command: "pnpm docs:serve" } });
      const file = fileWith({ web: { port: 5175, ...entry }, docs: { port: 5176 } });
      const got = servicesFor({ config, file, main: MAIN });
      expect(got.problems).toHaveLength(1);
      expect(got.problems[0]).toMatch(problem);
      expect(got.services.map((s) => s.name)).toEqual(["docs"]);
    },
  );

  it("drops a service with a bad origins entry or restartOnLand while a second one loads", () => {
    const config = configWith(DECLARED);
    for (const web of [
      { port: 5175, origins: ["ftp://web.example.test"] },
      { port: 5175, origins: "https://web.example.test" },
      { port: 5175, restartOnLand: 1 },
    ]) {
      const got = servicesFor({ config, file: fileWith({ web, docs: { port: 5176 } }), main: MAIN });
      expect(got.problems).toHaveLength(1);
      expect(got.services.map((s) => s.name)).toEqual(["docs"]);
    }
  });
});

describe("servicesFor's worktreePorts", () => {
  const config = configWith(DECLARED);
  const OTHER = "/tmp/fictional/other";

  it("joins a good range to the record", () => {
    const got = servicesFor({
      config,
      file: fileWith({ web: { port: 5175, worktreePorts: [5300, 5309] } }),
      main: MAIN,
    });
    expect(got.problems).toEqual([]);
    expect(got.services[0]).toMatchObject({ name: "web", worktreePorts: [5300, 5309], dir: MAIN });
  });

  it.each([
    ["a reversed range", [5309, 5300]],
    ["a range below 1024", [80, 5300]],
    ["a range above 65535", [5300, 70000]],
    ["one number", [5300]],
    ["a non-integer", [5300, 5309.5]],
    ["not a list", "5300-5309"],
  ])("gives %s as a problem and drops the entry", (_, worktreePorts) => {
    const got = servicesFor({
      config,
      file: fileWith({ web: { port: 5175, worktreePorts }, docs: { port: 5176 } }),
      main: MAIN,
    });
    expect(got.problems).toEqual([
      `${MAIN}: services.web.worktreePorts: must be [from, to], whole numbers from 1024 to 65535, from <= to`,
    ]);
    expect(got.services.map((s) => s.name)).toEqual(["docs"]);
  });

  it("drops an entry whose range holds another entry's port, naming both", () => {
    const got = servicesFor({
      config,
      file: fileWith({ web: { port: 5175, worktreePorts: [5170, 5179] }, docs: { port: 5176 } }),
      main: MAIN,
    });
    expect(got.problems).toEqual([
      `${MAIN}: services.web.worktreePorts: [5170, 5179] holds ${MAIN}: services.web.port 5175; it doesn't run`,
      `${MAIN}: services.web.worktreePorts: [5170, 5179] holds ${MAIN}: services.docs.port 5176; it doesn't run`,
    ]);
    expect(got.services.map((s) => s.name)).toEqual(["docs"]);
  });

  it("drops an entry whose range holds a port or overlaps a range in another repo", () => {
    const file = {
      repos: [
        {
          path: MAIN,
          services: {
            web: { port: 5175, worktreePorts: [5300, 5309] },
            docs: { port: 5176, worktreePorts: [5400, 5409] },
          },
        },
        { path: OTHER, services: { web: { port: 5405, worktreePorts: [5305, 5320] } } },
      ],
      problems: [],
    };
    const got = servicesFor({ config, file, main: MAIN });
    expect(got.problems).toEqual([
      expect.stringMatching(
        new RegExp(`^${MAIN}: services\\.web\\.worktreePorts: .*overlaps ${OTHER}: .*5305, 5320`),
      ),
      expect.stringMatching(
        new RegExp(`^${MAIN}: services\\.docs\\.worktreePorts: .*holds ${OTHER}: .*port 5405`),
      ),
    ]);
    expect(got.services).toEqual([]);
    const other = servicesFor({ config, file, main: OTHER });
    expect(other.problems).toEqual([
      expect.stringMatching(
        new RegExp(`^${OTHER}: services\\.web\\.worktreePorts: .*overlaps ${MAIN}: .*5300, 5309`),
      ),
    ]);
    expect(other.services).toEqual([]);
  });
});

describe("servicesFor's portless services (RISA-3421)", () => {
  const config = configWith({
    work: { command: "node worker.js", env: ["QUEUE={name}"] },
    read: { command: "node reader.js" },
    web: { command: "pnpm dev" },
  });

  it("loads entries with no port as port 0, never shared, and gives them no PORT", () => {
    const got = servicesFor({
      config,
      file: fileWith({ work: {}, read: { worktreePorts: [5300, 5309] }, web: { port: 5175 } }),
      main: MAIN,
    });
    expect(got.problems).toEqual([]);
    expect(got.services.map((s) => [s.name, s.port])).toEqual([
      ["read", 0],
      ["web", 5175],
      ["work", 0],
    ]);
    const [read, web, work] = got.services;
    expect(read.worktreePorts).toEqual([5300, 5309]);
    expect(serviceEnv(work)).not.toHaveProperty("PORT");
    expect(serviceEnv(work)).toMatchObject({ RISA_SERVICE: "work", QUEUE: "work" });
    expect(serviceEnv(web).PORT).toBe("5175");
    expect(serviceEnv(copyOf(read, { worktree: "/tmp/fictional/wt-one", port: 5300 })).PORT).toBe("5300");
  });

  it.each(["{port}", "{origin}"])(
    "reports a portless service's env line reading %s, and leaves it out",
    (p) => {
      const got = servicesFor({
        config: configWith({
          work: { command: "node worker.js", env: [`URL=${p}/x`] },
          web: { command: "pnpm dev" },
        }),
        file: fileWith({ work: { origins: ["https://work.example.test"] }, web: { port: 5175 } }),
        main: MAIN,
      });
      expect(got.services.map((s) => s.name)).toEqual(["web"]);
      expect(got.problems).toHaveLength(1);
      expect(got.problems[0]).toContain(`services.work.env: URL=${p}/x`);
      expect(got.problems[0]).toContain("services.work.port");
    },
  );
});

describe("worktreeName", () => {
  it("is the directory's name, lowercased, each run outside a-z0-9 made -", () => {
    expect(worktreeName("/tmp/fictional/.loops/Slice_Foo.2")).toBe("slice-foo-2");
    expect(worktreeName("/tmp/fictional/.loops/services-3-2/")).toBe("services-3-2");
    expect(worktreeName("/tmp/fictional/a  +b")).toBe("a-b");
  });
});

describe("copyOf", () => {
  const WT = "/tmp/fictional/main/.loops/Slice_Foo.2";
  const config = configWith({
    web: {
      command: "pnpm dev",
      health: "curl -fs http://127.0.0.1:5175",
      env: ["API=http://127.0.0.1:{port}", "ORIGIN={origin}", "WHERE={main}/{name}"],
    },
  });
  const file = fileWith({
    web: {
      port: 5175,
      serve: [SERVE],
      atLogin: true,
      origins: ["https://web.example.test"],
      restartOnLand: true,
      worktreePorts: [5300, 5309],
    },
  });
  const [web] = servicesFor({ config, file, main: MAIN }).services;

  it("gives the copy's name, base, label, dir and port, and empties serve, origins, atLogin, restartOnLand", () => {
    const copy = copyOf(web, { worktree: WT, port: 5301 });
    expect(copy).toEqual({
      ...web,
      name: "web@slice-foo-2",
      base: "web",
      label: "com.fixture.service-web.slice-foo-2",
      dir: WT,
      main: MAIN,
      port: 5301,
      serve: [],
      origins: [],
      atLogin: false,
      restartOnLand: false,
      env: copy.env,
    });
    expect(web).toMatchObject({ name: "web", dir: MAIN, port: 5175, atLogin: true });
  });

  it("fills the env lines in again: {port} the copy's, {origin} the local URL, {main} still main", () => {
    expect(web.env).toEqual({
      API: "http://127.0.0.1:5175",
      ORIGIN: "https://web.example.test",
      WHERE: `${MAIN}/web`,
    });
    expect(copyOf(web, { worktree: WT, port: 5301 }).env).toEqual({
      API: "http://127.0.0.1:5301",
      ORIGIN: "http://127.0.0.1:5301",
      WHERE: `${MAIN}/web`,
    });
  });

  it("gives serviceEnv the copy's PORT, RISA_WORKTREE and the base RISA_SERVICE", () => {
    expect(serviceEnv(copyOf(web, { worktree: WT, port: 5301 }))).toEqual({
      PORT: "5301",
      RISA_SERVICE: "web",
      RISA_WORKTREE: "slice-foo-2",
      API: "http://127.0.0.1:5301",
      ORIGIN: "http://127.0.0.1:5301",
      WHERE: `${MAIN}/web`,
    });
    expect(serviceEnv(web)).not.toHaveProperty("RISA_WORKTREE");
  });
});

describe("serviceEnv", () => {
  const svc = { name: "web", port: 5175, env: { API: "http://127.0.0.1:5175" } };

  it("gives PORT, RISA_SERVICE and the expanded env", () => {
    expect(serviceEnv(svc)).toEqual({ PORT: "5175", RISA_SERVICE: "web", API: "http://127.0.0.1:5175" });
  });

  it("leaves PORT out and sets RISA_PREFLIGHT=1 for a preflight", () => {
    const env = serviceEnv(svc, { preflight: true });
    expect(env).not.toHaveProperty("PORT");
    expect(env).toEqual({ RISA_SERVICE: "web", RISA_PREFLIGHT: "1", API: "http://127.0.0.1:5175" });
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

  it("accepts env and preflight", () => {
    const services = {
      x: { command: "true", env: ["API=http://127.0.0.1:{port}"], preflight: "node --check x.mjs" },
    };
    const got = load(services);
    expect(got).not.toBeInstanceOf(ConfigError);
    expect(/** @type {any} */ (got).config.services).toEqual(services);
  });

  it("rejects an env that isn't a list of one-line text", () => {
    const got = load({ x: { command: "true", env: "API=1" } });
    expect(got).toBeInstanceOf(ConfigError);
  });

  it("rejects an unknown key under a service", () => {
    const got = load({ x: { command: "true", foo: "bar" } });
    expect(got).toBeInstanceOf(ConfigError);
    expect(/** @type {ConfigError} */ (got).problems).toEqual([
      expect.stringMatching(/services\.x\.foo: unknown key$/),
    ]);
  });
});
