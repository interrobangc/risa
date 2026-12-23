// The migrate's real run (fleet-workspace slice 4): a temp home with two fictional
// checkouts (acme at src/acme-co, acme-console beside it), each with its stay-down mark, a
// machine config and services file naming them, a Claude home with their history and
// trust, and the watchdog's autostart job on a stub launchctl in a temp LaunchAgents
// folder (fleet/autostart-launchd.test.mjs's fixture). The command runs in-process (`main`) with
// blockers' machine-wide readers quiet, since this machine's own landings and watchdog
// runs would refuse it; one run goes through bin/risa as a child.
import { SESSION_STATE } from "../sessions/facts-paths.ts";
import { renameTranscripts } from "../landing/run-log.ts";
import { runLogIn } from "../shared/run-log-path.ts";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { jobMainOf, jobLabel, plist } from "./autostart.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { adapterFor } from "../providers/door.ts";
import { projectFolder } from "../test-support/transcripts.ts";
import { loadMachineConfig } from "../config/machine.ts";
import { processTable } from "../shared/processes.ts";
import { toolChildEnv } from "../test-support/test-env.mjs";
import { runGroup, spawnGroup, testTempDir } from "../test-support/test-temp.mjs";
import { lockHolder, pathsOf } from "../dispatch/lock-holder.ts";
import { stayDownMark } from "../dispatch/marks.ts";
import { FLEET_DOC_MARKER, main } from "./workspace.ts";
import { autostartState, journalPath, migratePlan } from "./workspace-steps.ts";

/** The run log's rename, as landing's front hands it in. */
const renameInRunLog = (loops, moved) => renameTranscripts(runLogIn({}, loops), moved);

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const OWN_LOOPS = join(ROOT, "loops");

const write = (/** @type {string} */ file, /** @type {unknown} */ value) => {
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, typeof value === "string" ? value : `${JSON.stringify(value, null, 2)}\n`);
};
const json = (/** @type {string} */ p) => JSON.parse(readFileSync(p, "utf8"));

/** A git checkout at DIR with a config named NAME and its stay-down mark. */
function checkout(/** @type {string} */ dir, /** @type {string} */ name) {
  mkdirSync(join(dir, ".loops"), { recursive: true });
  expect(runGroup("git", ["init", "-q", dir], { limit: 30 }).status).toBe(0);
  write(join(dir, "risa.json"), { ...json(FIXTURE_CONFIG), name });
  write(join(dir, ".loops", ".stay-down.json"), { at: "2026-01-01T00:00:00Z" });
  return dir;
}

/**
 * The temp home. JOB: the autostart job's main (`acme`, `elsewhere`, or none), loaded;
 * TOOL: the loops/ folder it runs (default this repo's); THERE: both already in the fleet folder.
 */
