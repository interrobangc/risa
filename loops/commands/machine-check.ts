// `risa machine check [--try]` (RISA-6341): whether this machine is ready for work. machine-facts.ts reads it; here
// what was read is judged (`judge`, pure) and printed. It changes nothing: each gap names the line that fixes it
// (`--try` alone starts something, and has the project's checkout trusted for Claude, as any start does).
// "ready" is a promise, so what can't be told counts against it too, in words of its own; what the user may well
// want so (work switched off, a project not here) is a note and doesn't.
import { LINGER_LINE, shWord } from "../config/host.ts";
import { needWords } from "../config/machine-needs.ts";
import { gather, type Facts, type Ports, type ProjectFacts, type Ran } from "./machine-facts.ts";

export type State = "ok" | "missing" | "unknown" | "note";
/** One thing the check says: ABOUT its heading, WORDS what is so, FIX the line that mends it, for what isn't ok. */
export type Finding = { about: string; state: State; words: string; fix?: string; lines?: string[] };

/** What a part of the judging adds its findings with. */
type Say = (state: State, words: string, fix?: string, lines?: string[]) => void;

const INSTALL: Record<string, { mac?: string; else: string }> = {
  docker: {
    mac: "brew install --cask docker",
    else: "install Docker Engine: https://docs.docker.com/engine/install",
  },
  gh: { mac: "brew install gh", else: "install GitHub's CLI: https://cli.github.com" },
  git: { mac: "xcode-select --install", else: "install git with this system's package manager" },
  pnpm: { else: "npm install -g pnpm" },
  claude: { else: "curl -fsSL https://claude.ai/install.sh | bash" },
};
const installLine = (name: string, platform: string) => {
  const line = INSTALL[name];
  return (platform === "darwin" && line?.mac) || line?.else || `install ${name}, so that this shell finds it`;
};

const lastLine = (ran: Ran) => (ran.err || ran.out).split("\n").at(-1) ?? "";

function programs(f: Facts, say: Say) {
  for (const { name, file, needed } of f.tools)
    if (file) say("ok", `${name}: ${file}`);
    else if (needed) say("missing", `${name} isn't on this shell's PATH`, installLine(name, f.platform));
    else say("note", `${name} isn't here: only if you use it`);
  if (f.node) say("ok", `Node 24: ${f.node}`);
  else say("missing", "no Node 24 here", "nvm install 24");
  if (f.version?.problem) say("missing", f.version.problem, "claude update");
  else if (f.version?.skipped) say("unknown", `${f.label}'s version can't be told: ${f.version.skipped}`);
  else if (f.version) say("ok", `${f.label} is new enough`);
  docker(f, say);
}

function docker({ docker: ran, platform }: Facts, say: Say) {
  if (!ran) return;
  const start = platform === "darwin" ? "open -a Docker" : "sudo systemctl enable --now docker";
  if (ran.late)
    return say("unknown", "whether Docker runs can't be told: it doesn't answer", `restart it: ${start}`);
  if (ran.code === 0 && ran.out) return say("ok", `Docker is running (${ran.out})`);
  const refused = /permission denied/i.test(ran.err);
  say(
    "missing",
    refused ? "Docker runs, but this user may not use it" : `Docker isn't running: ${lastLine(ran)}`,
    refused ? "sudo usermod -aG docker $USER, then log out and in" : start,
  );
}

function machineConfig(f: Facts, say: Say) {
  const { config, machineCheck: ran } = f;
  const at = config.at ?? "the path RISA_MACHINE_CONFIG names (it is set empty)";
  if (config.state === "none")
    say("missing", `no machine config at ${at}`, `write it: README, "The machine config"`);
  if (config.state === "broken") for (const p of config.problems) say("missing", p, `mend it in ${at}`);
  // Without a config that loads the run repeats those problems; only its word on git is news.
  const gitLine = (line: string) => line.startsWith("git: ");
  const lines = ran.err.split("\n").filter((l) => l && (config.state === "ok" || gitLine(l)));
  const gitHere = f.tools.some((t) => t.name === "git" && t.file);
  for (const line of lines)
    if (!gitLine(line))
      say("missing", line, `mend it in ${at}, or an account's links: risa account setup <name>`);
    else if (gitHere) say("missing", line, installLine("git", f.platform));
  if (config.state !== "ok") return;
  if (ran.code === 0) say("ok", `${at} loads, its models and accounts with it`);
  else if (!lines.length)
    say(
      "unknown",
      `the machine check ${ran.late ? "didn't answer" : "failed without a word"}`,
      "risa machine check",
    );
}

