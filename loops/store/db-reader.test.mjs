// `risa db reader` (loops/store/db-reader.ts) on a fictional hub's machine. No command is really
// run: RUN answers psql's reads from a fictional server's state and records each call.
import { existsSync, readFileSync, rmSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { dbMain } from "./db-cli.ts";
import { READ_URL_FILE, readFacts, reader, readerSteps } from "./db-reader.ts";
import { HBA_LINE, readerHbaLine, staleReaderLines } from "./db-setup.ts";
import { childEnv } from "../test-support/test-env.mjs";
import { testTempDir } from "../test-support/test-temp.mjs";

const TOOLS = "/opt/homebrew/opt/postgresql@17/bin";
const HUB = "postgres://fleet:hub-secret@100.101.102.103:5433/fleet";

/** Facts of a hub with the reader fully set. */
const READY = {
  tools: TOOLS,
  database: "fleet",
  port: "5433",
  owner: "fleet",
  role: true,
  grants: true,
  hbaFile: "/x/pg_hba.conf",
  hba: true,
  staleHba: [],
  urlFile: true,
};

/**
 * A fictional hub's machine: HOME (with or without the URL file), pg_hba.conf in a temp
 * folder, and RUN answering psql's reads from STATE.
 * HBA: whether pg_hba.conf holds the reader's `fleet` line; URL: the hub's.
 * @param {Partial<{ schema: boolean, role: boolean, grants: boolean, hba: boolean,
 *   urlFile: boolean, superuser: string | null, url: string }>} [over]
 */
function hub(over = {}) {
  const s = {
    schema: true,
    role: false,
    grants: false,
    hba: false,
    urlFile: false,
    superuser: /** @type {string | null} */ ("t"),
    url: HUB,
    ...over,
  };
  const home = testTempDir("db-reader-home-");
  const hbaFile = join(testTempDir("db-reader-pg-"), "pg_hba.conf");
  writeFileSync(hbaFile, `local all all trust\n${HBA_LINE}\n${s.hba ? `${readerHbaLine("fleet")}\n` : ""}`);
  if (s.urlFile) {
    mkdirSync(join(home, ".risa"), { recursive: true });
    writeFileSync(join(home, READ_URL_FILE), "postgres://fleet_read:old@100.101.102.103:5433/fleet\n", {
      mode: 0o600,
    });
  }
  /** @type {{ cmd: string, args: string[], input?: string }[]} */
  const calls = [];
  /** @type {import("./db-setup.ts").Run} */
  const run = (cmd, args, { input } = {}) => {
    calls.push({ cmd, args, input });
    const ok = (/** @type {string} */ out) => ({ status: 0, out, err: "" });
    if (cmd !== join(TOOLS, "psql")) return { status: 127, out: "", err: `${cmd}: not found` };
    if (input !== undefined) return ok("");
    if (s.superuser === null) return { status: 2, out: "", err: 'FATAL: role "galley" does not exist' };
    const sql = args[args.indexOf("-c") + 1] ?? "";
    if (/rolsuper/.test(sql)) return ok(`${s.superuser}\n`);
    if (/has_schema_privilege/.test(sql)) return ok(s.grants ? "t\n" : "f\n");
    if (/nspowner/.test(sql)) return ok(s.schema ? "fleet\n" : "");
    if (/pg_roles/.test(sql)) return ok(s.role ? "1\n" : "");
    if (sql === "show hba_file") return ok(`${hbaFile}\n`);
    return ok("");
  };
  /** @type {string[]} */
  const lines = [];
  /** @type {string[]} */
  const errs = [];
  const env = childEnv({
    HOME: home,
    RISA_HUB_URL: s.url,
    RISA_MACHINE_CONFIG: "",
    PATH: "/nowhere",
    PGPASSWORD: "x",
  });
  const opts = {
    run,
    env,
    home,
    tools: TOOLS,
    hubHost: async () => true,
    out: (/** @type {string} */ l) => void lines.push(l),
    err: (/** @type {string} */ l) => void errs.push(l),
  };
  return { opts, calls, lines, errs, home, hbaFile, urlFile: join(home, READ_URL_FILE) };
}

/** Whether CALL changes something: SQL on standard input, or a reload. */
const writes = (/** @type {{ args: string[], input?: string }} */ c) =>
  c.input !== undefined || c.args.some((a) => /pg_reload_conf|^\s*(alter|create|grant|drop)\b/i.test(a));

/** READFACTS's facts, or a throw with its refusal. @param {ReturnType<typeof readFacts>} got */
const factsOf = (got) => {
  if (!got.facts) throw new Error(got.refused);
  return got.facts;
};

/** The password in the URL file. @param {string} file */
const secretIn = (file) => decodeURIComponent(new URL(readFileSync(file, "utf8").trim()).password);

describe("readerSteps", () => {
  it("lists every step as do for a hub with the schema and no role", () => {
    const steps = readerSteps({ ...READY, role: false, grants: false, hba: false, urlFile: false });
    expect(steps.map((s) => s.id)).toEqual(["role", "grants", "hba", "reload", "url"]);
    expect(steps.every((s) => s.state === "do")).toBe(true);
  });

  it("is all ok for a reader fully set, with no reload", () => {
    const steps = readerSteps(READY);
    expect(steps.map((s) => s.id)).toEqual(["role", "grants", "hba", "url"]);
    expect(steps.every((s) => s.state === "ok")).toBe(true);
  });

  it.each([
    ["role", { role: false }, ["role", "url"]],
    ["grants", { grants: false }, ["grants"]],
    ["hba", { hba: false }, ["hba", "reload"]],
  ])("one difference (%s) gives that step as do; only the line adds the reload", (_id, over, todo) => {
    const steps = readerSteps({ ...READY, ...over });
    expect(steps.filter((s) => s.state === "do").map((s) => s.id)).toEqual(todo);
  });

  it("--rotate makes the role and the URL file do", () => {
    const steps = readerSteps(READY, { rotate: true });
    expect(steps.filter((s) => s.state === "do").map((s) => s.id)).toEqual(["role", "url"]);
  });
});

describe("staleReaderLines", () => {
  it("lists fleet_read lines for another database; not one naming it or all, nor a comment", () => {
    const text = [
      "host fleet fleet_read 100.64.0.0/10 scram-sha-256",
      "host   risa,other  fleet_read  100.64.0.0/10  md5 # spaced",
      "host fleet,risa fleet_read 100.64.0.0/10 md5",
      "host all fleet_read 100.64.0.0/10 md5",
      "host fleet fleet,fleet_read 10.0.0.0/8 md5",
      "# host fleet fleet_read 100.64.0.0/10 md5",
      "host fleet fleet 100.64.0.0/10 scram-sha-256",
      "local all all trust",
    ].join("\n");
    expect(staleReaderLines(text, "risa")).toEqual([
      "host fleet fleet_read 100.64.0.0/10 scram-sha-256",
      "host fleet fleet,fleet_read 10.0.0.0/8 md5",
    ]);
  });
});

describe("reader", () => {
  it("names the fleet line for a risa hub as stale in the hba do step, appending only the right line", async () => {
    const m = hub({
      role: true,
      grants: true,
      hba: true,
      urlFile: true,
      url: HUB.replace(/\/fleet$/, "/risa"),
    });
    const got = readFacts({ ...m.opts, url: HUB.replace(/\/fleet$/, "/risa") });
    const hba = readerSteps(factsOf(got)).find((s) => s.id === "hba");
    expect(hba?.state).toBe("do");
    expect(hba?.stale).toEqual([readerHbaLine("fleet")]);
    const before = readFileSync(m.hbaFile, "utf8");
    expect(await reader(m.opts)).toBe(0);
    expect(readFileSync(m.hbaFile, "utf8")).toBe(`${before}${readerHbaLine("risa")}\n`);
  });

  it("gives ok and no stale lines for a file with only the right line", () => {
    const m = hub({ role: true, grants: true, hba: true, urlFile: true });
    const got = readFacts({ ...m.opts, url: HUB });
    expect(factsOf(got).staleHba).toEqual([]);
    const hba = readerSteps(factsOf(got)).find((s) => s.id === "hba");
    expect(hba?.state).toBe("ok");
    expect(hba?.stale).toBeUndefined();
  });

  it("carries an unreadable pg_hba.conf's reason, and a dry run names the file, exit 0", async () => {
    const m = hub({ role: true, grants: true, urlFile: true });
    rmSync(m.hbaFile);
    const f = factsOf(readFacts({ ...m.opts, url: HUB }));
    expect([f.hba, f.staleHba, typeof f.hbaUnread]).toEqual([false, [], "string"]);
    expect(await reader({ ...m.opts, dryRun: true })).toBe(0);
    expect(m.lines.filter((l) => l.includes(m.hbaFile) && l.includes("ENOENT")).length).toBe(1);
  });

  it("changes nothing on a reader fully set, running only reads, exit 0", async () => {
    const m = hub({ role: true, grants: true, hba: true, urlFile: true });
    const before = readFileSync(m.urlFile, "utf8");
    expect(await reader(m.opts)).toBe(0);
    expect(m.calls.filter(writes)).toEqual([]);
    expect(m.lines.every((l) => l.startsWith("ok: "))).toBe(true);
    expect(m.lines.length).toBe(4);
    expect(readFileSync(m.urlFile, "utf8")).toBe(before);
  });

  it("makes a new role: the URL file 0600 with the hub's host, port, database; no password shown", async () => {
    const m = hub();
    expect(await reader(m.opts)).toBe(0);
    expect(m.lines.filter((l) => l.startsWith("did: ")).length).toBe(5);
    expect(statSync(m.urlFile).mode & 0o777).toBe(0o600);
    const u = new URL(readFileSync(m.urlFile, "utf8").trim());
    expect([u.username, u.hostname, u.port, u.pathname]).toEqual([
      "fleet_read",
      "100.101.102.103",
      "5433",
      "/fleet",
    ]);
    const secret = secretIn(m.urlFile);
    expect(secret.length).toBeGreaterThan(20);
    for (const l of [...m.lines, ...m.errs]) expect(l).not.toContain(secret);
    for (const c of m.calls) expect(c.args.join(" ")).not.toContain(secret);
    expect(m.calls.some((c) => c.input?.includes(secret))).toBe(true);
    expect(m.calls.some((c) => c.input?.includes('create role "fleet_read" login'))).toBe(true);
    expect(m.calls.some((c) => c.input?.includes("alter default privileges for role"))).toBe(true);
    expect(readFileSync(m.hbaFile, "utf8").split("\n")).toContain(readerHbaLine("fleet"));
    expect(m.calls.some((c) => c.input?.includes("pg_reload_conf"))).toBe(true);
    // Psql on the local socket, in the hub's database and port, with no PG variable.
    for (const c of m.calls) expect(c.args.join(" ")).toMatch(/-p 5433 -d fleet/);
  });

  it.each([
    ["role", { grants: true, hba: true, urlFile: true }, 3], // a new role has no grants yet
    ["grants", { role: true, hba: true, urlFile: true }, 1],
    ["hba", { role: true, grants: true, urlFile: true }, 2],
  ])("one difference (%s) does only that step (and the reload for the line)", async (_id, over, did) => {
    const m = hub(over);
    expect(await reader(m.opts)).toBe(0);
    expect(m.lines.filter((l) => l.startsWith("did: ")).length).toBe(did);
    const reloads = m.calls.filter((c) => c.input?.includes("pg_reload_conf")).length;
    expect(reloads).toBe(_id === "hba" ? 1 : 0);
  });

  it("adds the line for the hub URL's database (risa), though the fleet line is there; then ok", async () => {
    const m = hub({
      role: true,
      grants: true,
      hba: true,
      urlFile: true,
      url: HUB.replace(/\/fleet$/, "/risa"),
    });
    expect(await reader({ ...m.opts, dryRun: true })).toBe(0);
    expect(m.lines.filter((l) => l.startsWith("would: "))).toHaveLength(2);
    expect(await reader(m.opts)).toBe(0);
    expect(readFileSync(m.hbaFile, "utf8").split("\n")).toContain(
      "host risa fleet_read 100.64.0.0/10 scram-sha-256",
    );
    expect(m.calls.filter((c) => c.input?.includes("pg_reload_conf"))).toHaveLength(1);
    m.lines.length = 0;
    expect(await reader(m.opts)).toBe(0);
    // The fleet line stays (never removed), named on a note: line; every step ok.
    expect(m.lines.filter((l) => !l.startsWith("note: ")).every((l) => l.startsWith("ok: "))).toBe(true);
    expect(m.calls.filter((c) => c.input?.includes("pg_reload_conf"))).toHaveLength(1);
  });

  it("keeps an existing role's password: no statement names one, the file left as it is", async () => {
    const m = hub({ role: true, urlFile: true });
    const before = readFileSync(m.urlFile, "utf8");
    expect(await reader(m.opts)).toBe(0);
    for (const c of m.calls) expect(`${c.args.join(" ")} ${c.input ?? ""}`).not.toMatch(/password/i);
    expect(readFileSync(m.urlFile, "utf8")).toBe(before);
    expect(m.lines.some((l) => /--rotate/.test(l))).toBe(false);
  });

  it("says so, naming --rotate, when the role is there and the file gone; exit 0", async () => {
    const m = hub({ role: true, grants: true, hba: true });
    expect(await reader(m.opts)).toBe(0);
    expect(m.lines.at(-1)).toMatch(/no ~\/\.risa\/hub-read-url.*risa db reader --rotate/);
    expect(existsSync(m.urlFile)).toBe(false);
    expect(m.calls.filter(writes)).toEqual([]);
  });

  it("--rotate sets a new password and rewrites the file 0600", async () => {
    const m = hub({ role: true, grants: true, hba: true, urlFile: true });
    expect(await reader({ ...m.opts, rotate: true })).toBe(0);
    const secret = secretIn(m.urlFile);
    expect(secret).not.toBe("old");
    expect(statSync(m.urlFile).mode & 0o777).toBe(0o600);
    const set = m.calls.filter((c) => c.input !== undefined);
    expect(set.length).toBe(1);
    expect(set[0].input).toMatch(/^alter role "fleet_read" password '.+';\n$/);
    expect(set[0].input).toContain(secret);
    for (const c of m.calls) expect(c.args.join(" ")).not.toContain(secret);
    for (const l of m.lines) expect(l).not.toContain(secret);
  });

  it("--dry-run runs only reads and prints would: lines; exit 0, no file written", async () => {
    const m = hub();
    const before = readFileSync(m.hbaFile, "utf8");
    expect(await reader({ ...m.opts, dryRun: true })).toBe(0);
    expect(m.calls.filter(writes)).toEqual([]);
    expect(m.lines.filter((l) => l.startsWith("would: ")).length).toBe(5);
    expect(m.lines.some((l) => l.startsWith("did: "))).toBe(false);
    expect(readFileSync(m.hbaFile, "utf8")).toBe(before);
    expect(existsSync(m.urlFile)).toBe(false);
  });

  it("refuses with no schema, naming risa db migrate; nothing changed", async () => {
    const m = hub({ schema: false });
    expect(await reader(m.opts)).toBe(1);
    expect(m.errs[0]).toMatch(/risa db migrate/);
    expect(m.calls.filter(writes)).toEqual([]);
    expect(m.lines).toEqual([]);
  });

  it("refuses off the hub's machine before running anything", async () => {
    const m = hub();
    expect(await reader({ ...m.opts, hubHost: async () => false })).toBe(1);
    expect(m.errs[0]).toMatch(/isn't this machine/);
    expect(m.calls).toEqual([]);
  });

  it("refuses when the local socket doesn't admit this user; nothing changed", async () => {
    for (const superuser of [null, "f"]) {
      const m = hub({ superuser });
      expect(await reader(m.opts)).toBe(1);
      expect(m.errs[0]).toMatch(/local socket doesn't admit this user/);
      expect(m.calls.filter(writes)).toEqual([]);
      expect(m.lines).toEqual([]);
    }
  });

  it("refuses with no hub URL", async () => {
    const m = hub();
    expect(await reader({ ...m.opts, env: { ...m.opts.env, RISA_HUB_URL: "" } })).toBe(1);
    expect(m.errs[0]).toMatch(/no hub configured/);
    expect(m.calls).toEqual([]);
  });
});

describe("risa db reader", () => {
  it("is the db verb reader, taking prd.sh's --main and refusing another argument", async () => {
    const home = testTempDir("db-reader-cli-");
    const env = childEnv({ HOME: home, RISA_HUB_URL: HUB, RISA_MACHINE_CONFIG: "", PATH: "/nowhere" });
    /** @type {string[]} */
    const errs = [];
    const io = { env, out: () => {}, err: (/** @type {string} */ l) => void errs.push(l) };
    expect(await dbMain(["reader", "--bogus"], io)).toBe(2);
    expect(errs[0]).toMatch(/unknown argument --bogus[\s\S]*risa db reader \[--dry-run\] \[--rotate\]/);
    const hubHost = async () => false;
    expect(await dbMain(["reader", "--rotate", "--dry-run", "--main", home], { ...io, hubHost })).toBe(1);
    expect(errs[1]).toMatch(/db reader: the hub isn't this machine/);
  });
});