function home(
  /** @type {{ job?: "acme" | "elsewhere" | null, tool?: (h: string) => string, there?: boolean }} */ {
    job = null,
    tool,
    there = false,
  } = {},
) {
  const h = realpathSync(testTempDir("workspace-run-"));
  const root = join(h, "git", "risa-fleet");
  const acme = checkout(there ? join(root, "acme") : join(h, "src", "acme-co"), "acme");
  const other = checkout(there ? join(root, "acme-console") : join(h, "src", "acme-console"), "acme-console");
  const machineFile = join(h, ".risa", "machine.json");
  write(machineFile, { repos: [acme, other].map((path) => ({ path, work: true })), lanes: 2 });
  const servicesFile = join(h, ".risa", "services.json");
  write(servicesFile, { version: 1, repos: [{ path: acme, services: { web: { run: "serve" } } }] });
  // Claude: history and trust for acme in the default home, and in a pinned home.
  const pinned = join(h, ".claude-pinned");
  for (const dir of [join(h, ".claude"), pinned])
    write(join(dir, "projects", projectFolder(acme), "s1.jsonl"), '{"type":"user"}\n');
  write(join(h, ".claude.json"), {
    projects: { [acme]: { hasTrustDialogAccepted: true } },
    userID: "fixture",
  });
  write(join(h, ".claude", "CLAUDE.md"), `My notes: the code is in ${acme} (main).\n`);
  const transcript = join(h, ".claude", "projects", projectFolder(acme), "s1.jsonl");
  write(
    join(acme, ".loops", ".run-log.jsonl"),
    `${JSON.stringify({ kind: "session-claude", sessionKind: "backlog", name: "backlog", id: "s1", transcript })}\n`,
  );
  // The autostart job, on a stub launchctl: it logs each call; `print` answers while loaded.
  const agents = join(h, "LaunchAgents");
  const loaded = join(h, "loaded");
  const calls = join(h, "launchctl.log");
  const launchctl = join(h, "sbin", "launchctl");
  write(
    launchctl,
    `#!/bin/sh
echo "$*" >> "${calls}"
case $1 in
  bootstrap) [ -f "$3" ] || exit 5; touch "${loaded}" ;;
  bootout) [ -f "${loaded}" ] || exit 3; rm -f "${loaded}" ;;
  print) [ -f "${loaded}" ] ;;
esac
`,
  );
  chmodSync(launchctl, 0o755);
  const jobFile = join(agents, `${jobLabel()}.plist`);
  if (job) {
    const jobMain = job === "acme" ? acme : join(h, "elsewhere");
    mkdirSync(jobMain, { recursive: true });
    write(jobFile, plist({ main: jobMain, path: "/usr/bin:/bin", tool: tool ? tool(h) : OWN_LOOPS }));
    writeFileSync(loaded, "");
  }
  // The install also starts the dispatcher service: a pnpm that does nothing stands in for `pnpm prd dispatch --restart`.
  const pnpm = join(h, "stubs", "pnpm");
  write(pnpm, "#!/bin/sh\nexit 0\n");
  chmodSync(pnpm, 0o755);
  /** @type {Record<string, string | undefined>} */
  const env = toolChildEnv({
    HOME: h,
    PATH: `${join(h, "stubs")}:${process.env.PATH}`,
    RISA_SERVICES_DIR: join(h, "services"),
    RISA_MACHINE_CONFIG: machineFile,
    RISA_SERVICES_CONFIG: servicesFile,
    RISA_CLAUDE_CONFIG_DIR: pinned,
    RISA_CLAUDE_BIN: `claude-run-none-${process.pid}`,
    RISA_LEASE_ROOT: join(h, "no-leases"),
    RISA_HOST_AUTOSTART: "launchd",
    RISA_HOST_TABS: "iterm",
    RISA_ITERM_APP: join(h, "iTerm.app"),
    RISA_LAUNCH_AGENTS_DIR: agents,
    RISA_LAUNCHCTL: launchctl,
    RISA_NODE_BIN: process.execPath,
  });
  /** @type {string[]} */
  const lines = [];
  /** blockers' machine-wide readers, quiet; OVER replaces any. */
  const quiet = {
    table: () => new Map(),
    cwdOf: () => null,
    busy: () => null,
    stayDown: stayDownMark,
    dispatcher: (/** @type {string} */ dir) => {
      const pid = lockHolder(pathsOf(dir).lock);
      return pid ? { pid, stop: "risa dispatch --stop" } : null;
    },
    services: () => [],
  };
  const migrate = (
    /** @type {Record<string, string | undefined>} */ extra = {},
    /** @type {Record<string, unknown>} */ over = {},
  ) => {
    lines.length = 0;
    return main(["migrate"], {
      env: { ...env, ...extra },
      out: (s) => lines.push(s),
      err: (s) => lines.push(s),
      readers: { ...quiet, ...over },
      sessionState: SESSION_STATE,
      renameInRunLog,
    });
  };
  const to = { acme: join(root, "acme"), console: join(root, "acme-console") };
  const isLoaded = () => existsSync(loaded);
  const jobMain = () => (existsSync(jobFile) ? jobMainOf("launchd", readFileSync(jobFile, "utf8")) : null);
  const launchctlCalls = () =>
    existsSync(calls) ? readFileSync(calls, "utf8").split("\n").filter(Boolean) : [];
  return {
    h,
    root,
    acme,
    console: other,
    to,
    pinned,
    machineFile,
    jobFile,
    env,
    lines,
    migrate,
    isLoaded,
    jobMain,
    launchctlCalls,
  };
}

