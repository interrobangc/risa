// What `risa machine check` reads of this machine (machine-check.ts judges and prints it): programs, files, the hub
// and each listed project, through ports a test stands in for. Nothing here changes the machine: a program is only
// asked, and no child runs in a project whose pinned release is missing, since the launcher would install it.
import { spawn } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CONFIG_NAME, configIn, loadConfig } from "../config/config.ts";
import { ghRun, lingers } from "../config/host.ts";
import {
  MachineConfigError,
  accountsOf,
  hubUrlOf,
  loadMachineConfig,
  machineConfigPath,
  machineHome,
  tagsOf,
  type Machine,
} from "../config/machine.ts";
import { nodeBin, unitTools, type UnitTool } from "../config/unit-path.ts";
import { digestsNow, maskSecrets, reasonsAll, targetOf, type ReasonId, type Reasons } from "../fleet/door.ts";
import { accountKey, accountsProgram, trySession, type Adapter, type Tried } from "../providers/door.ts";
import { hereHub } from "../store/live-backend.ts";
import { foreignDirs } from "./launch.ts";

type Env = NodeJS.ProcessEnv;
const ROOT = fileURLToPath(new URL("../..", import.meta.url)).replace(/\/$/, "");
/** How long a program asked may take; an autostart status, which asks several, longer. */
export const ASK_MS = 10_000;
const STATUS_MS = 60_000;

/** A program's run: its exit (null: none, it didn't start or was stopped), what it said, and whether its time ran out. */
export type Ran = { code: number | null; out: string; err: string; late: boolean };
export type Run = (
  cmd: string,
  args: string[],
  opts: { env: Env; cwd?: string; limitMs: number },
) => Promise<Ran>;

/** CMD ARGS, asked and no longer waited for past the limit, whatever it left holding its output. */
export const run: Run = (cmd, args, { env, cwd, limitMs }) =>
  new Promise((resolve) => {
    const said = { out: "", err: "" };
    const child = spawn(cmd, args, { env, cwd, stdio: ["ignore", "pipe", "pipe"] });
    const end = (code: number | null, late = false) => {
      clearTimeout(timer);
      child.stdout.destroy();
      child.stderr.destroy();
      resolve({ code, out: said.out.trim(), err: said.err.trim(), late });
    };
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      end(null, true);
    }, limitMs);
    child.stdout.setEncoding("utf8").on("data", (text: string) => (said.out += text));
    child.stderr.setEncoding("utf8").on("data", (text: string) => (said.err += text));
    child.once("error", (e: Error) => {
      said.err += e.message;
      end(null);
    });
    child.once("close", (code: number | null) => end(code));
  });

export type Ports = {
  platform: string;
  run: Run;
  exists: (path: string) => boolean;
  node: () => string | null;
  program: Pick<Adapter, "id" | "label" | "version" | "account">;
  gh: typeof ghRun;
  hub: (op: string, args?: unknown) => Promise<unknown>;
  reasons: (machine: Machine) => Reasons[];
  lingers: () => boolean;
  /** The fleet's projects by the stores of the listed ones; throws when the hub doesn't answer. */
  fleet: (machine: Machine) => string[] | null;
  trial: (main: string) => Promise<Tried>;
};