function logins(f: Facts, say: Say) {
  for (const { name, loggedIn, line } of f.logins ?? [])
    if (loggedIn) say("ok", `${f.label} is signed in on ${name}`);
    else if (loggedIn === false) say("missing", `${f.label} isn't signed in on ${name}`, line);
    else say("unknown", `whether ${f.label} is signed in on ${name} can't be told`, line);
  if (!f.logins && f.config.state === "ok")
    say("unknown", `${f.label}'s logins can't be told until it is installed`);
  if (f.github?.in) say("ok", "GitHub is signed in");
  else if (f.github?.in === false) say("missing", "GitHub isn't signed in", "gh auth login");
  else if (f.github)
    say("unknown", "whether GitHub is signed in can't be told: gh doesn't answer", "gh auth status");
}

function hub({ hub: h, config }: Facts, say: Say) {
  if (h?.state === "ok") say("ok", "the hub answers");
  if (h?.state === "none")
    say(
      "missing",
      "no hub is configured, and a start needs it",
      `add "hub": { "url": "postgres://…" } to ${config.at}`,
    );
  if (h?.state === "failed")
    say(
      "missing",
      `the hub can't be reached: ${h.why}`,
      `check the network (Tailscale) and "hub" in ${config.at}`,
    );
}

/** What is so of a project that can be read, in one line. */
function projectLine({ project, main, release, reasons }: ProjectFacts): string {
  const off = reasons.some((r) => r.id === "switch");
  return `${project} (${main}): release ${release ?? "the one installed here"}, work ${off ? "off" : "on"}`;
}

function projects(f: Facts, say: Say) {
  if (f.config.state !== "ok") return;
  if (!f.projects) return say("unknown", "the projects can't be read until git is installed");
  if (!f.projects.length)
    say("missing", "no project is listed, so nothing could run here", `add one to "repos" in ${f.config.at}`);
  for (const p of f.projects) {
    if (p.reasons.every((r) => r.soft)) say("ok", projectLine(p));
    for (const { id, why, soft, fix } of p.reasons)
      say(soft ? "note" : id === "unread" ? "unknown" : "missing", `${p.project}: ${why}`, fix);
  }
  const { elsewhere } = f;
  if (!elsewhere) return;
  if ("untold" in elsewhere)
    say("note", `which of the fleet's projects aren't here can't be told: ${elsewhere.untold}`);
  else if (elsewhere.length) say("note", `the fleet's projects not on this machine: ${elsewhere.join(", ")}`);
}

function restart(f: Facts, say: Say) {
  for (const { project, main, restart: ran } of f.projects ?? []) {
    const ask = `cd ${shWord(main)} && risa autostart`;
    if (!ran) say("unknown", `${project}: can't be told until what is missing for it above is there`);
    else if (ran.code === 0) say("ok", `${project} starts again after a restart`);
    else if (ran.code === 1) {
      const lines = `${ran.out}\n${ran.err}`.split("\n").filter(Boolean);
      say("missing", `${project} doesn't start again after a restart:`, `${ask} install`, lines);
    } else {
      const why = ran.late ? "no answer" : lastLine(ran) || `exit ${ran.code}`;
      say("unknown", `${project}: can't be told (${why})`, `${ask} status`);
    }
  }
  if (f.lingers) say("ok", "this user's jobs start at boot");
  if (f.lingers === false)
    say("missing", "this user's jobs start only once you log in, and stop when you log out", LINGER_LINE);
  if (f.platform === "darwin")
    say("note", "on a Mac, Risa starts again only once you log in after a restart");
}

