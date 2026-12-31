// `risa fleet push` (fleet-push.ts) through the command itself: what it prints and its exit codes, from an
// installed release in a checkout that pins an older one. The hub is a test one; the project and its asks are fictional.
// Tests ./fleet-push.ts
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { beforeAll, afterAll, expect, it } from "vitest";
import { CLAIM_SECONDS } from "../attention/hub-asks.ts";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { connect } from "../store/hub-db.ts";
import { OPS } from "../store/hub-ops.ts";
import { FOUND_FIXTURE, childEnv } from "../test-support/test-env.mjs";
import { copyLoops } from "../test-support/test-loops-files.mjs";
import { freshHub } from "../test-support/test-hub.ts";
import { removeTemp, runGroup, tempDir } from "../test-support/test-temp.mjs";
import { useCompileCache } from "../test-support/compile-cache.ts";

const compileCache = useCompileCache();

const REPO = join(import.meta.dirname, "../..");
/** This code as an installed release: only a release follows a checkout's pin. @type {string} */ let risa;
/** @type {string} */ let root;
/** @type {string} */ let url;
/** @type {any} */ let db;
/** @type {() => Promise<void>} */ let drop;
beforeAll(async () => {
  root = tempDir("fleet-push-");
  ({ url, drop } = await freshHub(join(root, "hub")));
  db = await connect(url);
  const project = join(root, "bakery");
  expect(runGroup("git", ["init", "-q", project]).status).toBe(0);
  const sample = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
  writeFileSync(join(project, "risa.json"), JSON.stringify({ ...sample, risaVersion: "0.1.0" }));
  const release = join(root, "home/.risa/releases/v0.2.0");
  risa = join(release, "bin/risa");
  mkdirSync(release, { recursive: true });
  copyLoops(release, {
    roots: ["launch", "cli", "fleet-front"].map((name) => `loops/commands/${name}.ts`),
  });
  for (const part of ["bin", "db", "package.json"])
    cpSync(join(REPO, part), join(release, part), { recursive: true });
  symlinkSync(join(REPO, "node_modules"), join(release, "node_modules"));
  const old = join(root, "home/.risa/releases/v0.1.0/bin/risa");
  mkdirSync(join(old, ".."), { recursive: true });
  writeFileSync(old, "#!/bin/sh\necho the old release: $*\nexit 3\n");
  chmodSync(old, 0o755);
});
afterAll(async () => {
  await db?.end();
  await drop?.();
  removeTemp(root);
});

/** `risa --no-pin fleet push WORDS` in the pinned checkout, by MACHINE: its exit code, stdout and stderr. */
const push = (
  /** @type {string[]} */ words,
  { machine = "galley", hub = url, lead = ["--no-pin"], input = "" } = {},
) => {
  const home = join(root, "home");
  const r = runGroup(risa, [...lead, "fleet", "push", ...words], {
    cwd: join(root, "bakery"),
    env: childEnv({
      ...compileCache(root),
      ...FOUND_FIXTURE,
      // The tests' own node first: bin/risa looks for one by HOME.
      PATH: `${dirname(process.execPath)}:${process.env.PATH}`,
      HOME: home,
      RISA_MACHINE_NAME: machine,
      RISA_HUB_URL: hub,
    }),
    encoding: "utf8",
    input,
    limit: 60,
  });
  return { code: r.status, out: String(r.stdout), err: String(r.stderr) };
};
const ask = async () =>
  (
    await OPS["asks.create"](db, {
      project: "cellar",
      machine: "pantry",
      ask: {
        kind: "question",
        askedAt: "2026-12-20T09:00:00.000Z",
        text: "t",
        options: [],
        verdict: "now",
      },
    })
  ).id;

it("claims, refuses and marks, each one line of JSON and exit 0, whatever release the checkout pins", async () => {
  const id = await ask();
  const said = (/** @type {ReturnType<typeof push>} */ r) => {
    expect([r.code, r.out.split("\n").length]).toEqual([0, 2]);
    return JSON.parse(r.out);
  };
  // Without --no-pin the release the checkout pins answers, which has no such verb.
  expect(push(["cellar", id], { lead: [] })).toMatchObject({ code: 3 });
  expect(said(push(["cellar", id]))).toEqual({ claimed: true, seconds: CLAIM_SECONDS });
  expect(said(push(["cellar", id], { machine: "pantry" }))).toEqual({ claimed: false, reason: "held" });
  expect(said(push(["cellar", id, "--sent"]))).toEqual({ sent: true });
  expect(said(push(["cellar", id]))).toEqual({ claimed: false, reason: "sent" });
});