export type Login = { name: string; loggedIn: boolean | null; line: string };
export type ProjectFacts = Reasons & {
  /** The release it pins; null: none, or not read. */
  release: string | null;
  /** `risa autostart status` there; null: not asked, as something it needs is missing. */
  restart: Ran | null;
};
/** A folder sessions write in, what to add to Spotlight's private list for it, and how many of its files Spotlight finds. */
export type Indexed = { folder: string; add: string; hits: number | null };
export type Facts = {
  platform: string;
  tools: UnitTool[];
  node: string | null;
  label: string;
  /** The agent program's version; null: it isn't there. */
  version: { problem?: string; skipped?: string } | null;
  docker: Ran | null;
  machineCheck: Ran;
  config:
    { at: string | null; state: "ok" | "none" } | { at: string | null; state: "broken"; problems: string[] };
  /** null: not asked, as the program isn't there or the config doesn't load. */
  logins: Login[] | null;
  github: { in: boolean | null } | null;
  hub: { state: "ok" | "none" } | { state: "failed"; why: string } | null;
  offers: string[] | null;
  projects: ProjectFacts[] | null;
  /** The fleet's projects not listed here, or why that can't be told. */
  elsewhere: string[] | { untold: string } | null;
  /** null: not a systemd machine. */
  lingers: boolean | null;
  /** null: not a Mac. TELLS: Spotlight answers here at all, so finding nothing in a folder means something. */
  spotlight: { tells: boolean; folders: Indexed[] } | null;
  trial: Tried | { skipped: string } | null;
};

const message = (e: unknown) => maskSecrets(e instanceof Error ? e.message : String(e));
const real = (path: string) => {
  try {
    return realpathSync(path);
  } catch {
    // fallback: nothing there yet: the path as written
    return path;
  }
};

/** The reasons past which a project's own release can't be asked: none there, or none surely there. */
const UNASKABLE: ReadonlySet<ReasonId> = new Set(["checkout", "repo", "config", "release", "unread"]);

/** The project config of the checkout at MAIN; throws when it doesn't load. */
const configAt = (main: string, env: Env) =>
  loadConfig({ path: configIn(main) ?? join(main, CONFIG_NAME), env }).config;

/** The stores of MACHINE's projects, each once, asked for the fleet's; null with none to ask. */
function fleetNames(machine: Machine, env: Env): string[] | null {
  const stores = new Map<string, NonNullable<ReturnType<typeof targetOf>>["store"]>();
  for (const { path } of machine.repos)
    try {
      const config = configAt(path, env);
      const target = targetOf(config, env);
      if (target) stores.set(config.inbox.repo, target.store);
    } catch {
      // fallback: a project that doesn't load is named by its own reasons; another's store may still answer
    }
  if (!stores.size) return null;
  return [...stores.values()].flatMap((store) => Object.keys(digestsNow({ store, env })));
}

/** The folder the config of the checkout at MAIN names for its sessions (`claude.configDir`), as the launch takes it; null: none. */
function projectFolder(main: string, env: Env): string | null {
  try {
    const dir: unknown = configAt(main, env).claude?.configDir;
    return typeof dir === "string" && (isAbsolute(dir) || dir.startsWith("~/")) ? dir : null;
  } catch {
    // fallback: a project that doesn't load opens no session, and its own reasons say why
    return null;
  }
}

/**
 * The accounts' folders sessions may open on, each real folder once: the listed ones (none: the default), then the
 * repos' own. A project's config names one only where the machine lists no account and its entry pins none (accountChoice).
 */
function accountFolders(machine: Machine, env: Env): { name: string; dir: string | null }[] {
  const listed = accountsOf(machine).map((a) => ({
    name: `${a.name} (${a.dir})`,
    dir: a.dir as string | null,
  }));
  const foldersOf = (path: string, pin: Machine["repos"][number]["claudeConfigDir"]) => {
    if (pin) return typeof pin === "string" ? [pin] : Object.values(pin);
    const own = listed.length ? null : projectFolder(path, env);
    return own ? [own] : [];
  };
  const pinned = machine.repos.flatMap(({ path, claudeConfigDir: c }) =>
    foldersOf(path, c).map((dir) => ({
      name: `${dir}, which ${basename(path)} uses`,
      dir: dir as string | null,
    })),
  );
  const seen = new Set<string>();
  return [...(listed.length ? listed : [{ name: "~/.claude", dir: null }]), ...pinned].filter(({ dir }) => {
    const at = real(accountKey(dir, env) ?? join(env.HOME || homedir(), ".claude"));
    return !seen.has(at) && seen.add(at);
  });
}