describe("risa workspace migrate", () => {
  it("stops on a config that doesn't load, never planning the move without the loaded autostart job", () => {
    const f = home({ job: "acme" });
    const bad = join(f.h, "bad.json");
    write(bad, { name: "acme", ovenColour: "blue" });
    const front = join(OWN_LOOPS, "landing", "workspace.ts");
    const run = (/** @type {Record<string, string>} */ extra) =>
      runGroup(process.execPath, [front, "migrate", "--dry-run"], {
        cwd: f.h,
        env: { ...f.env, ...extra },
        encoding: "utf8",
        limit: 60,
      });
    const r = run({ RISA_CONFIG: bad });
    expect(r.status, String(r.stdout)).toBe(1);
    expect(String(r.stderr)).toContain("ovenColour");
    expect(String(r.stdout)).not.toContain(f.to.acme);
    expect(String(run({}).stdout)).toContain("autostart job");
  });

  it("moves both projects, rewrites the configs and Claude's folders, writes the CLAUDE.md and drops the journal", () => {
    const f = home();
    const userDoc = readFileSync(join(f.h, ".claude", "CLAUDE.md"), "utf8");
    expect(f.migrate(), f.lines.join("\n")).toBe(0);
    expect(existsSync(f.acme)).toBe(false);
    expect(existsSync(f.console)).toBe(false);
    expect(existsSync(join(f.to.acme, "risa.json"))).toBe(true);
    expect(json(f.machineFile)).toEqual({
      repos: [
        { path: f.to.acme, work: true },
        { path: f.to.console, work: true },
      ],
      lanes: 2,
    });
    expect(json(join(f.h, ".risa", "services.json")).repos[0].path).toBe(f.to.acme);
    // Claude's history in both homes (the one RISA_CLAUDE_CONFIG_DIR names too), and the trust key.
    for (const dir of [join(f.h, ".claude"), f.pinned]) {
      expect(adapterFor("claude").wrote.has(join(dir, "projects"), f.to.acme)).toBe(true);
      expect(adapterFor("claude").wrote.has(join(dir, "projects"), f.acme)).toBe(false);
    }
    expect(
      adapterFor("claude").account.trusts(f.to.acme, { RISA_CLAUDE_CONFIG: join(f.h, ".claude.json") }),
    ).toBe(true);
    // The standing session's transcript in the run log names the renamed entry.
    const event = json(join(f.to.acme, ".loops", ".run-log.jsonl"));
    expect(event.transcript).toBe(join(f.h, ".claude", "projects", projectFolder(f.to.acme), "s1.jsonl"));
    expect(existsSync(event.transcript)).toBe(true);
    const doc = readFileSync(join(f.root, "CLAUDE.md"), "utf8");
    expect(doc.split("\n")[0]).toBe(FLEET_DOC_MARKER);
    expect(doc).toContain("acme/");
    expect(doc).toContain("acme-console/");
    expect(existsSync(journalPath(f.env))).toBe(false);
    // What is left: recover in each, the service's restart, the user's own file, unchanged.
    expect(f.lines).toContain(`  cd ${f.to.acme} && risa recover`);
    expect(f.lines).toContain(`  cd ${f.to.console} && risa recover`);
    expect(f.lines).toContain(`  cd ${f.to.acme} && risa service restart web`);
    const userFile = join(f.h, ".claude", "CLAUDE.md");
    expect(f.lines.some((l) => l.includes(userFile) && /yours to edit/.test(l))).toBe(true);
    expect(readFileSync(userFile, "utf8")).toBe(userDoc);
    // No job before, none after.
    expect(existsSync(f.jobFile)).toBe(false);
    expect(f.launchctlCalls()).toEqual([]);
  });

  it("unloads a moved project's job before the first move and installs it for the new path at the end", () => {
    const f = home({ job: "acme" });
    expect(f.migrate({ RISA_WORKSPACE_STOP_AFTER: "unload" })).toBe(3);
    expect(f.isLoaded()).toBe(false);
    expect(existsSync(f.acme)).toBe(true);
    expect(existsSync(journalPath(f.env))).toBe(true);
    expect(f.migrate(), f.lines.join("\n")).toBe(0);
    expect(f.jobMain()).toBe(f.to.acme);
    expect(f.isLoaded()).toBe(true);
    expect(existsSync(journalPath(f.env))).toBe(false);

    // A job for a project that didn't move: loaded again, its file unchanged.
    const g = home({ job: "elsewhere" });
    const before = readFileSync(g.jobFile, "utf8");
    expect(g.migrate(), g.lines.join("\n")).toBe(0);
    expect(readFileSync(g.jobFile, "utf8")).toBe(before);
    expect(g.isLoaded()).toBe(true);
    const verbs = g.launchctlCalls().map((c) => c.split(" ")[0]);
    expect(verbs.indexOf("bootout")).toBeGreaterThan(-1);
    expect(verbs.at(-1)).toBe("bootstrap");
  });

  it("refuses with each reason and its command, changing nothing: a live Claude, no stay-down mark, a dispatcher, a plan problem", async () => {
    const stub = (/** @type {ReturnType<typeof home>} */ f) => {
      const name = `claude-run-${process.pid}`;
      const bin = join(f.h, "bin", name);
      write(bin, "#!/bin/bash\nsleep 60\n");
      chmodSync(bin, 0o755);
      mkdirSync(join(f.h, "elsewhere"), { recursive: true });
      const child = spawnGroup(bin, [], { cwd: join(f.h, "elsewhere"), stdio: "ignore", limit: 60 });
      return { name, child };
    };
    /** @type {[string, (f: ReturnType<typeof home>) => Promise<() => number>, RegExp][]} */
    const cases = [
      [
        "a live Claude",
        async (f) => {
          const { name, child } = stub(f);
          const pid = /** @type {number} */ (child.pid);
          for (let i = 0; i < 100 && !processTable().has(pid); i++)
            await new Promise((r) => setTimeout(r, 50));
          return () => {
            try {
              return f.migrate(
                { RISA_CLAUDE_BIN: join(f.h, "bin", name) },
                { table: processTable, cwdOf: undefined },
              );
            } finally {
              child.stopGroup();
            }
          };
        },
        new RegExp(`a Claude process runs .*kill \\d+`),
      ],
      [
        "no stay-down mark",
        async (f) => {
          rmSync(join(f.console, ".loops", ".stay-down.json"));
          return () => f.migrate();
        },
        /acme-console has no stay-down mark .*risa down --stay/,
      ],
      [
        "a dispatcher",
        async (f) => {
          writeFileSync(join(f.acme, ".loops", ".dispatch.lock"), `${process.pid}\n`);
          return () => f.migrate();
        },
        /acme's dispatcher runs .*risa dispatch --stop/,
      ],
      [
        "a plan problem",
        async (f) => {
          mkdirSync(f.to.acme, { recursive: true });
          return () => f.migrate();
        },
        /exists while .* move it aside, or remove it/,
      ],
    ];
    for (const [what, arrange, reason] of cases) {
      const f = home({ job: "acme" });
      const run = await arrange(f);
      expect(run(), what).toBe(1);
      expect(
        f.lines.some((l) => reason.test(l)),
        `${what}: ${f.lines.join("\n")}`,
      ).toBe(true);
      expect(existsSync(journalPath(f.env)), what).toBe(false);
      expect(f.isLoaded(), what).toBe(true);
      expect(
        f.launchctlCalls().some((c) => c.startsWith("bootout")),
        what,
      ).toBe(false);
      expect(existsSync(f.acme) && existsSync(f.console), what).toBe(true);
    }
  });

  it("refuses through bin/risa too, as a child, with no journal and the job loaded", () => {
    const f = home({ job: "acme" });
    rmSync(join(f.acme, ".loops", ".stay-down.json"));
    const env = {
      ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("RISA_"))),
      ...f.env,
    };
    const r = runGroup(join(ROOT, "bin", "risa"), ["workspace", "migrate"], {
      cwd: f.h,
      env,
      encoding: "utf8",
      limit: 60,
    });
    expect(r.status, String(r.stderr)).toBe(1);
    expect(String(r.stderr)).toContain(`cd ${f.acme} && risa down --stay`);
    expect(existsSync(journalPath(f.env))).toBe(false);
    expect(f.isLoaded()).toBe(true);
    expect(existsSync(f.acme)).toBe(true);
  });

  it("refuses a second run after a stop past the move while a dispatcher holds its lock under the new path", () => {
    const f = home();
    expect(f.migrate({ RISA_WORKSPACE_STOP_AFTER: "move:acme-console" })).toBe(3);
    writeFileSync(join(f.to.acme, ".loops", ".dispatch.lock"), `${process.pid}\n`);
    expect(f.migrate()).toBe(1);
    expect(f.lines.some((l) => l.includes(`cd ${f.to.acme} && risa dispatch --stop`))).toBe(true);
    expect(existsSync(journalPath(f.env))).toBe(true);
  });

  it("refuses before any step when the job's tool folder is inside a project to move", () => {
    const f = home({ job: "acme", tool: (h) => join(h, "src", "acme-co", "loops") });
    expect(f.migrate()).toBe(1);
    expect(f.lines.some((l) => l.includes("autostart job") && l.includes("risa install"))).toBe(true);
    expect(f.isLoaded()).toBe(true);
    expect(existsSync(journalPath(f.env))).toBe(false);
    expect(existsSync(f.acme)).toBe(true);
  });

  // A stop after each step but the last, then a second run: one case per step, since each
  // pair of runs installs the job again through a node child (RISA-4436). The plan's steps,
  // the temp home dropped from the Claude ones; the first case holds the list to the plan's.
  const STEPS = [
    "unload",
    "move:acme",
    "move:acme-console",
    "worktrees:acme",
    "worktrees:acme-console",
    "state:acme",
    "state:acme-console",
    "config:machine",
    "config:services",
    "claude:acme:.claude",
    "claude:acme-console:.claude",
    "claude:acme:.claude-pinned",
    "claude:acme-console:.claude-pinned",
    "autostart",
    "doc",
  ];
  /** The plan's step ids for F, each with its label in STEPS. */
  const steps = (/** @type {ReturnType<typeof home>} */ f) =>
    migratePlan({
      machine: loadMachineConfig({ env: f.env }),
      env: f.env,
      autostart: () => autostartState(f.env),
    }).steps.map((s) => ({ id: s.id, label: s.id.replace(`${f.h}/`, "") }));

  it("stops after each step in the list below, in the plan's order", () => {
    expect(steps(home({ job: "acme" })).map((s) => s.label)).toEqual(STEPS);
  });

  it.each(STEPS.slice(0, -1))(
    "finishes on a second run after a stop after %s, the job loaded for the new path at the end",
    (label) => {
      const f = home({ job: "acme" });
      const id = /** @type {string} */ (steps(f).find((s) => s.label === label)?.id);
      expect(f.migrate({ RISA_WORKSPACE_STOP_AFTER: id }), id).toBe(3);
      expect(f.migrate(), `${id}: ${f.lines.join("\n")}`).toBe(0);
      expect(existsSync(f.acme) || existsSync(f.console)).toBe(false);
      expect(json(f.machineFile).repos.map((/** @type {any} */ r) => r.path)).toEqual([
        f.to.acme,
        f.to.console,
      ]);
      expect(adapterFor("claude").wrote.has(join(f.h, ".claude", "projects"), f.to.acme)).toBe(true);
      expect(f.jobMain()).toBe(f.to.acme);
      expect(f.isLoaded()).toBe(true);
      expect(existsSync(join(f.root, "CLAUDE.md"))).toBe(true);
      expect(existsSync(journalPath(f.env))).toBe(false);
    },
  );

  it("with everything in the fleet folder says so, writes only the CLAUDE.md and exits 0", () => {
    const f = home({ there: true });
    const snapshot = () => {
      /** @type {string[]} */
      const out = [];
      const walk = (/** @type {string} */ d) => {
        for (const n of readdirSync(d).sort()) {
          const p = join(d, n);
          if (statSync(p).isDirectory()) walk(p);
          else out.push(`${p} ${readFileSync(p, "base64")}`);
        }
      };
      walk(f.h);
      return out;
    };
    const before = snapshot();
    expect(f.migrate()).toBe(0);
    expect(f.lines.some((l) => /nothing to move/i.test(l))).toBe(true);
    const doc = join(f.root, "CLAUDE.md");
    expect(snapshot().filter((l) => !l.startsWith(`${doc} `))).toEqual(before);
    expect(readFileSync(doc, "utf8").split("\n")[0]).toBe(FLEET_DOC_MARKER);
  });

  it("puts history and trust at the fleet folder's real path when the folder is a link", () => {
    const f = home();
    const real = join(f.h, "real-fleet");
    mkdirSync(real);
    symlinkSync(real, join(f.h, "fleet-link"));
    expect(f.migrate({ RISA_WORKSPACE: join(f.h, "fleet-link") }), f.lines.join("\n")).toBe(0);
    expect(adapterFor("claude").wrote.has(join(f.h, ".claude", "projects"), join(real, "acme"))).toBe(true);
    expect(
      adapterFor("claude").account.trusts(join(real, "acme"), {
        RISA_CLAUDE_CONFIG: join(f.h, ".claude.json"),
      }),
    ).toBe(true);
  });
});
