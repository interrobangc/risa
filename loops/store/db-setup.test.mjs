// `risa db setup` (loops/store/db-setup.ts) on a fake machine, and the tools lookup and URL
// parts (loops/store/pg-tools.ts). No command is really run: RUN answers from a fictional
// server's state and records each call.
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { dbMain } from "./db-cli.ts";
import { HBA_LINE, setup, setupSteps } from "./db-setup.ts";
import { PG_TOOLS, findPgTools, pgEnv, urlParts } from "./pg-tools.ts";
import { testTempDir } from "../test-support/test-temp.mjs";
import { childEnv } from "../test-support/test-env.mjs";

const TOOLS = "/opt/homebrew/opt/postgresql@17/bin";
const IP = "100.101.102.103";

/** Facts of a hub already set up. */
const READY = {
  tools: TOOLS,
  ip: IP,
  formula: "postgresql@17",
  port: "5432",
  atLogin: true,
  listen: IP,
  hbaFile: "/x/pg_hba.conf",
  hba: true,
  role: true,
  database: true,
  sleeps: false,
};

/**
 * A fictional Mac: HOME with (or without) the LaunchAgent, pg_hba.conf in a temp folder,
 * and RUN answering psql's reads from STATE. Returns the options for setup and the calls.
 * @param {Partial<{ atLogin: boolean, listen: string, hba: boolean, role: boolean,
 *   database: boolean, superuser: string | null, tailnet: string, sleep: string }>} [over]
 */
function machine(over = {}) {
  const s = {
    atLogin: false,
    listen: "localhost",
    hba: false,
    role: false,
    database: false,
    superuser: /** @type {string | null} */ ("t"),
    tailnet: IP,
    sleep: "1",
    ...over,
  };
  const home = testTempDir("db-setup-home-");
  const hbaFile = join(testTempDir("db-setup-pg-"), "pg_hba.conf");
  writeFileSync(
    hbaFile,
    `local all all trust\n${s.hba ? `${HBA_LINE}\n` : "# host fleet fleet 100.64.0.0/10 scram-sha-256\n"}`,
  );
  if (s.atLogin) {
    mkdirSync(join(home, "Library", "LaunchAgents"), { recursive: true });
    writeFileSync(join(home, "Library", "LaunchAgents", "homebrew.mxcl.postgresql@17.plist"), "");
  }
  /** @type {{ cmd: string, args: string[], input?: string, env?: Record<string, string | undefined> }[]} */
  const calls = [];
  /** @type {import("./db-setup.ts").Run} */
  const run = (cmd, args, { input, env } = {}) => {
    calls.push({ cmd, args, input, env });
    const ok = (/** @type {string} */ out) => ({ status: 0, out, err: "" });
    if (cmd === "tailscale")
      return s.tailnet ? ok(`${s.tailnet}\n`) : { status: 1, out: "", err: "not logged in" };
    if (cmd === "pmset") return ok(`System-wide power settings:\n sleep                ${s.sleep}\n`);
    if (cmd === "brew") return ok("");
    if (cmd === join(TOOLS, "createdb")) return ok("");
    if (cmd !== join(TOOLS, "psql")) return { status: 127, out: "", err: `${cmd}: not found` };
    const sql = args[args.indexOf("-c") + 1] ?? "";
    if (input !== undefined || !args.includes("-c")) return ok("");
    if (s.superuser === null) return { status: 2, out: "", err: 'FATAL: role "galley" does not exist' };
    if (/rolsuper/.test(sql)) return ok(`${s.superuser}\n`);
    if (sql === "show hba_file") return ok(`${hbaFile}\n`);
    if (sql === "show port") return ok("5432\n");
    if (sql === "show listen_addresses") return ok(`${s.listen}\n`);
    if (/pg_roles/.test(sql)) return ok(s.role ? "1\n" : "");
    if (/pg_database/.test(sql)) return ok(s.database ? "1\n" : "");
    return ok("");
  };
  /** @type {string[]} */
  const lines = [];
  const env = childEnv({
    PATH: "/nowhere",
    RISA_MACHINE_NAME: "galley",
    PGPASSWORD: "leak-me-not",
    // Setup reads an address in it, else asks RUN.
    RISA_TAILSCALE: "",
  });
  const opts = {
    run,
    env,
    home,
    tools: TOOLS,
    platform: "darwin",
    out: (/** @type {string} */ l) => void lines.push(l),
  };
  return { opts, calls, lines, home, hbaFile };
}

/** Whether CALL changes something: anything but a read. */
const writes = (/** @type {{ cmd: string, args: string[], input?: string }} */ c) =>
  c.input !== undefined ||
  c.cmd === "brew" ||
  c.cmd.endsWith("createdb") ||
  c.args.some((a) => /alter|create|drop/i.test(a));