/** The environment a command gets in another project's checkout: nothing that names this caller's. */
function projectEnv(env: Env, main: string): Env {
  const out = { ...env };
  for (const name of ["RISA_CONFIG", "RISA_CONFIG_FOUND", "RISA_MAIN", "TRUNK", ...foreignDirs(env, main)])
    delete out[name];
  return out;
}

/** What to add to Spotlight's private list for the checkout at MAIN: the folder ALL the checkouts share, unless the home is in it. */
export function sharedFolder(main: string, all: string[], home: string): string {
  let at = dirname(main);
  while (!all.every((m) => m.startsWith(`${at}/`)) && at !== dirname(at)) at = dirname(at);
  return `${home}/`.startsWith(at === "/" ? at : `${at}/`) ? main : at;
}

/** Whether Spotlight finds files in the folders sessions fill, and in one everybody has: with none there it can't tell. */
async function spotlightOf(
  mains: string[],
  env: Env,
  { run: ask, exists }: Ports,
): Promise<Facts["spotlight"]> {
  const home = env.HOME || homedir();
  const containers = ["Library/Group Containers/group.com.docker", "Library/Containers/com.docker.docker"];
  // Risa's logs are in its own folder, and its temp folders, unless RISA_TMP_ROOT moves those.
  const moved = env.RISA_TMP_ROOT ? [env.RISA_TMP_ROOT] : [];
  const own = [...containers.map((d) => join(home, d)), machineHome(env), ...moved];
  const folders = [
    ...mains.map((folder) => ({ folder, add: sharedFolder(folder, mains, home) })),
    ...own.map((folder) => ({ folder, add: folder })),
  ].filter(({ folder }) => exists(folder));
  const count = async (folder: string) => {
    const args = ["-count", "-onlyin", folder, 'kMDItemFSName == "*"'];
    const { code, out } = await ask("mdfind", args, { env, limitMs: ASK_MS });
    return code === 0 && /^\d+$/.test(out) ? Number(out) : null;
  };
  const [control, ...hits] = await Promise.all(["/Applications", ...folders.map((f) => f.folder)].map(count));
  return { tells: Boolean(control), folders: folders.map((f, i) => ({ ...f, hits: hits[i] ?? null })) };
}

/** The machine config, or why there is none to read. */
function configOf(env: Env): { config: Facts["config"]; machine: Machine | null } {
  const at = machineConfigPath(env);
  try {
    const machine = loadMachineConfig({ env });
    return { config: { at, state: machine ? "ok" : "none" }, machine };
  } catch (e) {
    if (!(e instanceof MachineConfigError)) throw e;
    return { config: { at, state: "broken", problems: e.problems.map(maskSecrets) }, machine: null };
  }
}

async function hubOf(machine: Machine, env: Env, hub: Ports["hub"]): Promise<Facts["hub"]> {
  if (!hubUrlOf(machine, env)) return { state: "none" };
  try {
    await hub("keys.get", { machines: [] });
    return { state: "ok" };
  } catch (e) {
    return { state: "failed", why: message(e) };
  }
}

/** The fleet's projects that MACHINE doesn't list, by PROJECTS' names here; or why that can't be told. */
function elsewhereOf(
  machine: Machine,
  projects: Reasons[] | null,
  hub: Facts["hub"],
  fleet: Ports["fleet"],
): Facts["elsewhere"] {
  if (!projects) return { untold: "git isn't here" };
  if (!projects.length) return { untold: "no project is listed here to ask by" };
  if (hub?.state !== "ok") return { untold: "the hub didn't answer" };
  try {
    const names = fleet(machine);
    if (!names) return { untold: "no listed project names the fleet's store" };
    const here = new Set(projects.flatMap((p) => [p.project, basename(p.main)]));
    return [...new Set(names)].filter((name) => !here.has(name)).sort();
  } catch (e) {
    return { untold: message(e) };
  }
}

