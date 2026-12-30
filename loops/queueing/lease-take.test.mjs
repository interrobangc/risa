// What a take starts, tells and leaves behind, whatever ends it, and where a kind's numbers come
// from. Tests ../lease.sh with ./lease.ts and ./lease-take.ts; who goes next is loops/lease-*.test.mjs.
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import {
  ROOT_VAR,
  SLOW,
  cli,
  dir,
  env,
  hold,
  holdAll,
  root,
  start,
  until,
  useLeaseFixture,
} from "../test-support/lease-fixture.ts";
import { copyLoops } from "../test-support/test-loops-files.mjs";
import { alive, runGroup } from "../test-support/test-temp.mjs";
import { takeLease } from "./lease-take.ts";

useLeaseFixture();

/** The files under a kind's folder, its slots and marks. @param {string} kind */
const left = (kind) => {
  const at = join(env[ROOT_VAR], kind);
  const inside = existsSync(at) ? readdirSync(at) : [];
  return inside.flatMap((n) => (n.startsWith(".") ? readdirSync(join(at, n)).map((m) => `${n}/${m}`) : [n]));
};

/** The process taking for holder PID. @param {number | undefined} pid */
const takerOf = (pid) => Number(runGroup("pgrep", ["-P", String(pid)], { encoding: "utf8" }).stdout.trim());