it("marks a question sent though the closed ones' claims can't be deleted, and says so beside the JSON", async () => {
  const [id, closed] = [await ask(), await ask()];
  for (const each of [id, closed]) push(["cellar", each]);
  await db.query("update asks set done_at = now() where project = 'cellar' and id = $1", [closed]);
  await db.exec(`create function no_delete() returns trigger language plpgsql as $$
    begin raise exception 'the shelf is stuck'; end; $$;
    create trigger no_delete before delete on ask_pushes for each row execute function no_delete();`);
  const r = push(["cellar", id, "--sent"]);
  await db.exec("drop trigger no_delete on ask_pushes; drop function no_delete();");
  expect([r.code, r.out]).toEqual([0, '{"sent":true}\n']);
  expect(r.err).toContain("weren't deleted: the shelf is stuck");
});

it("claims, marks and gives up a phone notice the same way", async () => {
  const file = async () =>
    (
      await OPS["phone.file"](db, {
        kind: "ping",
        project: "cellar",
        title: "ovens",
        text: "the bread is out",
        machine: "pantry",
      })
    ).id;
  const say = (/** @type {string[]} */ words, more = {}) => {
    const r = push(["--notice", ...words], more);
    expect([r.code, r.err]).toEqual([0, ""]);
    return JSON.parse(r.out);
  };
  const [id, lost] = [await file(), await file()];
  expect(say([id])).toEqual({ claimed: true, seconds: CLAIM_SECONDS });
  expect(say([id], { machine: "pantry" })).toEqual({ claimed: false, reason: "held" });
  expect(say([id, "--sent"])).toEqual({ sent: true });
  expect(say([id, "--failed", "no device"])).toEqual({ failed: false });
  expect(say([lost, "--failed", "no device"])).toEqual({ failed: true });
  expect(say([lost])).toEqual({ claimed: false, reason: "failed" });
  expect(say(["nobody"])).toEqual({ claimed: false, reason: "closed" });
});

it("keeps the whole list of devices each time, as it comes, and refuses one that doesn't read, unquoted", async () => {
  const devices = (/** @type {string} */ input) => push(["--devices"], { input });
  for (const list of [[{ endpoint: "https://push.example/1", keys: { auth: "x" } }, { odd: 1 }], []]) {
    const r = devices(JSON.stringify({ devices: list }));
    expect([r.code, r.out]).toEqual([0, `{"stored":${list.length}}\n`]);
    expect(await OPS["records.list"](db, { kind: "phone-devices" })).toEqual([
      { key: "fleet", record: { devices: list } },
    ]);
  }
  for (const bad of ['{"devices": [secret', '{"devices":{}}', ""]) {
    const r = devices(bad);
    expect([r.code, r.out]).toEqual([2, ""]);
    expect(r.err).not.toContain("secret");
  }
});

it.each([
  [["cellar"]],
  [["cellar", "a1", "a2"]],
  [["cellar", "a1", "--now"]],
  [[]],
  [["cellar", "a1", "--failed", "x"]],
  [["--notice", "p1", "--sent", "--failed", "x"]],
])("exits 2 with the usage for the words %j", (words) => {
  const r = push(words);
  expect([r.code, r.out]).toEqual([2, ""]);
  expect(r.err).toContain("usage: risa fleet");
});

it("exits 1 when the hub can't be reached, with nothing queued for later", () => {
  const r = push(["cellar", "a1"], { hub: "postgres://fleet:secret@127.0.0.1:1/fleet" });
  expect([r.code, r.out]).toEqual([1, ""]);
  expect(r.err).toContain("the hub is down");
  expect(r.err).not.toContain("secret");
  for (const dir of [join(root, "home/.risa/outbox"), join(root, "bakery/.loops")])
    expect(existsSync(dir) ? readdirSync(dir) : []).toEqual([]);
});