describe("setupSteps", () => {
  it("lists every step as do for a fresh machine, the restart among them", () => {
    const steps = setupSteps({
      ...READY,
      atLogin: false,
      listen: "localhost",
      hba: false,
      role: false,
      database: false,
    });
    expect(steps.map((s) => s.id)).toEqual(["login", "listen", "hba", "role", "database", "restart"]);
    expect(steps.every((s) => s.state === "do")).toBe(true);
  });

  it("is all ok for a hub already set up, with no restart", () => {
    const steps = setupSteps(READY);
    expect(steps.map((s) => s.id)).toEqual(["login", "listen", "hba", "role", "database"]);
    expect(steps.every((s) => s.state === "ok")).toBe(true);
  });

  it.each([
    ["login", { atLogin: false }, false],
    ["listen", { listen: "localhost" }, true],
    ["hba", { hba: false }, true],
    ["role", { role: false }, false],
    ["database", { database: false }, false],
  ])("one difference (%s) gives that step as do; only the settings add the restart", (id, over, restart) => {
    const steps = setupSteps({ ...READY, ...over });
    const todo = steps.filter((s) => s.state === "do").map((s) => s.id);
    expect(todo).toEqual(restart ? [id, "restart"] : [id]);
  });
});

describe("setup", () => {
  it("does every step on a fresh machine, writes the URL file 0600 and prints no password", () => {
    const m = machine();
    expect(setup(m.opts)).toBe(0);
    expect(m.lines.filter((l) => l.startsWith("did: ")).length).toBe(6);
    const file = join(m.home, ".risa", "hub-url");
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const url = readFileSync(file, "utf8").trim();
    expect(url).toMatch(new RegExp(`^postgres://fleet:[^@]+@${IP.replaceAll(".", "\\.")}:5432/fleet$`));
    const secret = decodeURIComponent(new URL(url).password);
    expect(secret.length).toBeGreaterThan(20);
    for (const l of m.lines) expect(l).not.toContain(secret);
    for (const c of m.calls) expect(c.args.join(" ")).not.toContain(secret);
    expect(m.calls.every((c) => c.env?.PGPASSWORD === undefined)).toBe(true);
    expect(readFileSync(m.hbaFile, "utf8").split("\n")).toContain(HBA_LINE);
    expect(
      m.calls.some((c) => c.cmd === "brew" && c.args.join(" ") === "services restart postgresql@17"),
    ).toBe(true);
    expect(m.lines.at(-1)).toBe("delete ~/.risa/hub-url once every machine's config has the URL");
    expect(m.lines).toContain("then: risa db migrate");
    expect(m.lines.some((l) => l.includes('"hub": { "url": "postgres://fleet:<password>@'))).toBe(true);
    expect(m.lines.some((l) => l.startsWith("warning: this machine may sleep"))).toBe(true);
  });

  it("never alters an existing role nor runs a command naming a password", () => {
    const m = machine({ role: true });
    expect(setup(m.opts)).toBe(0);
    for (const c of m.calls)
      expect(`${c.args.join(" ")} ${c.input ?? ""}`).not.toMatch(/alter role|password/i);
    expect(existsSync(join(m.home, ".risa", "hub-url"))).toBe(false);
    expect(m.lines).toContain("ok: the role fleet exists (left as it is)");
    expect(m.lines.some((l) => l.startsWith("delete "))).toBe(false);
  });

  it("changes nothing and restarts nothing on a hub already set up", () => {
    const m = machine({ atLogin: true, listen: IP, hba: true, role: true, database: true, sleep: "0" });
    expect(setup(m.opts)).toBe(0);
    expect(m.calls.filter(writes)).toEqual([]);
    expect(m.lines.filter((l) => l.startsWith("ok: ")).length).toBe(5);
  });

  it("--dry-run runs only reads and prints would: lines, exit 0", () => {
    const m = machine();
    const before = readFileSync(m.hbaFile, "utf8");
    expect(setup({ ...m.opts, dryRun: true })).toBe(0);
    expect(m.calls.filter(writes)).toEqual([]);
    expect(m.lines.filter((l) => l.startsWith("would: ")).length).toBe(6);
    expect(m.lines.some((l) => l.startsWith("did: "))).toBe(false);
    expect(readFileSync(m.hbaFile, "utf8")).toBe(before);
    expect(existsSync(join(m.home, ".risa", "hub-url"))).toBe(false);
  });

  it("refuses when the local socket doesn't admit this user, changing nothing", () => {
    for (const superuser of [null, "f"]) {
      const m = machine({ superuser });
      /** @type {string[]} */
      const errs = [];
      expect(setup({ ...m.opts, err: (l) => void errs.push(l) })).toBe(1);
      expect(errs[0]).toMatch(/local socket doesn't admit this user/);
      expect(m.calls.filter(writes)).toEqual([]);
      expect(m.lines).toEqual([]);
    }
  });

  it("refuses on an unreadable pg_hba.conf, naming it, and changes nothing", () => {
    const m = machine();
    // A folder where the file is: unreadable as a file for any user, root included.
    rmSync(m.hbaFile);
    mkdirSync(m.hbaFile);
    /** @type {string[]} */
    const errs = [];
    expect(setup({ ...m.opts, err: (l) => void errs.push(l) })).toBe(1);
    expect(errs.length).toBe(1);
    expect(errs[0]).toContain(m.hbaFile);
    expect(m.calls.filter(writes)).toEqual([]);
    expect(m.lines).toEqual([]);
    expect(statSync(m.hbaFile).isDirectory()).toBe(true);
  });

  it("a missing pg_hba.conf counts as without the line, as before", () => {
    const m = machine();
    rmSync(m.hbaFile);
    expect(setup({ ...m.opts, dryRun: true })).toBe(0);
    expect(m.lines.some((l) => l.startsWith("would: ") && l.includes(HBA_LINE))).toBe(true);
  });

  it("refuses with no tools, naming the install", () => {
    const m = machine();
    /** @type {string[]} */
    const errs = [];
    expect(setup({ ...m.opts, tools: null, err: (l) => void errs.push(l) })).toBe(1);
    expect(errs[0]).toMatch(/brew install postgresql@17/);
    expect(m.calls).toEqual([]);
  });

  it("refuses with no tailnet address, naming the install", () => {
    const m = machine({ tailnet: "" });
    /** @type {string[]} */
    const errs = [];
    expect(setup({ ...m.opts, err: (l) => void errs.push(l) })).toBe(1);
    expect(errs[0]).toMatch(/install Tailscale/);
    expect(m.calls.filter(writes)).toEqual([]);
  });

  it("takes the tailnet address from RISA_TAILSCALE before asking tailscale", () => {
    const m = machine({ tailnet: "" });
    expect(setup({ ...m.opts, env: { ...m.opts.env, RISA_TAILSCALE: IP }, dryRun: true })).toBe(0);
    expect(m.calls.some((c) => c.cmd === "tailscale")).toBe(false);
  });

  it("points at the doc off macOS, exit 1", () => {
    const m = machine();
    /** @type {string[]} */
    const errs = [];
    expect(setup({ ...m.opts, platform: "linux", err: (l) => void errs.push(l) })).toBe(1);
    expect(errs[0]).toMatch(/loops\/docs\/hub\.md/);
    expect(m.calls).toEqual([]);
  });

  it("is the db verb setup, needing no hub URL, and refuses another argument", async () => {
    /** @type {string[]} */
    const errs = [];
    const env = childEnv({ RISA_MACHINE_CONFIG: "", PATH: "/nowhere" });
    expect(await dbMain(["setup", "--bogus"], { env, out: () => {}, err: (l) => void errs.push(l) })).toBe(2);
    expect(errs[0]).toMatch(/unknown argument --bogus[\s\S]*risa db setup \[--dry-run\]/);
  });
});

describe("pg-tools", () => {
  it("finds the folder with every tool, PATH first, then the install folders; else null", () => {
    const full = testTempDir("pg-tools-full-");
    const part = testTempDir("pg-tools-part-");
    const other = testTempDir("pg-tools-other-");
    for (const t of PG_TOOLS) writeFileSync(join(full, t), "");
    for (const t of PG_TOOLS) writeFileSync(join(other, t), "");
    writeFileSync(join(part, "psql"), "");
    expect(findPgTools({ env: childEnv({ PATH: `${part}:${full}` }), folders: [other] })).toBe(full);
    expect(findPgTools({ env: childEnv({ PATH: part }), folders: [other] })).toBe(other);
    expect(findPgTools({ env: childEnv({ PATH: part }), folders: [] })).toBe(null);
    expect(findPgTools({ env: {}, folders: [] })).toBe(null);
  });

  it("takes a URL apart, a password with a symbol decoded, and gives the PG variables", () => {
    const parts = urlParts("postgres://fleet:p%40ss%2Fw%3Ard@100.101.102.103:5433/fleet");
    expect(parts).toEqual({
      host: "100.101.102.103",
      port: "5433",
      user: "fleet",
      password: "p@ss/w:rd",
      database: "fleet",
    });
    expect(pgEnv(parts)).toEqual({
      PGHOST: "100.101.102.103",
      PGPORT: "5433",
      PGUSER: "fleet",
      PGPASSWORD: "p@ss/w:rd",
      PGDATABASE: "fleet",
    });
    const bare = urlParts("postgres://galley@localhost/fleet");
    expect(bare.password).toBe("");
    expect(pgEnv(bare)).toEqual({ PGHOST: "localhost", PGUSER: "galley", PGDATABASE: "fleet" });
  });
});