describe("a take that waits", SLOW, () => {
  /** @type {string} */
  let shims;
  beforeAll(() => {
    // Each logs its start, then is the real one. No sleep: the watchdog of the test's own group runs one.
    shims = join(root, "shims");
    mkdirSync(shims);
    for (const c of [
      "ps",
      "node",
      "sysctl",
      "uptime",
      "git",
      "perl",
      "stat",
      "date",
      "mkdir",
      "rmdir",
      "rm",
      "mktemp",
      "bash",
    ]) {
      // The system's own where it has one: a wrapper earlier on PATH would find the shim as the real one.
      const find = `PATH=/usr/bin:/bin:/usr/sbin:/sbin command -v ${c} || command -v ${c} || true`;
      const real =
        c === "node" ? process.execPath : runGroup("bash", ["-c", find], { encoding: "utf8" }).stdout.trim();
      if (real)
        writeFileSync(join(shims, c), `#!/bin/sh\necho ${c} >> "$SHIM_LOG"\nexec "${real}" "$@"\n`, {
          mode: 0o755,
        });
    }
  });

  it("starts no process for a poll, but one ps when who holds or waits changed, and beats to its file", async () => {
    const extra = { RISA_COST_SLOTS: "3" };
    const held = await holdAll("cost", ["one", "two", "three"], extra);
    const others = ["a", "b"].map((l) => start(["hold", "cost", "--label", l], extra));
    await until(() => others.every((o) => o.err.includes("Expected wait")));
    const [log, state] = [join(root, "cost.log"), join(root, "cost-state")];
    mkdirSync(state);
    writeFileSync(log, "");
    const w = start(["hold", "cost", "--label", "watched"], {
      ...extra,
      RISA_CHECK_STATE: state,
      PATH: `${shims}:${process.env.PATH}`,
      SHIM_LOG: log,
    });
    const beat = join(state, "lease-wait");
    await until(() => existsSync(beat));
    expect(readFileSync(beat, "utf8")).toMatch(new RegExp(`^${w.child.pid} cost \\d+\\n$`));
    // Its polls go on, by the beat's own file, and start nothing: those it waits behind are known by now.
    writeFileSync(log, "");
    const ran = () => readFileSync(log, "utf8").split("\n").filter(Boolean);
    const beats = async (/** @type {number} */ n) => {
      for (let i = 0, was = statSync(beat).ino; i < n; i++, was = statSync(beat).ino)
        await until(() => existsSync(beat) && statSync(beat).ino !== was);
    };
    await beats(3);
    expect(ran()).toEqual([]);
    // One that joins the queue is asked of once, by one ps.
    const late = start(["hold", "cost", "--label", "late"], extra);
    await until(() => late.err.includes("Expected wait"));
    await beats(2);
    expect(ran()).toEqual(["ps"]);
    others.push(late);
    for (const p of [...held, ...others, w]) p.child.kill("SIGTERM");
    await Promise.all([...held, ...others, w].map((p) => p.exit));
    expect(left("cost")).toEqual([]);
  });

  it("leaves no mark and no process when its caller is stopped, or killed outright", async () => {
    const h = await hold("ended", "holder");
    for (const [signal, exit] of /** @type {const} */ ([
      ["SIGTERM", 143],
      ["SIGKILL", "SIGKILL"],
    ])) {
      const w = start(["hold", "ended", "--label", "waiter"]);
      await until(() => w.err.includes("waiting"));
      const node = takerOf(w.child.pid);
      expect(node).toBeGreaterThan(0);
      w.child.kill(signal);
      expect(await w.exit).toBe(exit);
      await until(() => !alive(node));
      expect(left("ended")).toEqual(["1"]);
    }
    h.child.stdin.end();
    await h.exit;
  });

  it("runs no Node while the lease is held", async () => {
    const h = await hold("held", "holder");
    expect(takerOf(h.child.pid)).toBe(0);
    h.child.stdin.end();
    await h.exit;
  });

  it("fails as broken, never as refused, when its Node dies or won't start, and its caller's mark goes", async () => {
    const broken = join(root, "broken");
    mkdirSync(broken);
    /** @param {string} body */
    const take = (body) => {
      writeFileSync(join(broken, "node"), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
      return cli(["run", "broken", "--", "true"], { PATH: `${broken}:${process.env.PATH}` });
    };
    for (const body of ["kill -9 $$", "exit 1", "exit 127"]) expect(take(body).status).toBe(1);
    // Killed while it waits: the shell takes its mark out of the queue.
    const h = await hold("broken", "holder");
    const w = start(["hold", "broken", "--label", "waiter"]);
    await until(() => w.err.includes("waiting"));
    process.kill(takerOf(w.child.pid), "SIGKILL");
    expect(await w.exit).toBe(1);
    expect(left("broken")).toEqual(["1"]);
    h.child.stdin.end();
    await h.exit;
  });
});

describe("a take whose Node was killed", SLOW, () => {
  it("leaves its holder nothing it had since it began, and all from before", async () => {
    const h = await hold("killed", "holder");
    const w = start(["take", "killed", "--pid", String(process.pid)]);
    await until(() => w.err.includes("waiting"));
    // The slot its Node had when it was killed, before it could say so; and one the process had already.
    const now = Math.floor(Date.now() / 1000);
    for (const [n, started] of [
      ["2", now + 1],
      ["3", now - 600],
    ]) {
      mkdirSync(dir("killed", Number(n)));
      const record = `kind=killed\nworktree=w\ncheck=c\npid=${process.pid}\nstarted=${started}\n`;
      writeFileSync(join(dir("killed", Number(n)), "name"), record);
    }
    process.kill(takerOf(w.child.pid), "SIGKILL");
    expect(await w.exit).toBe(1);
    expect(left("killed").sort()).toEqual(["1", "3"]);
    h.child.stdin.end();
    await h.exit;
  });

  it("keeps a lease whose label can't be written, and says nothing of another taker", () => {
    const broken = join(root, "broken-label");
    mkdirSync(broken);
    writeFileSync(join(broken, "node"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    const script = `source "$1"; lease_say=echo; lease_take label one || exit; was=$PATH
      PATH=$2:$PATH; lease_write two; echo "rc $? path $lease_path"; PATH=$was; lease_release`;
    const sh = new URL("../lease.sh", import.meta.url).pathname;
    const r = runGroup("bash", ["-c", script, "label", sh, broken], { env, encoding: "utf8" });
    expect(r.stdout).toContain(`rc 0 path ${dir("label", 1)}\nReleased label lease 1.`);
    expect(left("label")).toEqual([]);
  });

  it("has a quiet run with leases off name every holder it runs beside", async () => {
    const h = await hold("beside", "holder");
    const run = new URL("../lease-run.sh", import.meta.url).pathname;
    const extra = { RISA_LEASES: "off", RISA_LEASE_LOAD: "50", RISA_LEASE_QUIET_LOOK: "1" };
    const r = start(["run", "--quiet", "--", "true"], extra, run);
    expect(await r.exit).toBe(0);
    expect(r.err).toMatch(/Leases held: \S+: holder/);
    h.child.stdin.end();
    await h.exit;
  });

  it("has a quiet run's wait end with the shell that waits for it", async () => {
    const run = new URL("../lease-run.sh", import.meta.url).pathname;
    const w = start(["run", "--quiet", "--", "true"], { RISA_LEASE_LOAD: "50" }, run);
    await until(() => existsSync(join(dir("check", 1), "name")));
    const node = takerOf(w.child.pid);
    w.child.kill("SIGKILL");
    await until(() => !alive(node));
    expect(left("check")).toEqual([]);
  });
});

describe("a kind's numbers", SLOW, () => {
  it("are its owner's, by a declaration of its own; one nobody declared has a slot", async () => {
    const own = join(root, "own");
    mkdirSync(own);
    const kinds = join(own, "kinds.json");
    writeFileSync(kinds, JSON.stringify({ mill: { slots: 2, waitSecs: 0, mark: ["mark.mjs"] } }));
    writeFileSync(join(own, "mark.mjs"), "console.log(41)\n");
    // Called in this process: the command's own reading of its words is every other case's.
    const take = async (/** @type {string} */ kind, /** @type {Record<string, string>} */ extra = {}) => {
      /** @type {string[]} */
      const said = [];
      const want = {
        ...{
          root: join(own, "leases"),
          kinds,
          kind,
          env: { ...env, ...extra },
          pid: process.pid,
          parent: process.pid,
        },
        ...{ worktree: "w", label: "l", group: null, priority: false, expect: null, loadRun: false },
        ...{ smallUnder: 180, passSecs: 600, waitSecs: null, since: Date.now() },
      };
      const taken = await takeLease(want, new AbortController().signal, (line) => said.push(line));
      return { slot: taken?.slot ?? null, said: said.join("\n") };
    };
    const slots = [];
    for (let i = 0; i < 3; i++) slots.push((await take("mill")).slot);
    expect(slots).toEqual([1, 2, null]);
    expect(readFileSync(join(own, "leases/mill/1/name"), "utf8")).toMatch(/^from=41$/m);
    // A command of the owner's that breaks costs a wait its estimate, not its turn.
    writeFileSync(join(own, "breaks.mjs"), 'process.kill(process.pid, "SIGKILL");\n');
    writeFileSync(kinds, JSON.stringify({ mill: { slots: 2, waitSecs: 0, usual: ["breaks.mjs"] } }));
    const waited = await take("mill");
    expect(waited.slot).toBeNull();
    expect(waited.said).toMatch(/the usual times aren't known: .*ended by SIGKILL/);
    expect(waited.said).toContain("Expected wait: unknown");
    expect((await take("loom")).slot).toBe(1);
    expect((await take("loom", { RISA_LOOM_WAIT: "0" })).slot).toBeNull();
  });

  it("are beaten by the kind's own variables", async () => {
    const extra = { RISA_BEATEN_SLOTS: "2", RISA_BEATEN_WAIT: "0" };
    const held = await holdAll("beaten", ["one", "two"], extra);
    expect(cli(["take", "beaten", "--pid", String(process.pid)], extra).status).toBe(75);
    for (const h of held) h.child.stdin.end();
    await Promise.all(held.map((h) => h.exit));
    expect(existsSync(dir("beaten", 1))).toBe(false);
  });
});

describe("under node_modules", SLOW, () => {
  /** @type {string} */
  let installed;
  beforeAll(() => {
    // Copied, not linked: Node judges a file by its real path.
    const at = join(root, "project/node_modules/risa");
    copyLoops(at, { roots: [], extra: ["lease.sh", "shared/lib.sh", "commands/ts-hook.mjs"] });
    installed = join(at, "loops/lease.sh");
  });

  it("takes and lets go, where Node strips no types itself", async () => {
    // A kind with a command of its owner's too: a Node that Node starts.
    const h = await hold("check", "installed", {}, installed);
    h.child.stdin.end();
    expect(await h.exit).toBe(0);
    expect(h.err).toBe("");
    expect(left("check")).toEqual([]);
  });

  it("runs on the newer Node nvm has when the PATH's is too old for its types", () => {
    const old = join(root, "old-node");
    mkdirSync(old);
    // As Node 20 does: the type-stripping preload fails, and so does the check for types.
    const script = `#!/bin/sh
case "$NODE_OPTIONS" in *ts-hook*) echo "no registerHooks" >&2; exit 1 ;; esac
case "$*" in *node-dir*) echo "${dirname(process.execPath)}" ;; *) exit 86 ;; esac
`;
    writeFileSync(join(old, "node"), script, { mode: 0o755 });
    const PATH = `${old}:${process.env.PATH}`;
    const r = runGroup("bash", [installed, "run", "aged", "--", "echo", "ran"], {
      env: { ...env, PATH },
      encoding: "utf8",
    });
    expect([r.status, r.stdout, r.stderr]).toEqual([0, "ran\n", ""]);
    expect(left("aged")).toEqual([]);
  });
});