function spotlight({ spotlight: s }: Facts, say: Say) {
  if (!s) return;
  const by = "System Settings, Spotlight, Search Privacy";
  const unsure: string[] = [];
  for (const { folder, add, hits } of s.folders)
    if (hits)
      say("missing", `Spotlight indexes ${folder}, where sessions change many files`, `${by}: add ${add}`);
    else if (!s.tells) unsure.push(add);
    else if (hits === 0) say("ok", `Spotlight leaves ${folder} alone`);
    else
      say(
        "unknown",
        `whether Spotlight indexes ${folder} can't be told: it doesn't answer`,
        `${by}: look for ${add}`,
      );
  if (unsure.length)
    say(
      "note",
      `Spotlight can't be asked from this shell: look in ${by} for ${[...new Set(unsure)].join(", ")}`,
    );
}

function offers({ offers: tags, config }: Facts, say: Say) {
  if (!tags) return;
  const how = `"tags" in ${config.at}: "iphone" or "local-ai" adds one, "-ios-build" takes one off`;
  say("note", `it offers: ${tags.map(needWords).join(", ") || "nothing special"}`, how);
}

function trial({ trial: t }: Facts, say: Say) {
  if (!t)
    return say("note", "whether a background session works here isn't tried", "risa machine check --try");
  if ("skipped" in t)
    return say("unknown", `no session was tried: ${t.skipped}`, "mend that, then try again");
  if ("said" in t) say("missing", `a background session didn't work: ${t.said}`, "mend that, then try again");
  else {
    say("ok", "a background session started, answered and was closed");
    say(
      "note",
      "open a session from your phone once: whether Remote Control shows it can't be told from here",
    );
  }
  if (t.left) say("missing", t.left.words, t.left.fix);
}

const PARTS: [string, (f: Facts, say: Say) => void][] = [
  ["Programs", programs],
  ["Machine config", machineConfig],
  ["Logins", logins],
  ["Hub", hub],
  ["Projects", projects],
  ["After a restart", restart],
  ["Spotlight", spotlight],
  ["What this machine offers", offers],
  ["A real session", trial],
];

/** What FACTS come to: every finding, and whether the machine is ready. Pure. */
export function judge(facts: Facts): { findings: Finding[]; ready: boolean; verdict: string } {
  const findings = PARTS.flatMap(([about, part]) => {
    const said: Finding[] = [];
    part(facts, (state, words, fix, lines) => said.push({ about, state, words, fix, lines }));
    return said;
  });
  const count = (state: State) => findings.filter((f) => f.state === state).length;
  const [missing, unknown] = [count("missing"), count("unknown")];
  const counts = [missing && `${missing} missing`, unknown && `${unknown} can't be told`].filter(Boolean);
  return {
    findings,
    ready: !counts.length,
    verdict: counts.length ? `not ready: ${counts.join(", ")}` : "ready",
  };
}

const MARK: Record<State, string> = { ok: "✓", missing: "✗", unknown: "?", note: "-" };
const FIX: Record<State, string> = { ok: "", missing: "fix: ", unknown: "see: ", note: "" };

/** FINDINGS in lines, under their headings. */
const linesOf = (findings: Finding[]): string[] =>
  findings.flatMap(({ about, state, words, fix, lines = [] }, i) => [
    ...(findings[i - 1]?.about === about ? [] : [about]),
    `  ${MARK[state]} ${words}`,
    ...lines.map((line) => `      ${line}`),
    ...(fix ? [`      ${FIX[state]}${fix}`] : []),
  ]);

/** `risa machine check`, with TRIAL a real session too: prints what it found, answers the exit. */
export async function machineCheck(
  { env = process.env, trial: tried = false }: { env?: NodeJS.ProcessEnv; trial?: boolean } = {},
  ports: Partial<Ports> = {},
): Promise<number> {
  const does = tried ? "one small session is opened and closed" : "nothing is changed";
  console.log(`checking this machine: a few minutes at most, and ${does}\n`);
  const { findings, ready, verdict } = judge(await gather({ env, trial: tried }, ports));
  for (const line of linesOf(findings)) console.log(line);
  console.log(`\n${verdict}`);
  return ready ? 0 : 1;
}