/** MACHINE's projects, each with its reasons, its release and what its own release says of its start after a restart. */
async function projectsOf(machine: Machine, env: Env, { reasons, run: ask }: Ports): Promise<ProjectFacts[]> {
  return Promise.all(
    reasons(machine).map(async (p) => {
      if (p.reasons.some((r) => r.id !== "release" && UNASKABLE.has(r.id)))
        return { ...p, release: null, restart: null };
      const release: string | null = configAt(p.main, env).risaVersion ?? null;
      if (p.reasons.some((r) => r.id === "release")) return { ...p, release, restart: null };
      const opts = { env: projectEnv(env, p.main), cwd: p.main, limitMs: STATUS_MS };
      return { ...p, release, restart: await ask(join(ROOT, "bin/risa"), ["autostart", "status"], opts) };
    }),
  );
}

/** One real session in the first project with work on, else the first; or why none was tried. */
async function trialOf(f: Omit<Facts, "trial">, trial: Ports["trial"]): Promise<Facts["trial"]> {
  if (!f.version) return { skipped: `${f.label} isn't here` };
  if (f.version.problem) return { skipped: f.version.problem };
  if (!f.logins?.some((l) => l.loggedIn)) return { skipped: "no account is logged in" };
  const there = f.projects?.filter((p) => !p.reasons.some((r) => r.id === "checkout")) ?? [];
  const at = there.find((p) => !p.reasons.some((r) => r.id === "switch")) ?? there[0];
  return at ? trial(at.main) : { skipped: "no project is listed here to open it in" };
}

/** What the check judges, read now; TRIAL: a real session is opened too, last. */
export async function gather(
  { env = process.env, trial = false }: { env?: Env; trial?: boolean } = {},
  given: Partial<Ports> = {},
): Promise<Facts> {
  const ports: Ports = {
    platform: process.platform,
    run,
    exists: existsSync,
    node: () => nodeBin(env),
    program: accountsProgram(),
    gh: ghRun,
    hub: hereHub(env),
    reasons: (machine) => reasonsAll({ env, machine }),
    lingers: () => lingers(),
    fleet: (machine) => fleetNames(machine, env),
    trial: (main) => trySession({ main, env }),
    ...given,
  };
  const { platform, program } = ports;
  const tools = unitTools(env.PATH ?? "", env);
  const fileOf = (name: string) => tools.find((t) => t.name === name)?.file ?? null;
  const { config, machine } = configOf(env);
  const mains = machine?.repos.map((r) => r.path) ?? [];
  const asked = { env, limitMs: ASK_MS };
  // Side by side, before the readers below, which hold this process while they read.
  const [docker, machineCheck, spotlight] = await Promise.all([
    fileOf("docker") ? ports.run("docker", ["info", "--format", "{{.ServerVersion}}"], asked) : null,
    ports.run(process.execPath, [join(ROOT, "loops/machine.mjs"), "check"], asked),
    platform === "darwin" ? spotlightOf(mains, env, ports) : null,
  ]);
  const version = fileOf(program.id) ? program.version(env) : null;
  const login = ({ name, dir }: { name: string; dir: string | null }): Login => ({
    name,
    loggedIn: program.account.login(dir, { env }).loggedIn,
    line: program.account.loginLine(dir, env),
  });
  const gh = fileOf("gh") ? ports.gh(["auth", "status"], { timeout: ASK_MS }) : null;
  const hub = machine && (await hubOf(machine, env, ports.hub));
  const projects = machine && (fileOf("git") ? await projectsOf(machine, env, ports) : null);
  const facts = {
    platform,
    tools,
    node: ports.node(),
    label: program.label,
    version,
    docker,
    machineCheck,
    config,
    logins: version && machine ? accountFolders(machine, env).map(login) : null,
    github: gh && { in: gh.code === 0 ? true : /ETIMEDOUT/.test(gh.err) ? null : false },
    hub,
    offers: machine && tagsOf(machine, env),
    projects,
    elsewhere: machine && elsewhereOf(machine, projects, hub, ports.fleet),
    lingers: platform === "linux" ? ports.lingers() : null,
    spotlight,
  };
  return { ...facts, trial: trial ? await trialOf(facts, ports.trial) : null };
}
